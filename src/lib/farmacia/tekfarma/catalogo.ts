import { z } from "zod";
import type { consultarFirebird } from "./firebird";
import { apresentacaoDoNomeTekFarma, comecaPeloNomeTekFarma, descricaoTekFarma, nomeComErroUnicoTekFarma,
  nomeInicialTekFarma, normalizarNomeTekFarma, separadorDeMarcaTekFarma } from "./identificacao";

type Ambiente = Readonly<Record<string, string | undefined>>;
type Consulta = typeof consultarFirebird;
type OfertaTekFarma = { produtos: string[]; temMais?: true; nomeEncontrado?: string };
type ResultadoConsulta = "desativada" | "sem_confirmacao" | "indisponivel" | OfertaTekFarma;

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
const descricaoNaLinha = z.object({ DESCRICAO: z.string().trim().min(1).max(180)
  .refine(texto => /\p{L}/u.test(texto) && !/[\p{C}\p{Zl}\p{Zp}]/u.test(texto)) });
const linhaEstoqueSchema = descricaoNaLinha.extend({
  SALDO: z.union([
    z.number().finite(),
    z.bigint(),
    z.string().trim().max(64).regex(/^-?\d+(?:\.\d+)?$/),
  ]),
}).strict();
const nomeSimples = /^[\p{L}][\p{L}\p{M} '’-]{1,119}$/u;
const formaEspecificada = /\b(?:gotas?|comprimidos?|c[aá]psulas?|xaropes?|sol(?:\s+|[.-]\s*)nasal|solu[cç][aã]o|suspens[aã]o|injet[aá]vel|creme|pomada|gel|envelope|caixa|frasco|ampolas?|sach[eê]s?|spray|cartelas?|pastilhas?)\b/iu;
const marcadorInicial = /^[-–—]+\s*/u;
const formatoEAN = /^(?:\d{8}|\d{12,14})$/;
const codigoNaDescricao = /\b(?:(?:EAN|SKU|PLU)(?:\s*[:=]\s*|\s+)|C[ÓO]DIGO(?:\s+DE\s+BARRAS)?\s*[:=]\s*)[\p{L}\p{N}][\p{L}\p{N}_.-]*/giu;
const precoNaDescricao = /R\$\s*\d+(?:[.,]\d+)*/giu;
const limiteCandidatas = 51;
const limiteGrafias = 501;
const limiteProdutos = 8;

function saldoPositivo(saldo: z.infer<typeof linhaEstoqueSchema>["SALDO"]) {
  return typeof saldo === "string" ? !saldo.startsWith("-") && /[1-9]/.test(saldo) : saldo > 0;
}

function descricaoPublica(descricao: string, codigoConsultado?: string) {
  let texto = descricao.replace(marcadorInicial, "").replace(codigoNaDescricao, "").replace(precoNaDescricao, "");
  if (codigoConsultado) {
    const codigo = codigoConsultado.toUpperCase();
    const sufixos = [` (${codigo})`, ` [${codigo}]`, ` - ${codigo}`, ` | ${codigo}`];
    if (formatoEAN.test(codigo)) sufixos.push(` ${codigo}`);
    const sufixo = sufixos.find(forma => texto.trimEnd().toUpperCase().endsWith(forma));
    if (sufixo) texto = texto.trimEnd().slice(0, -sufixo.length);
  }
  return texto === descricao ? texto : texto.replace(/\(\s*\)|\[\s*\]/g, "")
    .replace(/(?:\s+[-–|])+\s*$|^\s*(?:[-–|]\s+)+/gu, "").replace(/ {2,}/g, " ").trim();
}

const lerFirebird: Consulta = async (...argumentos) => {
  const { consultarFirebird } = await import("./firebird");
  return consultarFirebird(...argumentos);
};

function ofertasDasApresentacoes(linhas: readonly unknown[], nome: string, produtoExato?: string) {
  const produtos = new Map<string, string>();
  if (produtoExato) produtos.set(normalizarNomeTekFarma(produtoExato), produtoExato);
  let ausenciaConfirmada = !produtoExato;
  for (const linha of linhas) {
    const candidata = linhaEstoqueSchema.safeParse(linha);
    if (!candidata.success || !apresentacaoDoNomeTekFarma(candidata.data.DESCRICAO, nome)) {
      ausenciaConfirmada = false;
      continue;
    }
    if (!saldoPositivo(candidata.data.SALDO)) continue;
    const produto = descricaoPublica(descricaoTekFarma(candidata.data.DESCRICAO, nome));
    const chave = normalizarNomeTekFarma(produto);
    if (produto && !produtos.has(chave)) produtos.set(chave, produto);
  }
  if (!produtos.size) return ausenciaConfirmada ? "indisponivel" as const : "sem_confirmacao" as const;
  const lista = Array.from(produtos.values()).slice(0, limiteProdutos);
  return produtos.size > limiteProdutos ? { produtos: lista, temMais: true as const } : { produtos: lista };
}

async function buscarGrafia(conexao: NonNullable<ReturnType<typeof configuracaoConexaoTekFarma>>,
  consultar: Consulta, campos: string, expressaoDoNome: string, nome: string): Promise<ResultadoConsulta> {
  if (!/^[A-Z]{7,38}$/.test(nome)) return "indisponivel";
  const terco = Math.floor(nome.length / 3);
  // Uma edição conserva pelo menos um destes três trechos. O servidor confere o nome inteiro em seguida.
  const trechos = [nome.slice(0, terco), nome.slice(terco, 2 * terco), nome.slice(2 * terco)];
  const inicio = `(SUBSTRING(${expressaoDoNome} FROM 1 FOR ${nome.length + 1}) COLLATE UNICODE_CI_AI)`;
  const filtros = trechos.map(() => `${inicio} CONTAINING CAST(? AS VARCHAR(38) CHARACTER SET UTF8)`);
  const sqlGrafia = `SELECT FIRST ${limiteGrafias} ${campos} WHERE ${filtros.join(" OR ")}`;
  const candidatas = await consultar(conexao, sqlGrafia, trechos);
  if (candidatas.length >= limiteGrafias) return "sem_confirmacao";

  const porNome = new Map<string, unknown[]>();
  for (const linha of candidatas) {
    const candidata = descricaoNaLinha.safeParse(linha);
    if (!candidata.success) return "sem_confirmacao";
    const candidato = nomeInicialTekFarma(candidata.data.DESCRICAO);
    if (!nomeComErroUnicoTekFarma(nome, candidato)) continue;
    const grupo = porNome.get(candidato) ?? [];
    grupo.push(linha);
    porNome.set(candidato, grupo);
  }
  if (porNome.size !== 1) return porNome.size ? "sem_confirmacao" : "indisponivel";

  const [correspondencia, linhas] = [...porNome.entries()][0];
  const oferta = ofertasDasApresentacoes(linhas, correspondencia);
  if (typeof oferta === "string") return "sem_confirmacao";
  const nomeEncontrado = /^\p{L}+/u.exec(oferta.produtos[0])?.[0] ?? correspondencia;
  return { ...oferta, nomeEncontrado };
}

interface OpcoesConsulta {
  ambiente?: Ambiente;
  consultar?: Consulta;
  somenteExata?: boolean;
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

export function configuracaoColunasTekFarma(ambiente: Ambiente = process.env) {
  const colunas = colunasSchema.safeParse({
    descricao: ambiente.TEKFARMA_COLUNA_DESCRICAO,
    saldo: ambiente.TEKFARMA_COLUNA_SALDO,
    codigo: ambiente.TEKFARMA_COLUNA_CODIGO?.trim() || undefined,
    ean: ambiente.TEKFARMA_COLUNA_EAN?.trim() || undefined,
  });
  return colunas.success ? colunas.data : null;
}

export async function consultarEstoqueTekFarma(termo: string, {
  ambiente = process.env,
  consultar = lerFirebird,
  somenteExata = false,
}: OpcoesConsulta = {}): Promise<ResultadoConsulta> {
  if (ambiente.TEKFARMA_ATIVO !== "true") return "desativada";

  const conexao = configuracaoConexaoTekFarma(ambiente);
  const colunas = configuracaoColunasTekFarma(ambiente);
  const entrada = termoSchema.safeParse(termo);
  if (!conexao || !colunas || !entrada.success) return "sem_confirmacao";

  const { descricao, saldo, codigo, ean } = colunas;
  const busca = entrada.data;
  const filtros = somenteExata ? [] : [`UPPER(TRIM("${descricao}")) = UPPER(CAST(? AS VARCHAR(120)))`];
  if (codigo && /^[\p{L}\p{N}_.-]{1,60}$/u.test(busca)) {
    filtros.push(`TRIM(CAST("${codigo}" AS VARCHAR(120))) = ?`);
  }
  if (ean && formatoEAN.test(busca)) {
    filtros.push(`TRIM(CAST("${ean}" AS VARCHAR(120))) = ?`);
  }
  if (!filtros.length) return "sem_confirmacao";

  let produtoExato: string | undefined;
  try {
    const campos = `TRIM("${descricao}") AS "DESCRICAO", "${saldo}" AS "SALDO" FROM "PRODUTO_ONLINE"`;
    const sql = `SELECT FIRST 2 ${campos} WHERE ${filtros.join(" OR ")}`;
    const linhas = await consultar(conexao, sql, filtros.map(() => busca));
    if (linhas.length > 1) return "sem_confirmacao";
    const exata = linhaEstoqueSchema.safeParse(linhas[0]);
    const codigoConsultado = somenteExata || /^\d+$/.test(busca) ? busca : undefined;
    const exataTemSaldo = exata.success && saldoPositivo(exata.data.SALDO);
    produtoExato = exata.success && exataTemSaldo ? descricaoPublica(exata.data.DESCRICAO, codigoConsultado) : undefined;

    const nome = normalizarNomeTekFarma(busca);
    const linhaExata = descricaoNaLinha.safeParse(linhas[0]);
    const mesmoNome = linhaExata.success && normalizarNomeTekFarma(linhaExata.data.DESCRICAO) === nome;
    if (somenteExata || !nomeSimples.test(busca) || formaEspecificada.test(busca) || (linhas.length && !mesmoNome)) {
      if (produtoExato) return { produtos: [produtoExato] };
      return exata.success && !exataTemSaldo && (mesmoNome || somenteExata) ? "indisponivel" : "sem_confirmacao";
    }

    const semMarcador = `TRIM(TRIM(LEADING '-' FROM TRIM("${descricao}")))`;
    const nomeNoCatalogo = `CAST(REPLACE(REPLACE(${semMarcador}, '  ', ' '), '  ', ' ') AS VARCHAR(255) CHARACTER SET UTF8)`;
    const separador = `POSITION('${separadorDeMarcaTekFarma}' IN ${nomeNoCatalogo})`;
    const complemento = `SUBSTRING(${nomeNoCatalogo} FROM ${separador} + ${separadorDeMarcaTekFarma.length})`;
    const iniciaPeloNome = `STARTING WITH CAST(? AS VARCHAR(120) CHARACTER SET UTF8)`;
    const sqlNominal = `SELECT FIRST ${limiteCandidatas} ${campos} WHERE (${nomeNoCatalogo} COLLATE UNICODE_CI_AI) ${iniciaPeloNome}`
      + ` OR (${separador} > 0 AND (${complemento} COLLATE UNICODE_CI_AI) ${iniciaPeloNome})`;
    const candidatas = await consultar(conexao, sqlNominal, [nome, nome]);
    if (candidatas.length >= limiteCandidatas) return produtoExato ? { produtos: [produtoExato] } : "sem_confirmacao";
    const mesmoNomeOuDescricaoIlegivel = candidatas.some(linha => {
      const candidata = descricaoNaLinha.safeParse(linha);
      return !candidata.success || comecaPeloNomeTekFarma(candidata.data.DESCRICAO, nome);
    });
    if (!linhas.length && !mesmoNomeOuDescricaoIlegivel) return await buscarGrafia(conexao, consultar, campos, nomeNoCatalogo, nome);
    return ofertasDasApresentacoes([...linhas, ...candidatas], nome, produtoExato);
  } catch {
    return produtoExato ? { produtos: [produtoExato] } : "sem_confirmacao";
  }
}
