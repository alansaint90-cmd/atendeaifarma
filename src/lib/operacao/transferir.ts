import { sql } from "drizzle-orm";
import { linhas, type BancoSql, type TransacaoSql } from "../db/porta";
import { systemUserId } from "../db/bootstrap";
import type { MotivoTransferencia } from "../agent/providers";
import type { MensagemConfirmadaIa } from "./atribuir-ia";
import { notificarSolicitacaoDePreco } from "../farmacia/avisos-atendimento";
import { enfileirarAvisoAtendimento } from "../farmacia/fila-avisos-atendimento";
import { atendimentoHumanoVigente, mensagemAnteriorARetomada } from "../farmacia/atendimento-humano";

type Origem = NonNullable<MensagemConfirmadaIa["origem"]>;

export async function transferirAtendimento(banco: BancoSql, instancia: string, numero: string, destino: string,
  motivo?: MotivoTransferencia, origem?: Origem): Promise<void | false> {
  if (motivo === "consulta_preco") {
    if (!origem || !await notificarSolicitacaoDePreco(banco, instancia, numero, origem)) return false;
    return;
  }
  return banco.transaction(tx => transferirEmTransacao(tx, instancia, numero, destino, motivo, origem));
}

export function encaminharFotoRecebida(tx: TransacaoSql, instancia: string, numero: string, origem: Origem) {
  return transferirEmTransacao(tx, instancia, numero, null, "imagem_recebida", origem);
}

async function transferirEmTransacao(tx: TransacaoSql, instancia: string, numero: string, destino: string | null,
  motivo?: MotivoTransferencia | "imagem_recebida", origem?: Origem): Promise<void | false> {
  const imagem = motivo === "imagem_recebida";
  const foraEscopo = motivo === "fora_escopo";
  const exigeOrigem = motivo === "estoque_tekfarma" || motivo === "falha_atendimento" || foraEscopo || imagem;
  if (exigeOrigem && !origem) return false;
  const encaminhamento = Boolean(origem || motivo);
  const filtroPausa = origem ? sql`AND NOT (${mensagemAnteriorARetomada(origem.instante)})
    ${imagem ? sql`` : sql`AND NOT c.ai_paused`}` : sql``;
  const [setor] = destino ? linhas<{ id: string }>(await tx.execute(sql`SELECT id FROM atendeia_departments
    WHERE name=${destino} AND is_deleted=false`)) : [];
  if (!setor && !origem) throw new Error("Destino de atendimento indisponível.");
  const [conversa] = linhas<{ id: string; version: number; assumida: boolean; vencida: boolean; assigned_to: string | null;
    status: string; department_id: string | null }>(await tx.execute(sql`
    SELECT c.id,c.version,c.assigned_to,c.status,c.department_id,(${atendimentoHumanoVigente}) assumida,
      (c.human_takeover_until IS NOT NULL AND c.human_takeover_until<=clock_timestamp()) vencida
    FROM atendeia_conversations c JOIN atendeia_channels ch ON ch.id=c.channel_id
    JOIN atendeia_contacts p ON p.id=c.contact_id AND p.is_deleted=false
    WHERE ch.instance_name=${instancia} AND ch.provider='evolution' AND ch.is_deleted=false
      AND c.remote_jid=${`${numero}@s.whatsapp.net`} AND c.is_deleted=false AND c.status<>'closed'
      ${filtroPausa} FOR UPDATE OF c`));
  if (!conversa && origem) return false;
  if (!conversa) throw new Error("Conversa indisponível para transferência.");
  if (encaminhamento && conversa.assumida) {
    if (origem) return false;
    if (conversa.status === "pending" && !conversa.assigned_to && conversa.department_id === setor?.id) return;
    throw new Error("Conversa já assumida pela equipe.");
  }
  if (origem && !await enfileirarAvisoAtendimento(tx, {conversaId:conversa.id,instancia,origem})) return false;
  const responsavel = (foraEscopo || !setor) && !conversa.vencida ? conversa.assigned_to : null;
  await tx.execute(sql`UPDATE atendeia_conversations SET status='pending',department_id=${setor?.id ?? conversa.department_id},
    assigned_to=${responsavel},human_takeover=human_takeover OR ${encaminhamento},
    human_takeover_until=CASE WHEN ${encaminhamento} THEN NULL ELSE human_takeover_until END,
    version=version+1,updated_at=now(),modified_by=${systemUserId}
    WHERE id=${conversa.id} AND version=${conversa.version} AND is_deleted=false`);
  await tx.execute(sql`INSERT INTO atendeia_audit_logs(action,entity_type,entity_id,changed_fields,modified_by)
    VALUES ('atendimento_transferido','conversa',${conversa.id},'["status","department_id","assigned_to"]'::jsonb,${systemUserId})`);
  if (motivo) await tx.execute(sql`INSERT INTO atendeia_audit_logs(action,entity_type,entity_id,changed_fields,modified_by)
    VALUES (${foraEscopo ? "fora_escopo_pendente" : `${motivo}_equipe_notificada`},'conversa',${conversa.id},'["human_takeover","status"]'::jsonb,${systemUserId})`);
}
