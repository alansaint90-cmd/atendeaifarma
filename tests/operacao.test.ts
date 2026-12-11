import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { applyMigrations } from "../src/lib/db/migrate";
import { receberOperacao } from "../src/lib/operacao/receber";
import { consultarOperacao } from "../src/lib/operacao/consultas";
import { mensagensOperacionais } from "../src/lib/operacao/evento";
import type { EvolutionEvent } from "../src/lib/evolution/schema";
import { systemUserId } from "../src/lib/db/bootstrap";
import { criarConsultaFoto, recuperarFotoConversa } from "../src/lib/farmacia/foto-conversa";

const mensagem = (id: string, saida = false) => ({
  key: { id, fromMe: saida, remoteJid: "123456789012345@lid", remoteJidAlt: "5571999999999@s.whatsapp.net" },
  pushName: saida ? "Meu negócio" : "Contato de teste", messageTimestamp: Math.floor(Date.now() / 1000),
  message: { conversation: saida ? "Como posso ajudar?" : "Olá" },
});
const evento = (id: string, saida = false): EvolutionEvent => ({ event: "messages.upsert", instance: "teste", data: mensagem(id, saida) });

test("operacional grava dados reais, deduplica, audita e respeita exclusão lógica", async t => {
  const cliente = new PGlite(); const banco = drizzle(cliente);
  try {
    await applyMigrations(banco);
    await t.test("banco novo apresenta zero, sem exemplos", async () => {
      const resumo = await consultarOperacao(banco);
      assert.equal(resumo.abertas, 0); assert.equal(resumo.pendentes, 0); assert.equal(resumo.taxaResposta, 0);
      assert.equal(resumo.totalContatos, 0); assert.deepEqual(resumo.contatos, []); assert.deepEqual(resumo.conversas, []);
      assert.equal(resumo.volume.length, 7); assert.ok(resumo.volume.every(dia => dia.total === 0));
    });
    await t.test("LID usa telefone alternativo; reentrega não duplica contagens", async () => {
      await receberOperacao(banco, evento("entrada-1")); await receberOperacao(banco, evento("entrada-1"));
      const resumo = await consultarOperacao(banco);
      assert.equal(resumo.totalContatos, 1); assert.equal(resumo.abertas, 1); assert.equal(resumo.pendentes, 1);
      assert.equal(resumo.contatos[0].telefone, "+5571999999999"); assert.equal(resumo.conversas[0].mensagens.length, 1);
      assert.equal(resumo.volume.reduce((total, dia) => total + dia.total, 0), 1);
      const auditorias = await cliente.query<{ quantidade: number }>("SELECT count(*)::int quantidade FROM atendeia_audit_logs WHERE is_deleted=false");
      assert.equal(auditorias.rows[0].quantidade, 6);
    });
    await t.test("foto autenticada respeita instância, protocolo, repetição e exclusão lógica", async () => {
      const contato={remoteJid:"5571999999999@s.whatsapp.net",profilePicUrl:"https://example.invalid/avatar.jpg"};
      const foto:EvolutionEvent={event:"contacts.update",instance:"teste",data:contato};
      await receberOperacao(banco,foto);await receberOperacao(banco,foto);
      assert.equal((await consultarOperacao(banco)).conversas[0].fotoUrl,contato.profilePicUrl);
      assert.equal((await cliente.query<{total:number}>("SELECT count(*)::int total FROM atendeia_audit_logs WHERE action='contato_foto_atualizada' AND is_deleted=false")).rows[0].total,1);
      await receberOperacao(banco,{...foto,instance:"outra",data:{...contato,profilePicUrl:"https://example.invalid/outra.jpg"}});
      await receberOperacao(banco,{...foto,data:{...contato,profilePicUrl:"javascript:foto"}});
      await receberOperacao(banco,{...foto,event:"contacts.upsert",data:{...contato,profilePicUrl:null}});
      await receberOperacao(banco,{...foto,data:{...contato,remoteJid:"1111111111@lid"}});
      assert.equal((await consultarOperacao(banco)).conversas[0].fotoUrl,contato.profilePicUrl);
      await receberOperacao(banco,{...foto,data:{remoteJid:"1111111111@lid",remoteJidAlt:contato.remoteJid,profilePicUrl:"https://example.invalid/nova.jpg"}});
      assert.equal((await consultarOperacao(banco)).conversas[0].fotoUrl,"https://example.invalid/nova.jpg");
      await receberOperacao(banco,{...foto,data:{...contato,profilePicUrl:null}});
      assert.equal((await consultarOperacao(banco)).conversas[0].fotoUrl,null);
      assert.equal((await consultarOperacao(banco)).totalContatos,1);
    });
    await t.test("foto ausente é consultada pelo chip e telefone da conversa com autorização atual", async () => {
      const ator={userId:randomUUID(),papel:"operador" as const};
      await cliente.query("INSERT INTO atendeia_users(id,name,role,enabled,modified_by) VALUES ($1,'Operador fictício','operador',true,$2)",[ator.userId,systemUserId]);
      const [conversa]=(await consultarOperacao(banco)).conversas;
      const destino="https://pps.whatsapp.net/teste.jpg";
      const settings=async()=>({EVOLUTION_API_URL:"https://example.invalid",EVOLUTION_API_KEY:"chave-ficticia",EVOLUTION_INSTANCE_NAME:"teste"});
      let chamadas=0;
      let retorno=destino;
      let agora=1700000000000;
      const request:typeof fetch=async(url,init)=>{
        chamadas++;
        assert.equal(String(url),"https://example.invalid/chat/fetchProfilePictureUrl/teste");
        assert.equal(init?.redirect,"error");
        assert.deepEqual(JSON.parse(String(init?.body)),{number:"5571999999999"});
        return Response.json({wuid:"5571999999999@s.whatsapp.net",profilePictureUrl:retorno});
      };
      const deps={settings,consultarFoto:criarConsultaFoto(request,()=>agora)};
      assert.deepEqual(await Promise.all([recuperarFotoConversa(banco,ator,conversa.id,deps),recuperarFotoConversa(banco,ator,conversa.id,deps)]),[destino,destino]);
      assert.equal(chamadas,1);
      assert.equal(await recuperarFotoConversa(banco,ator,randomUUID(),deps),null);
      await assert.rejects(recuperarFotoConversa(banco,{...ator,userId:randomUUID()},conversa.id,deps),/Sem permissão/);
      assert.equal(chamadas,1);
      agora+=120001;
      retorno="https://whatsapp.net.example.invalid/foto.jpg";
      assert.equal(await recuperarFotoConversa(banco,ator,conversa.id,deps),null);
      assert.equal(chamadas,2);
    });
    await t.test("saída não renomeia contato; replay após fechamento não reabre conversa", async () => {
      const dado = mensagem("saida-1", true); dado.messageTimestamp += 1;
      await receberOperacao(banco, { event: "messages.upsert", instance: "teste", data: dado });
      let resumo = await consultarOperacao(banco);
      assert.equal(resumo.taxaResposta, 100); assert.equal(resumo.pendentes, 0);
      assert.equal(resumo.contatos[0].nome, "Contato de teste");
      await cliente.query("UPDATE atendeia_conversations SET status='closed',version=version+1,updated_at=now() WHERE is_deleted=false");
      await receberOperacao(banco, evento("entrada-1"));
      resumo = await consultarOperacao(banco); assert.equal(resumo.abertas, 0); assert.equal(resumo.conversas.length, 1);
      await receberOperacao(banco, evento("entrada-2"));
      resumo = await consultarOperacao(banco); assert.equal(resumo.abertas, 1); assert.equal(resumo.conversas.length, 2);
      await cliente.query("UPDATE atendeia_contacts SET is_deleted=true,deleted_at=now(),updated_at=now(),version=version+1 WHERE is_deleted=false");
      resumo = await consultarOperacao(banco);
      assert.equal(resumo.totalContatos, 0); assert.equal(resumo.abertas, 0); assert.equal(resumo.conversas.length, 0);
      assert.ok(resumo.volume.every(dia => dia.total === 0));
    });
    await t.test("exibe 150 contatos recentes sem limitar o cadastro e ignora excluídos", async () => {
      await cliente.query("INSERT INTO atendeia_contacts(name,source,created_at,modified_by) SELECT 'Contato '||n,'Teste',now()-n*interval '1 second',(SELECT id FROM atendeia_users WHERE is_deleted=false LIMIT 1) FROM generate_series(1,151) n");
      const resumo = await consultarOperacao(banco);
      assert.equal(resumo.totalContatos,151);assert.equal(resumo.contatos.length,150);
      assert.equal(resumo.contatos[0].nome,'Contato 1');assert.equal(resumo.contatos.at(-1)?.nome,'Contato 150');
      assert.ok(!resumo.contatos.some(c=>c.nome==='Contato de teste'));
    });
    await t.test("cadastro projeta a própria foto e somente uma conversa vinculada ao telefone para recuperação", async () => {
      const titular = randomUUID(), homonimo = randomUUID(), chip = randomUUID(), chipExcluido = randomUUID();
      const conversaAtiva = randomUUID(), conversaEncerrada = randomUUID();
      const foto = "https://pps.whatsapp.net/titular.jpg";
      await cliente.query(`INSERT INTO atendeia_contacts (id,name,phone,foto_url,modified_by) VALUES
        ($1,'Mesmo nome','+5571988880001',$3,$4),($2,'Mesmo nome','+5571988880002',NULL,$4)`, [titular, homonimo, foto, systemUserId]);
      await cliente.query(`INSERT INTO atendeia_channels (id,name,instance_name,is_deleted,modified_by) VALUES
        ($1,'Chip fictício','chip-foto-cadastro',false,$3),($2,'Chip excluído','chip-excluido-foto-cadastro',true,$3)`, [chip, chipExcluido, systemUserId]);
      await cliente.query(`INSERT INTO atendeia_conversations
        (id,channel_id,contact_id,remote_jid,status,last_message_at,is_deleted,deleted_at,modified_by) VALUES
        ($1,$3,$5,'5571988880001@s.whatsapp.net','open',now()-interval '1 day',false,NULL,$7),
        ($2,$3,$5,'5571988880001@s.whatsapp.net','closed',now(),false,NULL,$7),
        (gen_random_uuid(),$3,$6,'5571988880003@s.whatsapp.net','open',now(),false,NULL,$7),
        (gen_random_uuid(),$4,$6,'5571988880002@s.whatsapp.net','open',now(),false,NULL,$7),
        (gen_random_uuid(),$3,$6,'5571988880002@s.whatsapp.net','open',now(),true,now(),$7)`,
      [conversaAtiva, conversaEncerrada, chip, chipExcluido, titular, homonimo, systemUserId]);

      const { contatos } = await consultarOperacao(banco);
      const titularDaFoto = contatos.find(contato => contato.id === titular);
      const contatoSemFoto = contatos.find(contato => contato.id === homonimo);
      assert.deepEqual([titularDaFoto?.fotoUrl, titularDaFoto?.conversaFotoId], [foto, conversaAtiva]);
      assert.deepEqual([contatoSemFoto?.fotoUrl, contatoSemFoto?.conversaFotoId], [null, null]);
      assert.ok(!JSON.stringify(contatos).includes("@s.whatsapp.net"));
    });
    await t.test("falha reverte recibo e histórico juntos", async () => {
      await cliente.exec("CREATE FUNCTION falhar_mensagem() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'falha de teste'; END $$; CREATE TRIGGER falhar BEFORE INSERT ON atendeia_messages FOR EACH ROW EXECUTE FUNCTION falhar_mensagem();");
      await assert.rejects(receberOperacao(banco, evento("falha-1")));
      const identidade = mensagensOperacionais(evento("falha-1"))[0].identidade;
      assert.equal((await cliente.query("SELECT id FROM atendeia_webhook_recebimentos WHERE identidade=$1 AND is_deleted=false", [identidade])).rows.length, 0);
    });
  } finally { await cliente.close(); }
});

