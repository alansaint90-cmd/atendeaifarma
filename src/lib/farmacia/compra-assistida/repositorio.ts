import { sql } from "drizzle-orm";
import { z } from "zod";
import { ErroDeNegocio } from "../../acao";
import { linhas, type BancoSql, type TransacaoSql } from "../../db/porta";
import { FASES_COMPRA_ASSISTIDA } from "../../db/schema/_enums";
import { comprasAssistidas, eventosCompraAssistida } from "../../db/schema/compra-assistida";
import { travaDeColisao, vivos } from "../../db/soft-delete";
import { auditar, autorizar } from "../comum";
import { atendimentoHumanoVigente, mensagemAnteriorARetomada } from "../atendimento-humano";

export const LIMITE_ITENS_COMPRA_ASSISTIDA = 12;
export const LIMITE_QUANTIDADE_COMPRA_ASSISTIDA = 9_999;
export const LIMITE_CONSULTAS_COMPRA_ASSISTIDA = 24;

const texto = (limite: number) => z.string().trim().min(1).max(limite)
  .refine(valor => !/[\p{C}\p{Zl}\p{Zp}]/u.test(valor));
const descricao = texto(256);
const quantidade = z.number().int().min(1).max(LIMITE_QUANTIDADE_COMPRA_ASSISTIDA);
const identidadeDoProduto = { produtoId: z.uuid().optional(), idExterno: z.string().regex(/^(?:codigo|ean):[\p{L}\p{N}_.-]{1,60}$/u).optional(),
  precoUnitario: z.string().regex(/^\d{1,12}\.\d{2}$/u).optional() };
const fonteUnica = (item: { produtoId?: string; idExterno?: string }) => !(item.produtoId && item.idExterno);
const consultaSchema = z.strictObject({ termo: texto(120), opcoes: z.array(descricao).min(1).max(8),
  indicesEmEscolha: z.array(z.number().int().min(0).max(7)).min(2).max(8).optional(),
  opcoesDetalhes: z.array(z.strictObject({ descricao, ...identidadeDoProduto, quantidadeSolicitada: quantidade.optional(), acrescentar: z.literal(true).optional() })
    .refine(fonteUnica)).max(8).optional(),
}).refine(consulta => !consulta.opcoesDetalhes || (new Set(consulta.opcoesDetalhes.map(item => item.descricao)).size === consulta.opcoesDetalhes.length
  && consulta.opcoesDetalhes.every(item => consulta.opcoes.includes(item.descricao))), "A opção precisa ter sido exibida ao cliente.")
  .refine(({ indicesEmEscolha, opcoes }) => !indicesEmEscolha ||
    (new Set(indicesEmEscolha).size === indicesEmEscolha.length && indicesEmEscolha.every(indice => indice < opcoes.length)),
  "A lista deve usar os índices originais das apresentações.");
const compraSchema = z.strictObject({
  fase: z.enum(FASES_COMPRA_ASSISTIDA),
  itens: z.array(z.strictObject({
    descricao, quantidade, ...identidadeDoProduto,
  }).refine(fonteUnica)).max(LIMITE_ITENS_COMPRA_ASSISTIDA),
  oferta: consultaSchema.optional(),
  consultasPendentes: z.array(consultaSchema).max(LIMITE_CONSULTAS_COMPRA_ASSISTIDA).optional(),
  conferindoConsultas: z.literal(true).optional(),
  confirmandoItens: z.literal(true).optional(),
  selecao: z.strictObject({ descricao, acrescentar: z.boolean() }).optional(),
  adicionarDepois: z.literal(true).optional(),
  edicaoPendente: z.array(z.strictObject({ termo: texto(120), escolhida: texto(256).optional() })).min(1).max(LIMITE_ITENS_COMPRA_ASSISTIDA).optional(),
  endereco: texto(500).optional(),
  destinatario: texto(120).optional(),
  pagamento: z.enum(["pix", "dinheiro", "cartao"]).optional(),
}).refine(compra => compra.fase === "montando" || compra.itens.length > 0, "Nenhum item informado.")
  .refine(compra => !compra.edicaoPendente || (compra.itens.length > 0 && compra.fase !== "encaminhada"), "Nenhum item disponível para edição.")
  .refine(compra => (!compra.confirmandoItens && !compra.conferindoConsultas) ||
    (compra.fase === "montando" && compra.itens.length > 0 && !compra.oferta && !compra.selecao &&
      !(compra.confirmandoItens && compra.conferindoConsultas) &&
      (!compra.conferindoConsultas || Boolean(compra.consultasPendentes?.length))), "Revisão de produtos inválida.")
  .refine(compra => !["destinatario", "pagamento", "encaminhada"].includes(compra.fase) || Boolean(compra.endereco), "Endereço ainda não informado.")
  .refine(compra => !["pagamento", "encaminhada"].includes(compra.fase) || Boolean(compra.destinatario), "Destinatário ainda não informado.")
  .refine(compra => compra.fase !== "encaminhada" || Boolean(compra.pagamento), "Forma de pagamento ainda não informada.");

