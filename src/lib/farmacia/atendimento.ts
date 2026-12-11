import { sql } from "drizzle-orm";
import { z } from "zod";
import { linhas,type BancoSql,type TransacaoSql } from "../db/porta";
import { autorizar,auditar } from "./comum";
import type { SessaoAtiva } from "../auth/permissoes";
import { ErroDeNegocio } from "../acao";
import { effectiveSettings } from "../settings/repository";
import { sendReply } from "../agent/providers";
import { configurarCanalManual } from "./canal-manual";
import { enviarMidiaManual,midiaManualSchema,validarMidiaManual } from "./midia-manual";
import { atendimentoHumanoVigente,duracaoAtendimentoHumano,mensagemAnteriorARetomada } from "./atendimento-humano";

export async function atendimentoHumanoAtivo(banco:BancoSql,instancia:string,numero:string) {
  return linhas(await banco.execute(sql`SELECT c.id FROM atendeia_conversations c JOIN atendeia_channels ch ON ch.id=c.channel_id
    WHERE ch.instance_name=${instancia} AND c.remote_jid=${`${numero}@s.whatsapp.net`} AND ${atendimentoHumanoVigente}
      AND c.is_deleted=false AND ch.is_deleted=false AND c.status<>'closed'`)).length>0;
}
export async function estadoPausaIa(banco:BancoSql,instancia:string,numero:string,instante?:number) {
  const anteriorARetomada=instante===undefined?sql`false`:mensagemAnteriorARetomada(instante);
  return linhas<{ bloqueada:boolean; retomadaEm:number }>(await banco.execute(sql`
    SELECT (c.ai_paused OR ${atendimentoHumanoVigente} OR ${anteriorARetomada}) bloqueada,
      coalesce(extract(epoch FROM c.ai_resumed_at)*1000,0)::float8 "retomadaEm"
    FROM atendeia_conversations c JOIN atendeia_channels ch ON ch.id=c.channel_id
    WHERE ch.instance_name=${instancia} AND ch.provider='evolution' AND c.remote_jid=${`${numero}@s.whatsapp.net`}
      AND c.is_deleted=false AND ch.is_deleted=false AND c.status<>'closed'`))[0];
}

const alterarPausaSchema=z.strictObject({id:z.uuid(),version:z.number().int().min(0).max(2147483647),pausar:z.boolean()});
export async function alterarPausaIa(banco:BancoSql,ator:SessaoAtiva,entrada:unknown) {
  const dados=alterarPausaSchema.parse(entrada);
  return banco.transaction(async tx=>{
    const autor=await autorizar(tx,ator,"operador");
    const [alterada]=linhas<{version:number}>(await tx.execute(sql`
      UPDATE atendeia_conversations c SET ai_paused=${dados.pausar},
        ai_resumed_at=CASE WHEN ${dados.pausar} THEN c.ai_resumed_at ELSE clock_timestamp() END,
        updated_at=clock_timestamp(),version=c.version+1,modified_by=${autor}
      WHERE c.id=${dados.id} AND c.version=${dados.version} AND c.is_deleted=false AND c.status<>'closed'
        AND EXISTS(SELECT 1 FROM atendeia_contacts p WHERE p.id=c.contact_id AND p.is_deleted=false)
        AND EXISTS(SELECT 1 FROM atendeia_channels ch WHERE ch.id=c.channel_id AND ch.is_deleted=false)
      RETURNING c.version`));
    if(!alterada)throw new ErroDeNegocio("Esta conversa mudou ou foi encerrada. Atualize a caixa de entrada e tente novamente.");
    await auditar(tx,autor,dados.id,dados.pausar?"ia_pausada_no_painel":"ia_despausada_no_painel");
    return alterada;
  });
}

type ConversaBloqueada={id:string;version:number;instancia:string;numero:string;responsavel:string|null;assumida:boolean;retomada:string|null};
async function bloquearConversa(tx:TransacaoSql,id:string) {
  const [conversa]=linhas<ConversaBloqueada>(await tx.execute(sql`SELECT c.id,c.version,ch.instance_name instancia,p.phone numero,
    c.assigned_to responsavel,${atendimentoHumanoVigente} assumida,c.ai_resumed_at::text retomada
    FROM atendeia_conversations c JOIN atendeia_channels ch ON ch.id=c.channel_id JOIN atendeia_contacts p ON p.id=c.contact_id
    WHERE c.id=${id} AND c.is_deleted=false AND c.status<>'closed' AND ch.is_deleted=false AND p.is_deleted=false FOR UPDATE OF c`));
  if(!conversa)throw new ErroDeNegocio("Conversa indisponível.");
  return conversa;
}

async function registrarControleHumano(tx:TransacaoSql,conversa:ConversaBloqueada,autor:string,assumir:boolean) {
  const rows=linhas(await tx.execute(sql`UPDATE atendeia_conversations c SET human_takeover=${assumir},
    human_takeover_until=${assumir?sql`clock_timestamp()+${duracaoAtendimentoHumano}`:null},
    assigned_to=${assumir?autor:null},status='open',
    ai_paused=CASE WHEN ${assumir} THEN c.ai_paused ELSE false END,
    ai_resumed_at=CASE WHEN ${assumir} THEN c.ai_resumed_at ELSE clock_timestamp() END,
    updated_at=clock_timestamp(),version=c.version+1,modified_by=${autor}
    WHERE c.id=${conversa.id} AND c.version=${conversa.version} AND c.is_deleted=false RETURNING c.id`));
  if(!rows.length)throw new ErroDeNegocio("Conversa indisponível.");
  const acao=assumir?"conversa_assumida":"conversa_devolvida_ia";
  await auditar(tx,autor,conversa.id,acao);
}