test("grupos, LID sem telefone, protocolos e timestamp futuro não criam contatos", () => {
  const grupo = mensagem("grupo"); grupo.key.remoteJid = "123@g.us";
  const lid = mensagem("lid"); lid.key.remoteJidAlt = "123@lid";
  const futuro = mensagem("futuro"); futuro.messageTimestamp += 3600;
  for (const dado of [grupo, lid, futuro, { ...mensagem("protocolo"), message: { protocolMessage: {} } }]) {
    assert.deepEqual(mensagensOperacionais({ event: "messages.upsert", instance: "teste", data: dado }), []);
  }
  assert.deepEqual(mensagensOperacionais({ ...evento("status"), event: "messages.update" }), []);
});

test("lotes e mídia guardam campos operacionais sem URL, chave ou binário", () => {
  const dado = { ...mensagem("imagem"), message: { imageMessage: { caption: "Foto", url: "privada", mediaKey: "segredo" } } };
  const resultado = mensagensOperacionais({ event: "messages.upsert", instance: "teste", data: [mensagem("texto"), dado] });
  assert.equal(resultado.length, 2); assert.equal(resultado[1].tipo, "image"); assert.equal(resultado[1].conteudo, "Foto");
  assert.ok(!JSON.stringify(resultado).includes("segredo")); assert.ok(!JSON.stringify(resultado).includes("privada"));
});