const respostaSchema = z.strictObject({
  mensagens: z.array(z.string().trim().min(1).max(6_000)).min(1).max(3),
  encaminharEntrega: z.literal(true).optional(),
});
const decisaoSchema = z.strictObject({ compra: compraSchema, resposta: respostaSchema })
  .refine(decisao => (decisao.compra.fase === "encaminhada") === (decisao.resposta.encaminharEntrega === true),
    "A confirmação de encaminhamento exige a compra completa.");
const origemSchema = z.strictObject({
  identidade: z.string().regex(/^[a-f0-9]{64}$/),
  instante: z.number().int().positive().max(253_402_300_799),
});

export type CompraAssistida = z.infer<typeof compraSchema>;
export type RespostaCompraAssistida = z.infer<typeof respostaSchema>;
type OrigemCompraAssistida = z.infer<typeof origemSchema>;
type DecisaoCompraAssistida = z.infer<typeof decisaoSchema>;
type CompraGravada = { id: string; versao: number; atualizadoEm: string | Date; fase: string; dados: Record<string, unknown> };

const compra = comprasAssistidas;
const evento = eventosCompraAssistida;

async function lerRegistro(banco: TransacaoSql, conversaId: string): Promise<CompraGravada | undefined> {
  const [registro] = linhas<CompraGravada>(await banco.execute(sql`
    SELECT ${compra.id} AS id, ${compra.versao} AS versao, ${compra.updated_at} AS "atualizadoEm",
      ${compra.fase} AS fase, ${compra.dados} AS dados
    FROM ${compra} JOIN atendeia_conversations c ON c.id=${compra.conversaId}
      JOIN atendeia_channels ch ON ch.id=c.channel_id JOIN atendeia_contacts p ON p.id=c.contact_id
    WHERE c.id=${conversaId} AND c.status<>'closed' AND c.is_deleted=false AND ch.is_deleted=false AND p.is_deleted=false AND ${vivos(compra)}
    ORDER BY ${compra.versao} DESC LIMIT 1
  `));
  return registro;
}

function interpretarRegistro(registro: CompraGravada): CompraAssistida {
  return compraSchema.parse({ ...registro.dados, fase: registro.fase });
}

export async function lerCompraAssistida(banco: BancoSql, conversaId: string): Promise<CompraAssistida | null> {
  const registro = await lerRegistro(banco, z.uuid().parse(conversaId));
  return registro ? interpretarRegistro(registro) : null;
}

async function lerResposta(banco: TransacaoSql, conversaId: string, mensagemId: string) {
  const [repetido] = linhas<{ resposta: unknown }>(await banco.execute(sql`
    SELECT ${evento.resposta} AS resposta FROM ${evento} JOIN ${compra} ON ${compra.id}=${evento.compraId}
    WHERE ${evento.mensagemId}=${mensagemId} AND ${compra.conversaId}=${conversaId}
      AND ${vivos(evento)} AND ${vivos(compra)}
  `));
  return repetido ? respostaSchema.parse(repetido.resposta) : null;
}

