import { z } from "zod";
import type { consultarFirebird } from "./firebird";

type Ambiente = Readonly<Record<string, string | undefined>>;
type Consulta = typeof consultarFirebird;
type ResultadoConsulta = "desativada" | "sem_confirmacao" | "indisponivel" | { produtos: string[]; temMais?: true };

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
const publicoNoNome = /\b(?:ADULTO|INFANTIL)\b/u;
const publicoNaDescricao = /^(?:ADULTO|INFANTIL) /u;
const varianteDaDipirona = /^(?:S[OÓ]D(?:ICA)?|MONOH?IDRATADA) /u;
const concentracaoNaDescricao = /^(?:(?:GOTAS?|SPRAY|SOL(?: |[.-]\s*)NASAL|SOLU[CÇ][AÃ]O NASAL) )?\d+(?:[.,]\d+)?\s*(?:MG|MCG|G|UI|ML|%)(?:\s*\/\s*(?:\d+(?:[.,]\d+)?\s*)?(?:ML|G))?(?=\s|$)/u;
const associacaoNaDescricao = /[+&]|\sE\s|\bCOM\s+\p{L}|(?:^|\s|\bC)\/\s*\p{L}|\b\d+(?:[.,]\d+)?\s*(?:MG|MCG|G|UI)\b/u;
const marcadorInicial = /^-+\s*/u;
const anotacaoDaDescricao = /\s*\/\s*OUT\s+([^/]+?)\s*\/\s*\(\s*ND\s*\)$/iu;
const formatoEAN = /^(?:\d{8}|\d{12,14})$/;
const codigoNaDescricao = /\b(?:(?:EAN|SKU|PLU)(?:\s*[:=]\s*|\s+)|C[ÓO]DIGO(?:\s+DE\s+BARRAS)?\s*[:=]\s*)[\p{L}\p{N}][\p{L}\p{N}_.-]*/giu;
const precoNaDescricao = /R\$\s*\d+(?:[.,]\d+)*/giu;
const limiteCandidatas = 51;
const limiteProdutos = 8;

function normalizarDescricao(descricao: string) {
  return descricao.normalize("NFC").toUpperCase().replace(/\s+/gu, " ");
}

function descricaoNominal(descricao: string, nome: string) {
  const semMarcador = descricao.replace(marcadorInicial, "");
  const anotacao = anotacaoDaDescricao.exec(semMarcador);
  // Só a anotação que repete o nome pedido pode sair antes da checagem de associações.
  return anotacao && normalizarDescricao(anotacao[1].trim()) === nome
    ? semMarcador.slice(0, anotacao.index).trimEnd() : semMarcador;
}

function saldoPositivo(saldo: z.infer<typeof linhaEstoqueSchema>["SALDO"]) {
  return typeof saldo === "string" ? !saldo.startsWith("-") && /[1-9]/.test(saldo) : saldo > 0;
}

function correspondeApresentacao(descricao: string, nome: string, prefixo: string, publicoExplicito: boolean) {
  const descricaoCompleta = normalizarDescricao(descricao);
  if (!descricaoCompleta.startsWith(prefixo)) return false;
  const detalhe = descricaoCompleta.slice(prefixo.length);
  const semVariante = nome === "DIPIRONA" ? detalhe.replace(varianteDaDipirona, "") : detalhe;
  const complemento = publicoExplicito ? semVariante : semVariante.replace(publicoNaDescricao, "");
  const concentracao = concentracaoNaDescricao.exec(complemento);
  return concentracao !== null && !associacaoNaDescricao.test(complemento.slice(concentracao[0].length));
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

    const nome = normalizarDescricao(busca);
    const linhaExata = descricaoNaLinha.safeParse(linhas[0]);
    const mesmoNome = linhaExata.success && normalizarDescricao(linhaExata.data.DESCRICAO) === nome;
    if (somenteExata || !nomeSimples.test(busca) || formaEspecificada.test(busca) || (linhas.length && !mesmoNome)) {
      if (produtoExato) return { produtos: [produtoExato] };
      return exata.success && !exataTemSaldo && (mesmoNome || somenteExata) ? "indisponivel" : "sem_confirmacao";
    }

    const nomeNoCatalogo = `UPPER(TRIM(TRIM(LEADING '-' FROM TRIM("${descricao}"))))`;
    const sqlNominal = `SELECT FIRST ${limiteCandidatas} ${campos} WHERE ${nomeNoCatalogo} STARTING WITH UPPER(CAST(? AS VARCHAR(121)))`;
    const prefixo = `${nome} `;
    const publicoExplicito = publicoNoNome.test(nome);
    const candidatas = await consultar(conexao, sqlNominal, [`${busca} `]);
    if (candidatas.length >= limiteCandidatas) return produtoExato ? { produtos: [produtoExato] } : "sem_confirmacao";

    const produtos = new Map<string, string>();
    if (produtoExato) produtos.set(normalizarDescricao(produtoExato), produtoExato);
    let ausenciaConfirmada = linhas.length === 0 || (exata.success && !exataTemSaldo);
    for (const linha of candidatas) {
      const candidata = linhaEstoqueSchema.safeParse(linha);
      const apresentacao = candidata.success ? descricaoNominal(candidata.data.DESCRICAO, nome) : "";
      if (!candidata.success || !correspondeApresentacao(apresentacao, nome, prefixo, publicoExplicito)) {
        ausenciaConfirmada = false;
        continue;
      }
      if (!saldoPositivo(candidata.data.SALDO)) continue;
      ausenciaConfirmada = false;
      const produto = descricaoPublica(apresentacao);
      const chave = normalizarDescricao(produto);
      if (produto && !produtos.has(chave)) produtos.set(chave, produto);
    }
    if (!produtos.size) return ausenciaConfirmada ? "indisponivel" : "sem_confirmacao";
    const lista = Array.from(produtos.values()).slice(0, limiteProdutos);
    return produtos.size > limiteProdutos ? { produtos: lista, temMais: true } : { produtos: lista };
  } catch {
    return produtoExato ? { produtos: [produtoExato] } : "sem_confirmacao";
  }
}
