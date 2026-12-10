import { sql } from "drizzle-orm";
import { z } from "zod";
import { ErroDeNegocio } from "../../acao";
import { linhas, type BancoSql } from "../../db/porta";
import { comprasAssistidas as tabela } from "../../db/schema/compra-assistida";
import { MSG_COLISAO, travaDeColisao, vivos } from "../../db/soft-delete";
import { auditar, autorizar, type AtorFarmacia } from "../comum";
import { periodoFarmaciaSchema } from "../periodo";
import { DESFECHOS_SOLICITACAO, STATUS_ATENDIMENTO_SOLICITACAO, TAMANHO_PAGINA_SOLICITACOES,
  type SolicitacaoCompraLista } from "./andamento";

const buscaSolicitacoesSchema = z.strictObject({
  termo: z.string().trim().max(120).default(""),
  periodo: periodoFarmaciaSchema.nullable().default(null),
  pagina: z.number().int().min(1).max(100_000).default(1),
  status: z.union([z.literal(""), z.enum(STATUS_ATENDIMENTO_SOLICITACAO)]).default(""),
});
const andamentoSchema = z.strictObject({
  id: z.uuid(),
  atualizadoEm: z.iso.datetime({ precision: 3 }),
  status: z.enum(STATUS_ATENDIMENTO_SOLICITACAO),
  desfecho: z.enum(DESFECHOS_SOLICITACAO).optional(),
}).refine(v => (v.status === "finalizado") === Boolean(v.desfecho),
  { message: "Informe o desfecho da entrega somente ao finalizar o pedido.", path: ["desfecho"] });

export async function listarSolicitacoesCompra(banco: BancoSql, ator: AtorFarmacia, entrada: unknown) {
  const filtros = buscaSolicitacoesSchema.parse(entrada);
  const data = tabela.encaminhadoEm;
  const periodo = filtros.periodo ? sql`AND ${data}>=(${filtros.periodo.inicio}::date::timestamp AT TIME ZONE 'America/Sao_Paulo')
    AND ${data}<((${filtros.periodo.fim}::date+1)::timestamp AT TIME ZONE 'America/Sao_Paulo')` : sql.empty();
  const status = filtros.status ? sql`AND ${tabela.statusAtendimento}=${filtros.status}` : sql.empty();
  const busca = filtros.termo ? sql`AND (position(lower(${filtros.termo}) in lower(concat_ws(' ', ${tabela.id}::text, c.name, c.phone, ${tabela.dados}->>'destinatario')))>0
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(${tabela.dados}->'itens') AS i WHERE position(lower(${filtros.termo}) in lower(i->>'descricao'))>0))` : sql.empty();
  const origem = sql`FROM ${tabela} JOIN atendeia_conversations cv ON cv.id=${tabela.conversaId}
    JOIN atendeia_contacts c ON c.id=cv.contact_id
    WHERE ${vivos(tabela)} AND ${tabela.fase}='encaminhada' ${periodo} ${status} ${busca}`;

  return banco.transaction(async tx => {
    await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`);
    await autorizar(tx, ator, "operador");
    const [resumo] = linhas<{ total: number }>(await tx.execute(sql`SELECT count(*)::int total ${origem}`));
    // Conversas e contatos arquivados continuam identificando solicitações históricas.
    const solicitacoes = linhas<SolicitacaoCompraLista>(await tx.execute(sql`
      SELECT ${tabela.id} AS id, c.name AS cliente, c.phone AS telefone,
        to_char(${data} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS data,
        to_char(${tabela.updated_at} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "atualizadoEm",
        ${tabela.statusAtendimento} AS status, ${tabela.desfechoEntrega} AS desfecho, ${tabela.conversaId} AS "conversaId",
        ${tabela.dados}->>'endereco' AS endereco, ${tabela.dados}->>'destinatario' AS destinatario,
        ${tabela.dados}->>'pagamento' AS "formaPagamento", coalesce((
          SELECT jsonb_agg(jsonb_build_object('descricao', item->>'descricao', 'quantidade', item->'quantidade') ORDER BY ord)
          FROM jsonb_array_elements(${tabela.dados}->'itens') WITH ORDINALITY AS anotado(item, ord)
        ), '[]'::jsonb) AS itens
      ${origem}
      ORDER BY ${data} DESC, ${tabela.id}
      LIMIT ${TAMANHO_PAGINA_SOLICITACOES} OFFSET ${(filtros.pagina - 1) * TAMANHO_PAGINA_SOLICITACOES}
    `));
    return { solicitacoes, total: resumo.total };
  });
}

export async function alterarAndamentoSolicitacao(banco: BancoSql, ator: AtorFarmacia, entrada: unknown) {
  const { id, atualizadoEm, status, desfecho } = andamentoSchema.parse(entrada);
  return banco.transaction(async tx => {
    const autor = await autorizar(tx, ator, "operador");
    const [alterada] = linhas<{ id: string }>(await tx.execute(sql`
      UPDATE ${tabela} SET status_atendimento=${status}, desfecho_entrega=${desfecho ?? null},
        updated_at=greatest(clock_timestamp(), updated_at+interval '1 millisecond'), modified_by=${autor}
      WHERE ${travaDeColisao(tabela, id, new Date(atualizadoEm))} AND ${tabela.fase}='encaminhada'
      RETURNING id
    `));
    if (!alterada) throw new ErroDeNegocio(MSG_COLISAO);
    await auditar(tx, autor, id, `compra_assistida_andamento_${status}${desfecho ? `_${desfecho}` : ""}`);
    return alterada;
  });
}
