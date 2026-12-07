import { z } from "zod";
import type { consultarFirebird } from "./firebird";

type Ambiente = Readonly<Record<string, string | undefined>>;
type Consulta = typeof consultarFirebird;
type ResultadoConsulta = "desativada" | "saldo_positivo" | "sem_confirmacao";

const identificador = z.string().trim().regex(/^[A-Za-z_][A-Za-z0-9_$]{0,30}$/);
const coluna = identificador.transform(nome => nome.toUpperCase());
const credencialLimitada = identificador.refine(nome =>
  !/(?:^|[_$])(?:sysdba|admin(?:istrator|istrador|istradora)?|dba|root)(?:$|[_$])/i.test(nome));
const conexaoSchema = z.strictObject({
  host: z.string().trim().min(1).max(255).regex(/^[A-Za-z0-9_.:-]+$/),
  port: z.string().regex(/^\d{1,5}$/).transform(Number).pipe(z.number().int().min(1).max(65535)),
  database: z.string().trim().min(1).max(1024).refine(texto => !/\p{Cc}/u.test(texto)),
  user: credencialLimitada,
  password: z.string().min(1).max(1024).refine(texto => texto.trim().length > 0 && !/\p{Cc}/u.test(texto)),
  role: credencialLimitada.optional(),
});
const colunasSchema = z.strictObject({
  descricao: coluna,
  saldo: coluna,
  codigo: coluna.optional(),
  ean: coluna.optional(),
}).refine(colunas => {
  const nomes = Object.values(colunas).filter(nome => nome !== undefined);
  return new Set(nomes).size === nomes.length;
});
const termoSchema = z.string().trim().min(1).max(120).refine(texto => !/\p{Cc}/u.test(texto));
const linhaPositivaSchema = z.strictObject({
  SALDO: z.union([
    z.number().finite().positive(),
    z.bigint().positive(),
    z.string().trim().max(64).regex(/^\d+(?:\.\d+)?$/).refine(texto => /[1-9]/.test(texto)),
  ]),
});

const lerFirebird: Consulta = async (...argumentos) => {
  const { consultarFirebird } = await import("./firebird");
  return consultarFirebird(...argumentos);
};

interface OpcoesConsulta {
  ambiente?: Ambiente;
  consultar?: Consulta;
}

export function configuracaoConexaoTekFarma(ambiente: Ambiente = process.env) {
  const configuracao = conexaoSchema.safeParse({
    host: ambiente.TEKFARMA_HOST,
    port: ambiente.TEKFARMA_PORTA?.trim() || "3050",
    database: ambiente.TEKFARMA_BANCO,
    user: ambiente.TEKFARMA_USUARIO,
    password: ambiente.TEKFARMA_SENHA,
    role: ambiente.TEKFARMA_PAPEL?.trim() || undefined,
  });
  return configuracao.success ? configuracao.data : null;
}

export async function consultarEstoqueTekFarma(termo: string, {
  ambiente = process.env,
  consultar = lerFirebird,
}: OpcoesConsulta = {}): Promise<ResultadoConsulta> {
  if (ambiente.TEKFARMA_ATIVO !== "true") return "desativada";

  const conexao = configuracaoConexaoTekFarma(ambiente);
  const colunas = colunasSchema.safeParse({
    descricao: ambiente.TEKFARMA_COLUNA_DESCRICAO,
    saldo: ambiente.TEKFARMA_COLUNA_SALDO,
    codigo: ambiente.TEKFARMA_COLUNA_CODIGO?.trim() || undefined,
    ean: ambiente.TEKFARMA_COLUNA_EAN?.trim() || undefined,
  });
  const entrada = termoSchema.safeParse(termo);
  if (!conexao || !colunas.success || !entrada.success) return "sem_confirmacao";

  const { descricao, saldo, codigo, ean } = colunas.data;
  const busca = entrada.data;
  const filtros = [`UPPER(TRIM("${descricao}")) = UPPER(CAST(? AS VARCHAR(120)))`];
  if (codigo && /^[\p{L}\p{N}_.-]{1,60}$/u.test(busca)) {
    filtros.push(`TRIM(CAST("${codigo}" AS VARCHAR(120))) = ?`);
  }
  if (ean && /^(?:\d{8}|\d{12,14})$/.test(busca)) {
    filtros.push(`TRIM(CAST("${ean}" AS VARCHAR(120))) = ?`);
  }

  try {
    const sql = `SELECT FIRST 2 "${saldo}" AS "SALDO" FROM "PRODUTO_ONLINE" WHERE ${filtros.join(" OR ")}`;
    const linhas = await consultar(conexao, sql, filtros.map(() => busca));
    return linhas.length === 1 && linhaPositivaSchema.safeParse(linhas[0]).success
      ? "saldo_positivo"
      : "sem_confirmacao";
  } catch {
    return "sem_confirmacao";
  }
}
