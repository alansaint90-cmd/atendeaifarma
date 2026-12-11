import { sql } from "drizzle-orm";

export const duracaoAtendimentoHumano = sql`interval '1 hour'`;

export const atendimentoHumanoVigente = sql`(c.human_takeover AND
  (c.human_takeover_until IS NULL OR c.human_takeover_until > clock_timestamp()))`;

export function mensagemAnteriorARetomada(instante: number) {
  return sql`coalesce(to_timestamp(${instante}) < date_trunc('second', greatest(c.ai_resumed_at, c.human_takeover_until)), false)`;
}
