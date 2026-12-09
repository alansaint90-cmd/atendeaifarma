import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { channels, conversations, messages, users } from "../schema";
import { colunasAuditoria, instante } from "./_compartilhado";
import { listaSql, STATUS_AVISO_ATENDIMENTO } from "./_enums";

export const avisosAtendimento = pgTable("atendeia_atendimento_avisos", {
  id: uuid("id").primaryKey().defaultRandom(),
  conversaId: uuid("conversa_id").notNull().references(() => conversations.id, { onDelete: "restrict", onUpdate: "restrict" }),
  canalId: uuid("canal_id").notNull().references(() => channels.id, { onDelete: "restrict", onUpdate: "restrict" }),
  origemId: uuid("origem_id").notNull().references(() => messages.id, { onDelete: "restrict", onUpdate: "restrict" }),
  instancia: text("instancia").notNull(),
  status: text("status").notNull().default("pendente"),
  versao: integer("versao").notNull().default(0),
  iniciadoEm: instante("iniciado_em"),
  codigo: text("codigo"),
  provedorId: text("provedor_id"),
  ...colunasAuditoria,
  modified_by: uuid("modified_by").notNull().references(() => users.id, { onDelete: "restrict", onUpdate: "restrict" }),
}, tabela => [
  uniqueIndex("atendeia_atendimento_aviso_origem").on(tabela.origemId),
  index("atendeia_atendimento_avisos_pendentes").on(tabela.created_at, tabela.id)
    .where(sql`${tabela.is_deleted}=false AND ${tabela.status}='pendente'`),
  index("atendeia_atendimento_avisos_reservados").on(tabela.iniciadoEm, tabela.id)
    .where(sql`${tabela.is_deleted}=false AND ${tabela.status}='enviando'`),
  check("atendeia_atendimento_avisos_status", sql`${tabela.status} IN (${sql.raw(listaSql(STATUS_AVISO_ATENDIMENTO))})`),
]);
