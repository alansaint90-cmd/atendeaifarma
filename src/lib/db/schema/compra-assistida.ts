import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { CompraAssistida, RespostaCompraAssistida } from "../../farmacia/compra-assistida/repositorio";
import { conversations, messages, users } from "../schema";
import { colunasAuditoria, instante } from "./_compartilhado";
import { DESFECHOS_SOLICITACAO, FASES_COMPRA_ASSISTIDA, listaSql, STATUS_ATENDIMENTO_SOLICITACAO } from "./_enums";

const autor = () => uuid("modified_by").notNull().references(() => users.id, { onDelete: "restrict", onUpdate: "restrict" });

export const comprasAssistidas = pgTable("atendeia_compras_assistidas", {
  id: uuid("id").primaryKey().defaultRandom(),
  conversaId: uuid("conversa_id").notNull().references(() => conversations.id, { onDelete: "restrict", onUpdate: "restrict" }),
  versao: integer("versao").notNull(),
  fase: text("fase").notNull(),
  dados: jsonb("dados").$type<Omit<CompraAssistida, "fase">>().notNull(),
  encaminhadoEm: instante("encaminhado_em"),
  statusAtendimento: text("status_atendimento").notNull().default("a_concluir"),
  desfechoEntrega: text("desfecho_entrega"),
  ...colunasAuditoria,
  modified_by: autor(),
}, tabela => [
  uniqueIndex("atendeia_compra_assistida_versao").on(tabela.conversaId, tabela.versao),
  uniqueIndex("atendeia_compra_assistida_aberta").on(tabela.conversaId)
    .where(sql`${tabela.is_deleted}=false AND ${tabela.fase}<>'encaminhada'`),
  index("atendeia_compra_assistida_encaminhada").on(tabela.encaminhadoEm, tabela.id)
    .where(sql`${tabela.is_deleted}=false AND ${tabela.fase}='encaminhada'`),
  check("atendeia_compra_assistida_versao_positiva", sql`${tabela.versao}>0`),
  check("atendeia_compra_assistida_fase", sql`${tabela.fase} IN (${sql.raw(listaSql(FASES_COMPRA_ASSISTIDA))})`),
  check("atendeia_compra_assistida_dados", sql`jsonb_typeof(${tabela.dados})='object'`),
  check("atendeia_compra_assistida_data_encaminhamento", sql`(${tabela.fase}='encaminhada')=(${tabela.encaminhadoEm} IS NOT NULL)`),
  check("atendeia_compra_assistida_status_atendimento", sql`${tabela.statusAtendimento} IN (${sql.raw(listaSql(STATUS_ATENDIMENTO_SOLICITACAO))})`),
  check("atendeia_compra_assistida_desfecho_entrega", sql`(${tabela.statusAtendimento}='finalizado')=(${tabela.desfechoEntrega} IS NOT NULL)
    AND (${tabela.desfechoEntrega} IS NULL OR ${tabela.desfechoEntrega} IN (${sql.raw(listaSql(DESFECHOS_SOLICITACAO))}))`),
]);

export const eventosCompraAssistida = pgTable("atendeia_compras_assistidas_eventos", {
  id: uuid("id").primaryKey().defaultRandom(),
  compraId: uuid("compra_id").notNull().references(() => comprasAssistidas.id, { onDelete: "restrict", onUpdate: "restrict" }),
  mensagemId: uuid("mensagem_id").notNull().references(() => messages.id, { onDelete: "restrict", onUpdate: "restrict" }),
  resposta: jsonb("resposta").$type<RespostaCompraAssistida>().notNull(),
  ...colunasAuditoria,
  modified_by: autor(),
}, tabela => [
  uniqueIndex("atendeia_compra_assistida_evento_mensagem").on(tabela.mensagemId),
  index("atendeia_compra_assistida_eventos_compra").on(tabela.compraId),
  check("atendeia_compra_assistida_resposta", sql`jsonb_typeof(${tabela.resposta})='object'`),
]);