export async function assumirConversa(banco:BancoSql,ator:SessaoAtiva,entrada:unknown) {
  const v=z.strictObject({id:z.uuid(),assumir:z.boolean()}).parse(entrada);
  return banco.transaction(async tx=>{
    const autor=await autorizar(tx,ator);
    const conversa=await bloquearConversa(tx,v.id);
    await registrarControleHumano(tx,conversa,autor,v.assumir);
  });
}
export async function enviarManual(banco:BancoSql,ator:SessaoAtiva,entrada:unknown,dependencias:{settings:typeof effectiveSettings;send:typeof sendReply;sendMidia?:typeof enviarMidiaManual}={settings:effectiveSettings,send:sendReply}) {
  const v=z.strictObject({id:z.uuid(),texto:z.string().trim().max(4000),chave:z.uuid(),midia:midiaManualSchema.optional()})
    .refine(v=>!!v.texto||!!v.midia,"Digite uma mensagem ou anexe um arquivo.")
    .refine(v=>v.midia?.tipo!=="audio"||!v.texto,"Envie o áudio separado do texto.")
    .refine(v=>v.midia?.tipo!=="sticker"||!v.texto,"Envie a figurinha separada do texto.")
    .refine(v=>!v.midia||v.texto.length<=1024,"A legenda deve ter até 1024 caracteres.").parse(entrada);
  const midia=v.midia?validarMidiaManual(v.midia):undefined;
  const rotulos={audio:"Áudio enviado",image:"Imagem enviada",video:"Vídeo enviado",document:"Documento enviado",sticker:"Figurinha enviada"};
  const conteudo=midia?`[${rotulos[midia.tipo]}]${v.texto?` ${v.texto}`:""}`:v.texto;
  const settings=await dependencias.settings();
  const envio=await banco.transaction(async tx=>{
    const autor=await autorizar(tx,ator);
    const c=await bloquearConversa(tx,v.id);
    if(c.assumida&&c.responsavel&&c.responsavel!==autor)throw new ErroDeNegocio("Esta conversa está com outro atendente. Assuma a conversa para enviar.");
    const canal=configurarCanalManual(settings,c.instancia,c.numero);
    const [anterior]=linhas<{status:string}>(await tx.execute(sql`SELECT status FROM atendeia_atendimento_envios WHERE chave=${v.chave} AND is_deleted=false`));
    if(anterior)throw new ErroDeNegocio(anterior.status==="enviado"?"Esta mensagem já foi enviada. Atualize o histórico.":"Entrega pendente ou incerta. Confira o WhatsApp antes de reenviar.");
    await registrarControleHumano(tx,c,autor,true);
    const [novo]=linhas<{id:string}>(await tx.execute(sql`INSERT INTO atendeia_atendimento_envios(conversa_id,chave,modified_by) VALUES (${c.id},${v.chave},${autor}) RETURNING id`));
    await auditar(tx,autor,novo.id,"mensagem_manual_reservada");return {id:novo.id,config:canal.config,numero:canal.numero,autor,retomada:c.retomada};
  });
  let provedorId:string;
  try{provedorId=midia?await (dependencias.sendMidia??enviarMidiaManual)(envio.config,envio.numero,midia,v.texto):await dependencias.send(envio.config,envio.numero,v.texto);}
  catch{
    await banco.transaction(async tx=>{await tx.execute(sql`UPDATE atendeia_atendimento_envios SET status='incerto',updated_at=clock_timestamp(),modified_by=${envio.autor} WHERE id=${envio.id} AND is_deleted=false`);await auditar(tx,envio.autor,envio.id,"mensagem_manual_incerta");});
    throw new ErroDeNegocio("Entrega incerta. Confira o WhatsApp antes de reenviar.");
  }
  await banco.transaction(async tx=>{
    await tx.execute(sql`INSERT INTO atendeia_messages(conversation_id,provider_message_id,direction,sender_type,content,message_type,delivery_status,modified_by)
      VALUES (${v.id},${provedorId},'outbound','agent',${conteudo},${midia?.tipo??"text"},'sent',${envio.autor})
      ON CONFLICT (conversation_id,provider_message_id) DO UPDATE SET sender_type='agent',content=${conteudo},message_type=${midia?.tipo??"text"},modified_by=${envio.autor},updated_at=clock_timestamp(),version=atendeia_messages.version+1 WHERE atendeia_messages.is_deleted=false`);
    await tx.execute(sql`UPDATE atendeia_atendimento_envios SET status='enviado',provedor_id=${provedorId},updated_at=clock_timestamp(),modified_by=${envio.autor} WHERE id=${envio.id} AND is_deleted=false`);
    await tx.execute(sql`UPDATE atendeia_conversations c SET last_message_at=greatest(c.last_message_at,clock_timestamp()),
      human_takeover_until=CASE WHEN c.assigned_to=${envio.autor} AND c.human_takeover_until IS NOT NULL
        AND c.ai_resumed_at IS NOT DISTINCT FROM ${envio.retomada}::timestamptz
        THEN greatest(c.human_takeover_until,clock_timestamp()+${duracaoAtendimentoHumano}) ELSE c.human_takeover_until END,
      updated_at=clock_timestamp(),version=c.version+1,modified_by=${envio.autor} WHERE c.id=${v.id} AND c.is_deleted=false`);
    await auditar(tx,envio.autor,envio.id,"mensagem_manual_enviada");
  });
}
