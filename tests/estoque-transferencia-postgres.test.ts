import test from "node:test";
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { applyMigrations } from "../src/lib/db/migrate";
import { systemUserId } from "../src/lib/db/bootstrap";
import { receberOperacao } from "../src/lib/operacao/receber";
import { transferirAtendimento } from "../src/lib/operacao/transferir";
import { assumirConversa, atendimentoHumanoAtivo } from "../src/lib/farmacia/atendimento";
import { consultarOperacao } from "../src/lib/operacao/consultas";
import { digest } from "../src/lib/agent/message";
import { processarAvisoAtendimento } from "../src/lib/farmacia/avisos-atendimento";

test("PostgreSQL 16: encaminhamento por estoque notifica uma vez e preserva conversa assumida",{skip:!process.env.TEST_DATABASE_URL},async()=>{
  const url=new URL(process.env.TEST_DATABASE_URL!);
  assert.ok(["127.0.0.1","localhost"].includes(url.hostname)&&url.pathname==="/atendefarma_test");
  const a=postgres(url.toString(),{max:1,onnotice:()=>{}}),b=postgres(url.toString(),{max:1,onnotice:()=>{}});
  const bancoA=drizzle(a),bancoB=drizzle(b),instancia=`estoque-${randomUUID()}`,numero=`5511${randomInt(100000000,999999999)}`,autor=randomUUID();
  try {
    assert.match((await a`SHOW server_version`)[0].server_version,/^16\./);await applyMigrations(bancoA);
    await a`INSERT INTO atendeia_users(id,name,role,enabled,modified_by) VALUES(${autor},'Atendente fictício','operador',true,${systemUserId})`;
    await receberOperacao(bancoA,{event:"messages.upsert",instance:instancia,data:{key:{id:randomUUID(),fromMe:false,remoteJid:`${numero}@s.whatsapp.net`},
      messageTimestamp:Math.floor(Date.now()/1000),message:{conversation:"Consulta fictícia de estoque"}}});
    const [conversa]=await a`SELECT c.id FROM atendeia_conversations c JOIN atendeia_channels ch ON ch.id=c.channel_id
      WHERE ch.instance_name=${instancia} AND c.is_deleted=false AND ch.is_deleted=false`;
    await Promise.all([transferirAtendimento(bancoA,instancia,numero,"Suporte","estoque_indisponivel"),transferirAtendimento(bancoB,instancia,numero,"Suporte","estoque_indisponivel")]);
    const [notificacao]=await a`SELECT count(*)::int total FROM atendeia_audit_logs WHERE entity_id=${conversa.id} AND action='estoque_indisponivel_equipe_notificada' AND is_deleted=false`;
    assert.equal(notificacao.total,1);
    await assumirConversa(bancoA,{userId:autor,papel:"operador"},{id:String(conversa.id),assumir:true});
    await assert.rejects(transferirAtendimento(bancoB,instancia,numero,"Suporte","estoque_indisponivel"),/já assumida/);
    const [atual]=await a`SELECT assigned_to,human_takeover,status FROM atendeia_conversations WHERE id=${conversa.id} AND is_deleted=false`;
    assert.equal(atual.assigned_to,autor);assert.equal(atual.human_takeover,true);assert.equal(atual.status,"open");
    const instante=Math.floor(Date.now()/1000);
    const receber=(banco:typeof bancoA,offset:number)=>receberOperacao(banco,{event:"messages.upsert",instance:instancia,
      data:{key:{id:randomUUID(),fromMe:false,remoteJid:`${numero}@s.whatsapp.net`},
        messageTimestamp:instante+offset,message:{conversation:"Interação fictícia durante atendimento humano"}}});
    await a`UPDATE atendeia_conversations SET human_takeover_until=now()+interval '20 minutes' WHERE id=${conversa.id}`;
    await Promise.all([receber(bancoA,-2),receber(bancoB,-5)]);
    const [renovada]=await a`SELECT extract(epoch FROM human_takeover_until)::int prazo FROM atendeia_conversations WHERE id=${conversa.id}`;
    assert.equal(renovada.prazo,instante-2+3600);
    await Promise.all([
      assumirConversa(bancoA,{userId:autor,papel:"operador"},{id:String(conversa.id),assumir:false}),
      receber(bancoB,-1),
    ]);
    assert.equal(await atendimentoHumanoAtivo(bancoA,instancia,numero),false);
    assert.equal((await consultarOperacao(bancoA)).conversas.find(c=>c.id===String(conversa.id))?.aguardaHumano,false);
  } finally {await a.end();await b.end();}
});

