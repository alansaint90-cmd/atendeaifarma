import { sql } from "drizzle-orm";
import { bigint, check, jsonb, pgSequence, pgTable, uuid } from "drizzle-orm/pg-core";
import type { ProdutoTekFarma } from "../../farmacia/tekfarma/estoque";
import { users } from "../schema";
import { colunasAuditoria, instante } from "./_compartilhado";

const idDaCopia = sql`'872945a2-be0b-41ea-a8c5-aeb51a34fa96'::uuid`;
export const sequenciaCopiaTekFarma = pgSequence("atendeia_tekfarma_estoque_versao_seq", { cache: 1 });

export const copiasEstoqueTekFarma = pgTable("atendeia_tekfarma_estoque_copias", {
  id: uuid("id").primaryKey().default(idDaCopia),
  versao: bigint("versao", { mode: "bigint" }).notNull(),
  consultadoEm: instante("consultado_em").notNull(),
  produtos: jsonb("produtos").$type<ProdutoTekFarma[]>().notNull(),
  ...colunasAuditoria,
  modified_by: uuid("modified_by").notNull().references(() => users.id, { onDelete: "restrict", onUpdate: "restrict" }),
}, tabela => [
  check("atendeia_tekfarma_copia_unica", sql`${tabela.id} = ${idDaCopia}`),
  check("atendeia_tekfarma_copia_versao_positiva", sql`${tabela.versao} > 0`),
  check("atendeia_tekfarma_copia_produtos_lista", sql`jsonb_typeof(${tabela.produtos}) = 'array'`),
]);
