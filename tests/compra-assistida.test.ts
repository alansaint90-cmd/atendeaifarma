import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle as drizzlePGlite } from "drizzle-orm/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { digest } from "../src/lib/agent/message";
import { applyMigrations } from "../src/lib/db/migrate";
import { linhas, type BancoSql } from "../src/lib/db/porta";
import {
  atualizarCompraAssistida, lerCompraAssistida, type CompraAssistida, type RespostaCompraAssistida,
} from "../src/lib/farmacia/compra-assistida/repositorio";
import { receberOperacao } from "../src/lib/operacao/receber";

function cenario(banco: BancoSql) {
  const instancia = `compra-assistida-teste-${randomUUID()}`;
  const numero = `5511${randomInt(100_000_000, 999_999_999)}`;
  const jid = `${numero}@s.whatsapp.net`;
  const inicio = Math.floor(Date.now() / 1_000) - 30;
  return async (deslocamento: number, fromMe = false) => {
    const id = randomUUID();
    const instante = inicio + deslocamento;
    await receberOperacao(banco, { event: "messages.upsert", instance: instancia, data: {
      key: { id, fromMe, remoteJid: jid },
      messageTimestamp: instante, message: { conversation: "Mensagem fictícia de compra assistida" },
    } });
    const [conversa] = linhas<{ id: string }>(await banco.execute(sql`
      SELECT c.id FROM atendeia_conversations c JOIN atendeia_channels ch ON ch.id=c.channel_id
      WHERE ch.instance_name=${instancia} AND c.remote_jid=${jid}
        AND c.is_deleted=false AND ch.is_deleted=false
    `));
    return { conversaId: conversa.id, origem: { identidade: digest(`${instancia}:${id}`), instante } };
  };
}

const rascunho: CompraAssistida = {
  fase: "montando", itens: [{ descricao: "Embalagem fictícia", quantidade: 1 }],
  oferta: { termo: "fictício", opcoes: ["Embalagem fictícia"] },
};
const respostaOferta = { mensagens: ["Anotei a embalagem fictícia. Deseja acrescentar algum produto?"] };
const naoDecidir = () => assert.fail("A mensagem não deve alterar a solicitação.");

test("compra assistida persiste resposta e estado da conversa correta e mantém compras encaminhadas", async () => {
  const cliente = new PGlite();
  const banco = drizzlePGlite(cliente);
  try {
    await applyMigrations(banco);
    const receber = cenario(banco);
    const { conversaId, origem } = await receber(2);
    const outra = await cenario(banco)(2);
    assert.equal(await lerCompraAssistida(banco, conversaId), null);
    assert.equal(await atualizarCompraAssistida(banco, conversaId, outra.origem, naoDecidir), null);
    assert.equal(await atualizarCompraAssistida(banco, conversaId, { ...origem, instante: origem.instante + 1 }, naoDecidir), null);
    await assert.rejects(atualizarCompraAssistida(banco, conversaId, { ...origem, identidade: "inválida" }, naoDecidir));
    const eco = await receber(3, true);
    assert.equal(await atualizarCompraAssistida(banco, conversaId, eco.origem, naoDecidir), null);

    assert.deepEqual(await atualizarCompraAssistida(banco, conversaId, origem, atual => {
      assert.equal(atual, null);
      return { compra: rascunho, resposta: respostaOferta };
    }), respostaOferta);
    assert.deepEqual(await atualizarCompraAssistida(banco, conversaId, origem, naoDecidir), respostaOferta);
    const atrasada = await receber(1);
    assert.equal(await atualizarCompraAssistida(banco, conversaId, atrasada.origem, naoDecidir), null);

    const fechamento = await receber(4);
    const respostaFinal: RespostaCompraAssistida = { mensagens: ["Solicitação registrada para conferência."], encaminharEntrega: true };
    await assert.rejects(atualizarCompraAssistida(banco, conversaId, fechamento.origem, () => ({
      compra: { ...rascunho, fase: "encaminhada" }, resposta: respostaFinal,
    })), /Endereço ainda não informado/);
    assert.deepEqual(await lerCompraAssistida(banco, conversaId), rascunho);
    const completa: CompraAssistida = { fase: "encaminhada", itens: rascunho.itens,
      endereco: "Rua Fictícia, 12", destinatario: "Pessoa de Teste", pagamento: "cartao" };
    assert.deepEqual(await atualizarCompraAssistida(banco, conversaId, fechamento.origem, atual => {
      assert.deepEqual(atual, rascunho);
      return { compra: completa, resposta: respostaFinal };
    }), respostaFinal);
    assert.deepEqual(await lerCompraAssistida(banco, conversaId), completa);

    const nova = await receber(5);
    await cliente.query("UPDATE atendeia_conversations SET human_takeover=true WHERE id=$1 AND is_deleted=false", [conversaId]);
    assert.equal(await atualizarCompraAssistida(banco, conversaId, nova.origem, naoDecidir), null);
    assert.deepEqual(await atualizarCompraAssistida(banco, conversaId, fechamento.origem, naoDecidir), respostaFinal);
    await cliente.query("UPDATE atendeia_conversations SET human_takeover=false WHERE id=$1 AND is_deleted=false", [conversaId]);
    const reaberta: CompraAssistida = { fase: "montando", itens: [] };
    await atualizarCompraAssistida(banco, conversaId, nova.origem, atual => {
      assert.deepEqual(atual, completa);
      return { compra: reaberta, resposta: { mensagens: ["O que você deseja pedir?"] } };
    });
    assert.deepEqual(await lerCompraAssistida(banco, conversaId), reaberta);
    const historico = (await cliente.query<{ fase: string; dados: Record<string, unknown> }>(
      "SELECT fase, dados FROM atendeia_compras_assistidas WHERE conversa_id=$1 AND is_deleted=false ORDER BY versao", [conversaId],
    )).rows;
    const { fase, ...dados } = completa;
    assert.deepEqual(historico, [{ fase, dados }, { fase: "montando", dados: { itens: [] } }]);
    const auditoria = await cliente.query<{ total: number }>(
      "SELECT count(*)::int total FROM atendeia_audit_logs a JOIN atendeia_compras_assistidas c ON c.id=a.entity_id WHERE a.action='compra_assistida_atualizada' AND c.conversa_id=$1 AND a.changed_fields='[\"operacao\"]'::jsonb AND a.is_deleted=false",
      [conversaId],
    );
    assert.equal(auditoria.rows[0].total, 3);
    await cliente.query("UPDATE atendeia_conversations SET status='closed',is_deleted=true,deleted_at=now() WHERE id=$1 AND is_deleted=false", [conversaId]);
    assert.equal(await lerCompraAssistida(banco, conversaId), null);
    assert.equal(await atualizarCompraAssistida(banco, conversaId, origem, naoDecidir), null);
  } finally {
    await cliente.close();
  }
});

