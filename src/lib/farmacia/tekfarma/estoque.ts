import { z } from "zod";
import { configuracaoColunasTekFarma, configuracaoConexaoTekFarma, type AmbienteTekFarma } from "./configuracao";
import { LIMITE_CODIGO_TEKFARMA, LIMITE_DESCRICAO_TEKFARMA, LIMITE_ESTOQUE_TEKFARMA, LIMITE_SALDO_TEKFARMA, produtoTekFarmaSchema, type ProdutoTekFarma } from "./estoque-formato";
import { consultarFirebird } from "./firebird";

export { LIMITE_ESTOQUE_TEKFARMA, produtoTekFarmaSchema, type ProdutoTekFarma } from "./estoque-formato";

export type ResultadoLeituraEstoqueTekFarma =
  | { status: "ok"; produtos: ProdutoTekFarma[]; consultadoEm: string; truncado: boolean; linhasInvalidas: number }
  | { status: "desativada" }
  | { status: "em_andamento" }
  | { status: "indisponivel" };

const linhaEstoqueSchema = z.strictObject({
  DESCRICAO: z.string(),
  SALDO: z.union([z.string(), z.number().finite(), z.bigint()]).nullable(),
  CODIGO: z.string().nullable(),
  EAN: z.string().nullable(),
});
const linhaLegadaSchema = linhaEstoqueSchema.extend({ LEGADO: z.string().nullable() });
const caractereDeSubstituicao = "\uFFFD";

type OpcoesConsulta = {
  ambiente?: AmbienteTekFarma;
  consultar?: typeof consultarFirebird;
};

function campoCodigo(coluna: string | undefined) {
  const texto = `VARCHAR(${LIMITE_CODIGO_TEKFARMA + 1}) CHARACTER SET UTF8`;
  return coluna ? `TRIM(CAST("${coluna}" AS ${texto}))` : `CAST(NULL AS ${texto})`;
}

function extrairLinhas(linhas: readonly unknown[], comLegado = false) {
  const produtos: ProdutoTekFarma[] = [];
  const schema = comLegado ? linhaLegadaSchema : linhaEstoqueSchema;
  let linhasInvalidas = 0;
  let precisaLegado = false;
  for (const linha of linhas.slice(0, LIMITE_ESTOQUE_TEKFARMA)) {
    const registro = schema.safeParse(linha);
    if (!registro.success) { linhasInvalidas++; continue; }

    const dados = registro.data;
    const corrompida = dados.DESCRICAO.includes(caractereDeSubstituicao);
    if (corrompida && !comLegado) precisaLegado = true;
    const descricao = corrompida && "LEGADO" in dados ? dados.LEGADO : dados.DESCRICAO;
    if (typeof descricao !== "string" || descricao.includes(caractereDeSubstituicao)) { linhasInvalidas++; continue; }

    const produto = produtoTekFarmaSchema.safeParse({
      descricao,
      saldo: dados.SALDO === null ? null : String(dados.SALDO),
      codigo: dados.CODIGO?.trim() || null,
      ean: dados.EAN?.trim() || null,
    });
    if (produto.success) produtos.push(produto.data);
    else linhasInvalidas++;
  }
  return { produtos, linhasInvalidas, precisaLegado };
}

export async function lerEstoqueAoVivoTekFarma({ ambiente = process.env, consultar = consultarFirebird }: OpcoesConsulta): Promise<ResultadoLeituraEstoqueTekFarma> {
  if (ambiente.TEKFARMA_ATIVO !== "true") return { status: "desativada" };

  const conexao = configuracaoConexaoTekFarma(ambiente);
  const colunas = configuracaoColunasTekFarma(ambiente);
  if (!conexao || !colunas) return { status: "indisponivel" };

  const consultadoEm = new Date().toISOString();
  try {
    const margemDescricao = LIMITE_DESCRICAO_TEKFARMA + 1;
    const { descricao, saldo, codigo, ean } = colunas;
    const campoDescricao = `SUBSTRING(TRIM("${descricao}") FROM 1 FOR ${margemDescricao})`;
    const inicioSql = `SELECT FIRST ${LIMITE_ESTOQUE_TEKFARMA + 1} ${campoDescricao} AS "DESCRICAO",`;
    const restantesSql = `CAST("${saldo}" AS VARCHAR(${LIMITE_SALDO_TEKFARMA + 1}) CHARACTER SET UTF8) AS "SALDO",
      ${campoCodigo(codigo)} AS "CODIGO", ${campoCodigo(ean)} AS "EAN"
      FROM "PRODUTO_ONLINE"`;
    const sql = `${inicioSql} ${restantesSql}`;
    let linhas = await consultar(conexao, sql, [], "estoque");
    let resultado = extrairLinhas(linhas);

    if (resultado.precisaLegado && linhas.length <= LIMITE_ESTOQUE_TEKFARMA) {
      // Bases com UTF-8 válido não passam pela conversão legada. Quando necessário,
      // a segunda consulta traz a descrição original e a alternativa no mesmo snapshot.
      const sqlLegado = `${inicioSql} CAST(${campoDescricao} AS VARCHAR(${margemDescricao}) CHARACTER SET WIN1252) AS "LEGADO", ${restantesSql}`;
      try {
        const recuperadas = await consultar(conexao, sqlLegado, [], "estoque");
        resultado = extrairLinhas(recuperadas, true);
        linhas = recuperadas;
      } catch {
        // As linhas inválidas da primeira leitura impedem que uma cópia parcial seja gravada.
      }
    }

    // Uma linha adicional indica que a consulta atingiu o limite antes de concluir a leitura da visão.
    const truncado = linhas.length > LIMITE_ESTOQUE_TEKFARMA;
    const { produtos, linhasInvalidas } = resultado;
    return { status: "ok", produtos, consultadoEm, truncado, linhasInvalidas };
  } catch {
    return { status: "indisponivel" };
  }
}

let leituraEmCurso = false;

export async function consultarEstoqueCompletoTekFarma(opcoes: OpcoesConsulta = {}): Promise<ResultadoLeituraEstoqueTekFarma> {
  // Cada atualização mantém sua própria versão e evita sobrepor leituras completas nesta instância.
  if (leituraEmCurso) return { status: "em_andamento" };
  leituraEmCurso = true;
  try {
    return await lerEstoqueAoVivoTekFarma(opcoes);
  } finally {
    leituraEmCurso = false;
  }
}
