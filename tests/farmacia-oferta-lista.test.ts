import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { AgentConfig } from "../src/lib/agent/config";
import { esperaConsultaEstoque } from "../src/lib/agent/consulta-estoque";
import { incomingMessage } from "../src/lib/agent/message";
import { processMessage, type DeliveryState, type ProcessingPort } from "../src/lib/agent/processor";
import type { Turn } from "../src/lib/agent/providers";
import { systemUserId } from "../src/lib/db/bootstrap";
import { applyMigrations } from "../src/lib/db/migrate";
import { consultaEstoqueFarmacia, geradorFarmacia } from "../src/lib/farmacia/agente";
import { notificarSolicitacaoDePreco } from "../src/lib/farmacia/avisos-atendimento";
import { consultarProdutos, salvarProduto } from "../src/lib/farmacia/catalogo";
import { lerCompraAssistida } from "../src/lib/farmacia/compra-assistida/repositorio";
import { listarPedidos } from "../src/lib/farmacia/consultas";
import { perguntaEndereco } from "../src/lib/farmacia/pagamento";
import { receberOperacao } from "../src/lib/operacao/receber";

test("pedido com produtos locais e TekFarma conserva a lista e consulta 'acetona também' pelo nome", async () => {
  const comBanco = new PGlite();
  const banco = drizzle(comBanco);
  const autor = { userId: randomUUID(), papel: "admin" as const };
  const instancia = "oferta-lista-teste", numero = "5511999990001";
  const config: AgentConfig = { AI_ENABLED: "true", AI_SYSTEM_PROMPT: "Teste de lista", OPENAI_API_KEY: "ficticia",
    OPENAI_MODEL: "teste", EVOLUTION_API_URL: "https://evolution.example.invalid", EVOLUTION_API_KEY: "ficticia",
    EVOLUTION_INSTANCE_NAME: instancia, REDIS_URL: "redis://localhost:6379" };
  const historico: Turn[] = [], termosExternos: string[] = [];
  const externo: NonNullable<Parameters<typeof consultaEstoqueFarmacia>[3]> = async (termo) => {
    termosExternos.push(termo.toLowerCase());
    if (termo.toLowerCase() === "tylenol") return { produtos: ["TYLENOL 750MG CX 20CP"] };
    if (termo.toLowerCase() === "acetona") return { produtos: ["ACETONA 100 ML"] };
    return "indisponivel";
  };

  async function atender(texto: string) {
    const evento = { instance: instancia, event: "messages.upsert" as const, data: {
      key: { id: randomUUID(), fromMe: false, remoteJid: `${numero}@s.whatsapp.net` },
      messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: texto },
    } };
    await receberOperacao(banco, evento);
    const mensagem = incomingMessage(evento, instancia);
    assert.ok(mensagem);
    const envios: string[] = [];
    let estado: DeliveryState | null = null, agora = Date.now();
    const porta: ProcessingPort = {
      agora: () => agora,
      enabled: async () => true,
      read: async () => estado,
      write: async (novo) => { estado = novo; },
      history: async () => historico,
      generate: geradorFarmacia(banco, instancia, mensagem, async () => assert.fail("A fala comercial inequívoca não precisa do modelo.")),
      consultarEstoque: consultaEstoqueFarmacia(banco, instancia, mensagem, externo),
      notificarPreco: () => notificarSolicitacaoDePreco(banco, instancia, numero, { identidade: mensagem.identity, instante: mensagem.timestamp }),
      send: async (_config, destino, resposta) => {
        assert.equal(destino, numero);
        envios.push(resposta);
        return randomUUID();
      },
      transferir: async () => assert.fail("A montagem da lista não deve transferir o atendimento."),
      complete: async (novo, turnos) => { estado = novo; historico.push(...turnos); },
    };
    const resultado = await processMessage(mensagem, config, porta);
    if (resultado === "aguardando_estoque") agora += esperaConsultaEstoque;
    assert.equal(await processMessage(mensagem, config, porta), "enviada");
    if (resultado === "aguardando_estoque") assert.deepEqual(envios.slice(0, 2), ["Um momento, vou consultar o estoque.", "Consultando…"]);
    const total = envios.length;
    await processMessage(mensagem, config, porta);
    assert.equal(envios.length, total, "A reentrega da mensagem não deve duplicar a resposta.");
    return envios;
  }

  try {
    await applyMigrations(banco);
    await comBanco.query("INSERT INTO atendeia_users(id,name,role,enabled,modified_by) VALUES ($1,'Gestor fictício','admin',true,$2)",
      [autor.userId, systemUserId]);
    await salvarProduto(banco, autor, { id: null, atualizadoEm: null, produto: {
      nome: "Dipirona", sku: randomUUID(), apresentacao: "comprimidos", preco: "8.90", receita: false, ativo: true,
      principio: "", generico: "", fabricante: "", categoria: "Medicamentos", concentracao: "500 mg", embalagem: 1,
      ean: null, promocional: null, minimo: 0, controle: "", medicamento: true, observacoes: "", aliases: "",
    }, estoqueInicial: { codigo: "LOTE-TESTE", validade: "2099-12-31", quantidade: 5, chave: randomUUID() } });

    const oferta = await atender("Eu quero dipirona e quero Tylenol também");
    const baloesDeOferta = oferta.filter(texto => /dipirona|tylenol/iu.test(texto));
    assert.equal(baloesDeOferta.length, 1);
    assert.match(baloesDeOferta[0], /Dipirona.*500 mg/isu);
    assert.match(baloesDeOferta[0], /Tylenol.*750 mg/isu);
    assert.deepEqual(termosExternos, ["tylenol"]);
    const [conversa] = (await comBanco.query<{ id: string }>(
      "SELECT id FROM atendeia_conversations WHERE remote_jid=$1 AND is_deleted=false", [`${numero}@s.whatsapp.net`],
    )).rows;
    const lerCompra = () => lerCompraAssistida(banco, conversa.id);
    assert.deepEqual((await lerCompra())?.itens, []);

    assert.match((await atender("Quero dipirona")).join("\n"), /Dipirona.*Quantas embalagens/isu);
    assert.match((await atender("Uma embalagem")).join("\n"), /1 × Dipirona/iu);
    assert.match((await atender("Quero Tylenol")).join("\n"), /Tylenol.*Quantas embalagens/isu);
    assert.match((await atender("Duas embalagens")).join("\n"), /2 × Tylenol/iu);
    const antes = (await lerCompra())?.itens;
    assert.deepEqual(antes?.map(item => item.quantidade), [1, 2]);

    const acrescimo = await atender("Quero acetona também");
    assert.equal(acrescimo[0], "Consultando…");
    assert.match(acrescimo[1], /acetona.*100\s*mL/iu);
    assert.doesNotMatch(acrescimo[1], /infelizmente|não temos/iu);
    assert.deepEqual(termosExternos, ["tylenol", "acetona"]);
    assert.deepEqual((await lerCompra())?.itens, antes);

    assert.match((await atender("Quero acetona")).join("\n"), /Acetona.*Quantas embalagens/isu);
    assert.match((await atender("Uma embalagem")).join("\n"), /1 × Acetona/iu);
    const resumo = (await atender("Pode finalizar")).join("\n");
    assert.match(resumo, /1 × Dipirona.*2 × Tylenol.*1 × Acetona.*Confirma esses itens/isu);
    assert.doesNotMatch(resumo, /endereço|pagamento/iu);
    const emConfirmacao = await lerCompra();
    assert.ok(emConfirmacao?.confirmandoItens);
    const consultasAntes = [...termosExternos];
    assert.deepEqual(await atender("Qual o valor que fica tudo?"), []);
    assert.deepEqual(await lerCompra(), emConfirmacao);
    assert.deepEqual(termosExternos, consultasAntes);
    assert.equal((await comBanco.query("SELECT id FROM atendeia_atendimento_avisos WHERE conversa_id=$1 AND is_deleted=false", [conversa.id])).rows.length, 1);

    assert.deepEqual(await atender("Quero finalizar a compra"), [perguntaEndereco]);
    assert.equal((await lerCompra())?.fase, "endereco");
    assert.deepEqual((await lerCompra())?.itens, emConfirmacao.itens);
    assert.deepEqual(await atender("Certo"), [perguntaEndereco]);
    assert.equal((await listarPedidos(banco, autor, { termo: numero })).total, 0);
    assert.equal((await consultarProdutos(banco, autor, { termo: "Dipirona" })).produtos[0].disponivel, 5);
  } finally {
    await comBanco.close();
  }
});