test("PostgreSQL 16: compra assistida serializa reentrega e rejeita mensagens anteriores", { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && url.pathname === "/atendefarma_test");
  const primeiroCliente = postgres(url.toString(), { max: 1, onnotice: () => {} });
  const segundoCliente = postgres(url.toString(), { max: 1, onnotice: () => {} });
  const primeiroBanco = drizzlePostgres(primeiroCliente);
  const segundoBanco = drizzlePostgres(segundoCliente);
  try {
    assert.match((await primeiroCliente`SHOW server_version`)[0].server_version, /^16\./);
    await applyMigrations(primeiroBanco);
    const receber = cenario(primeiroBanco);
    const { conversaId, origem } = await receber(1);
    let escritas = 0;
    const decidir = () => { escritas++; return { compra: rascunho, resposta: respostaOferta }; };
    assert.deepEqual(await Promise.all([
      atualizarCompraAssistida(primeiroBanco, conversaId, origem, decidir),
      atualizarCompraAssistida(segundoBanco, conversaId, origem, decidir),
    ]), [respostaOferta, respostaOferta]);
    assert.equal(escritas, 1);
    const atrasada = await receber(2);
    const recente = await receber(3);
    const cartao: CompraAssistida = { ...rascunho, fase: "pagamento", endereco: "Rua Fictícia, 42", destinatario: "Cliente Fictício" };
    await atualizarCompraAssistida(segundoBanco, conversaId, recente.origem, () => ({ compra: cartao, resposta: respostaOferta }));
    assert.equal(await atualizarCompraAssistida(primeiroBanco, conversaId, atrasada.origem, naoDecidir), null);
    assert.deepEqual(await lerCompraAssistida(primeiroBanco, conversaId), cartao);
    const [total] = await primeiroCliente`
      SELECT count(*)::int total FROM atendeia_compras_assistidas_eventos e
      JOIN atendeia_compras_assistidas c ON c.id=e.compra_id
      WHERE c.conversa_id=${conversaId} AND c.is_deleted=false AND e.is_deleted=false
    `;
    assert.equal(total.total, 2);
  } finally {
    await Promise.all([primeiroCliente.end(), segundoCliente.end()]);
  }
});