async function lerRecebimento(banco: TransacaoSql, conversaId: string, mensagem: OrigemCompraAssistida, travar = false) {
  const [recebida] = linhas<{ mensagemId: string; bloqueada: boolean }>(await banco.execute(sql`
    SELECT m.id AS "mensagemId", (c.ai_paused OR ${atendimentoHumanoVigente} OR ${mensagemAnteriorARetomada(mensagem.instante)}) AS bloqueada
    FROM atendeia_messages m JOIN atendeia_conversations c ON c.id=m.conversation_id
      JOIN atendeia_channels ch ON ch.id=c.channel_id JOIN atendeia_contacts p ON p.id=c.contact_id
    WHERE c.id=${conversaId} AND c.status<>'closed' AND c.is_deleted=false AND p.is_deleted=false
      AND ch.provider='evolution' AND ch.is_deleted=false AND m.is_deleted=false AND m.direction='inbound'
      AND m.sent_at=to_timestamp(${mensagem.instante})
      AND encode(sha256(convert_to(ch.instance_name || ':' || m.provider_message_id, 'UTF8')), 'hex')=${mensagem.identidade}
    ${travar ? sql`FOR UPDATE OF c` : sql.empty()}
  `));
  return recebida;
}

export async function lerRespostaCompraAssistida(banco: BancoSql, conversaId: string, origem: OrigemCompraAssistida) {
  const id = z.uuid().parse(conversaId);
  const recebida = await lerRecebimento(banco, id, origemSchema.parse(origem));
  return recebida ? lerResposta(banco, id, recebida.mensagemId) : null;
}

export async function atualizarCompraAssistida(
  banco: BancoSql, conversaId: string, origem: OrigemCompraAssistida,
  decidir: (atual: CompraAssistida | null) => DecisaoCompraAssistida | null,
): Promise<RespostaCompraAssistida | null> {
  const id = z.uuid().parse(conversaId);
  const mensagem = origemSchema.parse(origem);
  return banco.transaction(async tx => {
    const conversa = await lerRecebimento(tx, id, mensagem, true);
    if (!conversa) return null;

    const repetido = await lerResposta(tx, id, conversa.mensagemId);
    if (repetido) return repetido;
    if (conversa.bloqueada) return null;

    // A data da mensagem prevalece mesmo que a entrega do webhook tenha chegado mais tarde.
    const anterior = linhas(await tx.execute(sql`
      SELECT 1 FROM ${evento} JOIN ${compra} ON ${compra.id}=${evento.compraId}
        JOIN atendeia_messages processada ON processada.id=${evento.mensagemId}
        JOIN atendeia_messages recebida ON recebida.id=${conversa.mensagemId}
      WHERE ${compra.conversaId}=${id} AND ${vivos(compra)} AND ${vivos(evento)}
        AND processada.is_deleted=false AND recebida.is_deleted=false
        AND (processada.sent_at, processada.created_at)>=(recebida.sent_at, recebida.created_at)
      LIMIT 1
    `));
    if (anterior.length) return null;

    const registro = await lerRegistro(tx, id);
    const decisao = decidir(registro ? interpretarRegistro(registro) : null);
    if (!decisao) return null;
    const validada = decisaoSchema.parse(decisao);
    const { fase, ...dados } = validada.compra;
    const versao = (registro?.versao ?? 0) + 1;
    const nova = !registro || registro.fase === "encaminhada";
    if (nova && fase !== "montando") return null;
    const autor = await autorizar(tx, { sistema: true }, "operador", true);
    const dadosJson = JSON.stringify(dados);
    const comando = nova ? sql`
      INSERT INTO ${compra} (conversa_id, versao, fase, dados, modified_by)
      VALUES (${id}, ${versao}, ${fase}, ${dadosJson}::jsonb, ${autor})
      RETURNING id
    ` : sql`
      UPDATE ${compra} SET versao=${versao}, fase=${fase}, dados=${dadosJson}::jsonb,
        encaminhado_em=${fase === "encaminhada" ? sql`clock_timestamp()` : null},
        updated_at=clock_timestamp(), modified_by=${autor}
      WHERE ${travaDeColisao(compra, registro.id, new Date(registro.atualizadoEm))} AND versao=${registro.versao}
      RETURNING id
    `;
    const [gravada] = linhas<{ id: string }>(await tx.execute(comando));
    if (!gravada) throw new ErroDeNegocio("A solicitação de compra mudou. Tente novamente.");
    await tx.execute(sql`
      INSERT INTO ${evento} (compra_id, mensagem_id, resposta, modified_by)
      VALUES (${gravada.id}, ${conversa.mensagemId}, ${JSON.stringify(validada.resposta)}::jsonb, ${autor})
    `);
    await auditar(tx, autor, gravada.id, "compra_assistida_atualizada");
    return validada.resposta;
  });
}
