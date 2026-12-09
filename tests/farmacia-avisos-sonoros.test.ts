import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { systemUserId } from "../src/lib/db/bootstrap";
import { applyMigrations } from "../src/lib/db/migrate";
import { linhas } from "../src/lib/db/porta";
import { assumirConversa, alterarPausaIa } from "../src/lib/farmacia/atendimento";
import { consultarAvisosSonoros } from "../src/lib/farmacia/avisos-sonoros";
import { transferirAtendimento } from "../src/lib/operacao/transferir";

test("avisos sonoros leem somente pedidos registrados e encaminhamentos recentes ainda pendentes", async t => {
  const cliente = new PGlite();
  t.after(() => cliente.close());
  const banco = drizzle(cliente);
  await applyMigrations(banco);
  const operador = { userId: randomUUID(), papel: "operador" as const };
  const contato = randomUUID();
  const canal = randomUUID();
  await banco.execute(sql`INSERT INTO atendeia_users(id,name,role,enabled,modified_by)
    VALUES (${operador.userId},'Operador de teste','operador',true,${systemUserId})`);
  await banco.execute(sql`INSERT INTO atendeia_contacts(id,name,modified_by) VALUES (${contato},'Cliente fictício',${systemUserId})`);
  await banco.execute(sql`INSERT INTO atendeia_channels(id,name,instance_name,modified_by)
    VALUES (${canal},'Canal de teste',${canal},${systemUserId})`);

  async function criarConversa(codigo: string, status = "open") {
    const id = randomUUID();
    const numero = `15550100${codigo}`;
    await banco.execute(sql`INSERT INTO atendeia_conversations(id,contact_id,channel_id,remote_jid,status,modified_by)
      VALUES (${id},${contato},${canal},${`${numero}@s.whatsapp.net`},${status},${systemUserId})`);
    return { id, numero };
  }
  async function criarPedido(antigo = false, excluido = false) {
    const id = randomUUID();
    await banco.execute(sql`INSERT INTO atendeia_pedidos(id,numero,contato_id,origem,total,chave,created_at,is_deleted,modified_by)
      VALUES (${id},${id},${contato},'painel','1.00',${id},${antigo ? sql`now()-interval '6 minutes'` : sql`now()`},${excluido},${systemUserId})`);
    return id;
  }
  async function criarSolicitacao(conversaId: string, versao: number, encaminhada: boolean) {
    const id = randomUUID();
    await banco.execute(sql`INSERT INTO atendeia_compras_assistidas(id,conversa_id,versao,fase,dados,encaminhado_em,modified_by)
      VALUES (${id},${conversaId},${versao},${encaminhada ? "encaminhada" : "montando"},'{}'::jsonb,
        ${encaminhada ? sql`now()` : null},${systemUserId})`);
    return id;
  }
  async function auditarConversa(conversaId: string, acao: string, antigo = false) {
    const id = randomUUID();
    await banco.execute(sql`INSERT INTO atendeia_audit_logs(id,entity_id,entity_type,action,created_at,modified_by)
      VALUES (${id},${conversaId},'conversa',${acao},${antigo ? sql`now()-interval '6 minutes'` : sql`now()`},${systemUserId})`);
    return id;
  }

  assert.deepEqual(await consultarAvisosSonoros(banco, operador), []);
  const pedido = await criarPedido();
  await criarPedido(true);
  await criarPedido(false, true);
  const compra = await criarConversa("01");
  await criarSolicitacao(compra.id, 1, false);
  const solicitacao = await criarSolicitacao(compra.id, 2, true);
  const estoque = await criarConversa("02");
  await transferirAtendimento(banco, canal, estoque.numero, "Suporte", "estoque_indisponivel");
  const [transferencia] = linhas<{ id: string }>(await banco.execute(sql`SELECT id FROM atendeia_audit_logs
    WHERE entity_id=${estoque.id} AND action='atendimento_transferido' AND is_deleted=false`));
  const entrega = await criarConversa("03", "pending");
  const encaminhamento = await auditarConversa(entrega.id, "entrega_encaminhada_equipe");
  const resolvida = await criarConversa("04", "open");
  await auditarConversa(resolvida.id, "atendimento_transferido");
  const antiga = await criarConversa("05", "pending");
  await auditarConversa(antiga.id, "atendimento_transferido", true);
  const manual = await criarConversa("06", "pending");
  await alterarPausaIa(banco, operador, { id: manual.id, version: 0, pausar: true });
  await assumirConversa(banco, operador, { id: manual.id, assumir: true });

  const avisos = await consultarAvisosSonoros(banco, operador);
  assert.deepEqual(avisos.toSorted((a, b) => a.id.localeCompare(b.id)), [
    { id: `pedido:${pedido}`, tipo: "pedido" },
    { id: `solicitacao:${solicitacao}`, tipo: "pedido" },
    { id: `atendimento:${transferencia.id}`, tipo: "atendimento" },
    { id: `atendimento:${encaminhamento}`, tipo: "atendimento" },
  ].toSorted((a, b) => a.id.localeCompare(b.id)));
  assert.deepEqual(await consultarAvisosSonoros(banco, operador), avisos);

  await t.test("a cota de pedidos preserva as notificações de atendimento", async () => {
    await banco.execute(sql`INSERT INTO atendeia_pedidos(numero,contato_id,origem,total,chave,modified_by)
      SELECT ${pedido} || ':' || n,${contato},'painel','1.00',${pedido} || ':' || n,${systemUserId} FROM generate_series(1,60) n`);
    const recentes = await consultarAvisosSonoros(banco, operador);
    assert.equal(recentes.filter(aviso => aviso.tipo === "pedido").length, 50);
    assert.equal(recentes.filter(aviso => aviso.tipo === "atendimento").length, 2);
  });

  await t.test("revalida o papel e o estado do operador no banco", async () => {
    await banco.execute(sql`UPDATE atendeia_users SET role='visualizador' WHERE id=${operador.userId} AND is_deleted=false`);
    await assert.rejects(consultarAvisosSonoros(banco, operador), /Sem permissão/);
    await banco.execute(sql`UPDATE atendeia_users SET role='operador',enabled=false WHERE id=${operador.userId} AND is_deleted=false`);
    await assert.rejects(consultarAvisosSonoros(banco, operador), /Sem permissão/);
  });
});
