import { sql } from "drizzle-orm";
import type { SessaoAtiva } from "../auth/permissoes";
import { systemUserId } from "../db/bootstrap";
import { linhas, type BancoSql } from "../db/porta";
import { auditLogs, channels, contacts, conversations } from "../db/schema";
import { comprasAssistidas } from "../db/schema/compra-assistida";
import { pedidos } from "../db/schema/farmacia";
import { vivos } from "../db/soft-delete";
import { acaoSolicitacaoPreco } from "./avisos-atendimento";
import { autorizar } from "./comum";

export type AvisoSonoro = { id: string; tipo: "pedido" | "atendimento" };

const limitePorTipo = 50;
const janelaRecente = sql`now() - interval '5 minutes'`;

export async function consultarAvisosSonoros(banco: BancoSql, ator: SessaoAtiva): Promise<AvisoSonoro[]> {
  return banco.transaction(async tx => {
    await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`);
    await autorizar(tx, ator, "operador");
    return linhas<AvisoSonoro>(await tx.execute(sql`
      WITH pedidos_recentes AS (
        SELECT 'pedido:' || ${pedidos.id}::text AS id, ${pedidos.created_at} AS instante FROM ${pedidos}
        WHERE ${vivos(pedidos)} AND ${pedidos.created_at} >= ${janelaRecente}
        UNION ALL
        SELECT 'solicitacao:' || ${comprasAssistidas.id}::text AS id, ${comprasAssistidas.encaminhadoEm} AS instante
        FROM ${comprasAssistidas}
        WHERE ${vivos(comprasAssistidas)} AND ${comprasAssistidas.fase} = 'encaminhada'
          AND ${comprasAssistidas.encaminhadoEm} >= ${janelaRecente}
        ORDER BY instante DESC, id LIMIT ${limitePorTipo}
      ), atendimentos_recentes AS (
        SELECT 'atendimento:' || encaminhamento.id::text AS id, encaminhamento.instante
        FROM ${conversations}
        JOIN ${contacts} ON ${contacts.id} = ${conversations.contactId}
        JOIN ${channels} ON ${channels.id} = ${conversations.channelId}
        CROSS JOIN LATERAL (
          SELECT ${auditLogs.id} AS id, ${auditLogs.createdAt} AS instante
          FROM ${auditLogs}
          WHERE ${vivos({ is_deleted: auditLogs.isDeleted })} AND ${auditLogs.entityType} = 'conversa'
            AND ${auditLogs.entityId} = ${conversations.id} AND ${auditLogs.modifiedBy} = ${systemUserId}
            AND ${auditLogs.action} IN ('atendimento_transferido', 'entrega_encaminhada_equipe', ${acaoSolicitacaoPreco})
            AND ${auditLogs.createdAt} >= ${janelaRecente}
          ORDER BY ${auditLogs.createdAt} DESC, ${auditLogs.id} LIMIT 1
        ) encaminhamento
        WHERE ${vivos({ is_deleted: conversations.isDeleted })} AND ${conversations.status} = 'pending'
          AND ${conversations.updatedAt} >= ${janelaRecente}
          AND ${vivos({ is_deleted: contacts.isDeleted })} AND ${vivos({ is_deleted: channels.isDeleted })}
        ORDER BY instante DESC, id LIMIT ${limitePorTipo}
      )
      SELECT id, 'pedido' AS tipo FROM pedidos_recentes
      UNION ALL
      SELECT id, 'atendimento' AS tipo FROM atendimentos_recentes
    `));
  });
}
