import { z } from "zod";
import { configuracaoColunasTekFarma, configuracaoConexaoTekFarma } from "./catalogo";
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
}).transform(linha => ({
  descricao: linha.DESCRICAO,
  saldo: linha.SALDO === null ? null : String(linha.SALDO),
  codigo: linha.CODIGO?.trim() || null,
  ean: linha.EAN?.trim() || null,
})).pipe(produtoTekFarmaSchema);

type OpcoesConsulta = {
  ambiente?: Readonly<Record<string, string | undefined>>;
  consultar?: typeof consultarFirebird;
};

function campoCodigo(coluna: string | undefined) {
  const texto = `VARCHAR(${LIMITE_CODIGO_TEKFARMA + 1}) CHARACTER SET UTF8`;
  return coluna ? `TRIM(CAST("${coluna}" AS ${texto}))` : `CAST(NULL AS ${texto})`;
}

async function lerEstoque({ ambiente = process.env, consultar = consultarFirebird }: OpcoesConsulta): Promise<ResultadoLeituraEstoqueTekFarma> {
  if (ambiente.TEKFARMA_ATIVO !== "true") return { status: "desativada" };

  const conexao = configuracaoConexaoTekFarma(ambiente);
  const colunas = configuracaoColunasTekFarma(ambiente);
  if (!conexao || !colunas) return { status: "indisponivel" };

  const consultadoEm = new Date().toISOString();
  try {
    const margemDescricao = LIMITE_DESCRICAO_TEKFARMA + 1;
    const { descricao, saldo, codigo, ean } = colunas;
    const sql = `SELECT FIRST ${LIMITE_ESTOQUE_TEKFARMA + 1}
      CAST(SUBSTRING(TRIM("${descricao}") FROM 1 FOR ${margemDescricao}) AS VARCHAR(${margemDescricao}) CHARACTER SET UTF8) AS "DESCRICAO",
      CAST("${saldo}" AS VARCHAR(${LIMITE_SALDO_TEKFARMA + 1}) CHARACTER SET UTF8) AS "SALDO",
      ${campoCodigo(codigo)} AS "CODIGO", ${campoCodigo(ean)} AS "EAN"
      FROM "PRODUTO_ONLINE"`;
    const linhas = await consultar(conexao, sql, [], "estoque");

    const produtos: ProdutoTekFarma[] = [];
    let linhasInvalidas = 0;
    // Uma linha adicional indica que a consulta atingiu o limite antes de concluir a leitura da visão.
    const truncado = linhas.length > LIMITE_ESTOQUE_TEKFARMA;
    for (const linha of linhas.slice(0, LIMITE_ESTOQUE_TEKFARMA)) {
      const produto = linhaEstoqueSchema.safeParse(linha);
      if (produto.success) produtos.push(produto.data);
      else linhasInvalidas++;
    }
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
    return await lerEstoque(opcoes);
  } finally {
    leituraEmCurso = false;
  }
}