test("PostgreSQL 16: TekFarma encaminha só a conversa da mensagem recebida", { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && url.pathname === "/atendefarma_test");
  const a = postgres(url.toString(), { max: 1, onnotice: () => {} });
  const b = postgres(url.toString(), { max: 1, onnotice: () => {} });
  const bancoA = drizzle(a), bancoB = drizzle(b);
  const instancia = `tekfarma-${randomUUID()}`, numero = `5511${randomInt(100000000, 999999999)}`;
  const origemAntiga = randomUUID(), origemAtual = randomUUID();
  const instante = Math.floor(Date.now() / 1000) - 3;
  const receber = (id: string, timestamp: number) => receberOperacao(bancoA, {
    event: "messages.upsert", instance: instancia, data: { key: { id, fromMe: false, remoteJid: `${numero}@s.whatsapp.net` },
      messageTimestamp: timestamp, message: { conversation: "Consulta fictícia de estoque" } },
  });
  const abrir = async () => (await a`SELECT c.id,c.status,c.human_takeover FROM atendeia_conversations c
    JOIN atendeia_channels ch ON ch.id=c.channel_id WHERE ch.instance_name=${instancia}
      AND c.is_deleted=false AND ch.is_deleted=false`)[0];

  try {
    assert.match((await a`SHOW server_version`)[0].server_version, /^16\./);
    // Os testes PostgreSQL compartilham a fila e iniciam processadores reais com uma configuração fictícia por vez.
    await a`SELECT pg_advisory_lock(hashtextextended('test:fila_avisos_atendimento', 0))`;
    await applyMigrations(bancoA);
    await receber(origemAntiga, instante);
    const antiga = await abrir();
    await a`UPDATE atendeia_conversations SET is_deleted=true,deleted_at=to_timestamp(${instante + 1}),status='closed',
      closed_at=to_timestamp(${instante + 1}),version=version+1 WHERE id=${antiga.id} AND is_deleted=false`;
    await receber(origemAtual, instante + 2);
    const nova = await abrir();
    assert.notEqual(nova.id, antiga.id);
    assert.equal(await transferirAtendimento(bancoB, instancia, numero, "Suporte", "estoque_tekfarma", {
      identidade: digest(`${instancia}:${origemAntiga}`), instante,
    }), false);
    assert.deepEqual(await abrir(), nova);

    const origem = { identidade: digest(`${instancia}:${origemAtual}`), instante: instante + 2 };
    await Promise.all([transferirAtendimento(bancoA, instancia, numero, "Suporte", "estoque_tekfarma", origem),
      transferirAtendimento(bancoB, instancia, numero, "Suporte", "estoque_tekfarma", origem)]);
    assert.deepEqual(await abrir(), { id: nova.id, status: "pending", human_takeover: true });
    const resultado = await a`SELECT entity_id FROM atendeia_audit_logs WHERE action='estoque_tekfarma_equipe_notificada'
      AND entity_id IN (${antiga.id},${nova.id}) AND is_deleted=false`;
    assert.deepEqual(resultado.map(item => item.entity_id), [nova.id]);
    const avisos = await a`SELECT id, status FROM atendeia_atendimento_avisos WHERE conversa_id=${nova.id} AND is_deleted=false`;
    assert.equal(avisos.length, 1);
    assert.equal(avisos[0].status, "pendente");
    await processarAvisoAtendimento(bancoA, async () => ({ EVOLUTION_INSTANCE_NAME: instancia,
      EVOLUTION_API_URL: "https://evolution.exemplo.invalid", EVOLUTION_API_KEY: "chave-ficticia" }),
      async () => "aceite-estoque-ficticio",
      async () => Response.json([{ name: instancia, connectionStatus: "open", ownerJid: "5511999990086@s.whatsapp.net" }]));
    const [entregue] = await a`SELECT status FROM atendeia_atendimento_avisos WHERE id=${avisos[0].id} AND is_deleted=false`;
    assert.equal(entregue.status, "enviado");
  } finally { await a.end(); await b.end(); }
});
