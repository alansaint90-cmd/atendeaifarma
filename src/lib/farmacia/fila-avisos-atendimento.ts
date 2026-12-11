import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { systemUserId } from "../db/bootstrap";
import { linhas, type TransacaoSql } from "../db/porta";
import { avisosAtendimento } from "../db/schema/avisos-atendimento";
import { auditar } from "./comum";
import { atendimentoHumanoVigente, mensagemAnteriorARetomada } from "./atendimento-humano";

export const origemDoAvisoSchema = z.strictObject({
  identidade: z.string().regex(/^[a-f0-9]{64}$/),
  instante: z.number().int().positive().max(253_402_300_799),
});
const entradaSchema = z.strictObject({
  conversaId: z.uuid(),
  instancia: z.string().min(1).max(100).regex(/^[\p{L}\p{N}_. -]+$/u),
  origem: origemDoAvisoSchema,
});
export const telefoneDoAviso = /^([1-9]\d{6,14})@s\.whatsapp\.net$/;
export const solicitacaoPrecoSchema = entradaSchema.omit({ conversaId: true }).extend({
  numero: z.string().regex(/^[1-9]\d{6,14}$/u),
});
export type OrigemDoAviso = z.infer<typeof origemDoAvisoSchema>;

type MensagemDeOrigem = { id: string; canalId: string; conversaId: string; jid: string; versao: number; iaPausada: boolean };

export async function identificarMensagemDeOrigem(tx: TransacaoSql, instancia: string, origem: OrigemDoAviso, filtroConversa: SQL) {
  const [mensagem] = linhas<MensagemDeOrigem>(await tx.execute(sql`
    SELECT m.id, ch.id AS "canalId", c.id AS "conversaId", c.remote_jid AS jid, c.version AS versao,
      (c.ai_paused OR ${atendimentoHumanoVigente}) AS "iaPausada"
    FROM atendeia_conversations c JOIN atendeia_channels ch ON ch.id=c.channel_id
      JOIN atendeia_contacts p ON p.id=c.contact_id JOIN atendeia_messages m ON m.conversation_id=c.id
    WHERE ${filtroConversa} AND c.status<>'closed' AND c.is_deleted=false AND p.is_deleted=false
      AND NOT (${mensagemAnteriorARetomada(origem.instante)})
      AND ch.instance_name=${instancia} AND ch.provider='evolution' AND ch.is_deleted=false
      AND m.direction='inbound' AND m.is_deleted=false AND m.sent_at=to_timestamp(${origem.instante})
      AND encode(sha256(convert_to(ch.instance_name || ':' || m.provider_message_id, 'UTF8')), 'hex')=${origem.identidade}
    FOR UPDATE OF c
  `));
  return mensagem && telefoneDoAviso.test(mensagem.jid) ? mensagem : undefined;
}

export async function enfileirarAviso(tx: TransacaoSql, mensagem: MensagemDeOrigem, instancia: string) {
  const [aviso] = linhas<{ id: string }>(await tx.execute(sql`
    INSERT INTO ${avisosAtendimento} (conversa_id, canal_id, origem_id, instancia, modified_by)
    VALUES (${mensagem.conversaId}, ${mensagem.canalId}, ${mensagem.id}, ${instancia}, ${systemUserId})
    ON CONFLICT DO NOTHING RETURNING id
  `));
  if (aviso) await auditar(tx, systemUserId, aviso.id, "aviso_atendimento_enfileirado");
  return aviso;
}

export async function enfileirarAvisoAtendimento(tx: TransacaoSql, entrada: z.input<typeof entradaSchema>): Promise<boolean> {
  const validacao = entradaSchema.safeParse(entrada);
  if (!validacao.success) return false;
  const { conversaId, instancia, origem } = validacao.data;
  const mensagem = await identificarMensagemDeOrigem(tx, instancia, origem, sql`c.id=${conversaId}`);
  return Boolean(mensagem && await enfileirarAviso(tx, mensagem, instancia));
}
