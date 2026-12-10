import { z } from "zod";
import { correspondeApresentacao } from "../escolha-apresentacao";
import { nomeEAtributos } from "../referencia-produto";
import type { consultarFirebird } from "./firebird";
import { configuracaoColunasTekFarma, configuracaoConexaoTekFarma, type AmbienteTekFarma } from "./configuracao";
import { ErroDeTextoFirebird } from "./erro-texto";
import type { ResultadoLeituraEstoqueTekFarma } from "./estoque";
import { LIMITE_DESCRICAO_TEKFARMA } from "./estoque-formato";
import { apresentacaoDoNomeTekFarma, comecaPeloNomeTekFarma, descricaoTekFarma, nomeComErroUnicoTekFarma,
  nomeInicialTekFarma, normalizarNomeTekFarma, separadorDeMarcaTekFarma } from "./identificacao";
import { descricoesDaOfertaTekFarma } from "./resposta";

export { configuracaoColunasTekFarma, configuracaoConexaoTekFarma } from "./configuracao";
type Consulta = typeof consultarFirebird;
type ProdutoOfertado = { descricao: string; idExterno?: string };
type OfertaTekFarma = { produtos: string[]; temMais?: true; nomeEncontrado?: string;
  referencias?: { descricao: string; idExterno: string }[] };
type ResultadoConsulta = "desativada" | "sem_confirmacao" | "indisponivel" | "sem_estoque" | "nao_localizado" | OfertaTekFarma;

const termoSchema = z.string().trim().min(1).max(120).refine(texto => !/\p{Cc}/u.test(texto));
const descricaoNaLinha = z.object({ DESCRICAO: z.string().trim().min(1).max(180)
  .refine(texto => /\p{L}/u.test(texto) && !/[\p{C}\p{Zl}\p{Zp}\uFFFD]/u.test(texto)) });
const linhaEstoqueSchema = descricaoNaLinha.extend({
  SALDO: z.union([
    z.number().finite(),
    z.bigint(),
    z.string().trim().max(64).regex(/^[+-]?\d+(?:\.\d+)?$/),
  ]),
  CODIGO: z.string().nullable().optional(),
  EAN: z.string().nullable().optional(),
}).strict();
const nomeSimples = /^[\p{L}][\p{L}\p{M} '’-]{1,119}$/u;
const formaEspecificada = /\b(?:gotas?|comprimidos?|c[aá]psulas?|xaropes?|sol(?:\s+|[.-]\s*)nasal|solu[cç][aã]o|suspens[aã]o|injet[aá]vel|creme|pomada|gel|envelope|caixa|frasco|ampolas?|sach[eê]s?|spray|cartelas?|pastilhas?)\b/iu;
const marcadorInicial = /^[-–—]+\s*/u;
const formatoEAN = /^(?:\d{8}|\d{12,14})$/;
const codigoValido = /^[\p{L}\p{N}_.-]{1,60}$/u;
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
    const sufixos = [` (${codigo})`, ` [${codigo}]`, ` - ${codigo}`, ` | ${codigo}`, ` ${codigo}`];
    const sufixo = sufixos.find(forma => texto.trimEnd().toUpperCase().endsWith(forma));
    if (sufixo) texto = texto.trimEnd().slice(0, -sufixo.length);
  }
  return texto === descricao ? texto : texto.replace(/\(\s*\)|\[\s*\]/g, "")
    .replace(/(?:\s+[-–|])+\s*$|^\s*(?:[-–|]\s+)+/gu, "").replace(/ {2,}/g, " ").trim();
}

function criarOferta(linha: z.infer<typeof linhaEstoqueSchema>, detalhada: boolean, nome?: string, codigoConsultado?: string): ProdutoOfertado {
  const codigo = detalhada ? linha.CODIGO?.trim() : undefined;
  const ean = detalhada ? linha.EAN?.trim() : undefined;
  const idExterno = codigo && codigoValido.test(codigo) ? `codigo:${codigo}` : ean && formatoEAN.test(ean) ? `ean:${ean}` : undefined;
  const base = nome ? descricaoTekFarma(linha.DESCRICAO, nome) : linha.DESCRICAO;
  const descricao = [codigoConsultado, codigo, ean].reduce<string>((texto, identificador) => descricaoPublica(texto, identificador), base);
  return { descricao, idExterno };
}

function formatarOferta(ofertas: ProdutoOfertado[], temMais = false): OfertaTekFarma {
  const referencias = ofertas.flatMap(({ descricao, idExterno }) => idExterno ? [{ descricao, idExterno }] : []);
  return { produtos: ofertas.map(({ descricao }) => descricao), ...(temMais && { temMais: true as const }),
    ...(referencias.length && { referencias }) };
}

const lerFirebird: Consulta = async (...argumentos) => {
  const { consultarFirebird } = await import("./firebird");
  return consultarFirebird(...argumentos);
};

function ofertasDasApresentacoes(linhas: readonly unknown[], nome: string, produtoExato?: ProdutoOfertado,
  detalhada = false, buscaEspecifica?: string) {
  const produtos = new Map<string, ProdutoOfertado>();
  if (produtoExato) produtos.set(normalizarNomeTekFarma(produtoExato.descricao), produtoExato);
  let ausenciaConfirmada = !produtoExato;
  let correspondeu = false;
  for (const linha of linhas) {
    const candidata = linhaEstoqueSchema.safeParse(linha);
    if (!candidata.success) {
      ausenciaConfirmada = false;
      continue;
    }
    if (!apresentacaoDoNomeTekFarma(candidata.data.DESCRICAO, nome)) {
      ausenciaConfirmada = false;
      continue;
    }
    const produto = criarOferta(candidata.data, detalhada, nome);
    if (buscaEspecifica && !descricoesCompativeis(produto.descricao, buscaEspecifica)) continue;
    correspondeu = true;
    if (!saldoPositivo(candidata.data.SALDO)) continue;
    const chave = normalizarNomeTekFarma(produto.descricao);
    const anterior = produtos.get(chave);
    if (chave && !anterior) produtos.set(chave, produto);
    // A descrição pública ainda é válida, mas a referência pode não identificar uma apresentação única.
    if (anterior && anterior.idExterno !== produto.idExterno) produtos.set(chave, { descricao: anterior.descricao });
  }
  if (!produtos.size) {
    if (!ausenciaConfirmada) return "sem_confirmacao" as const;
    if (!detalhada) return "indisponivel" as const;
    return correspondeu ? "sem_estoque" as const : "nao_localizado" as const;
  }
  const lista = Array.from(produtos.values()).slice(0, limiteProdutos);
  return formatarOferta(lista, produtos.size > limiteProdutos);
}

function descricoesCompativeis(descricao: string, busca: string) {
  const partes = descricao.split(separadorDeMarcaTekFarma);
  return partes.some(parte => [parte, ...descricoesDaOfertaTekFarma([parte])].some(candidata => correspondeApresentacao(candidata, busca)));
}

async function buscarGrafia(conexao: NonNullable<ReturnType<typeof configuracaoConexaoTekFarma>>,
  consultar: Consulta, campos: string, expressaoDoNome: string, nome: string, detalhada = false): Promise<ResultadoConsulta> {
  const compacto = detalhada ? nome.replace(/ /gu, "") : nome;
  if (!/^[A-Z]{7,38}$/.test(compacto)) return detalhada ? "nao_localizado" : "indisponivel";
  const terco = Math.floor(compacto.length / 3);
  // Uma edição conserva pelo menos um destes três trechos. O servidor confere o nome inteiro em seguida.
  const trechos = [compacto.slice(0, terco), compacto.slice(terco, 2 * terco), compacto.slice(2 * terco)];
  const inicio = `(SUBSTRING(${expressaoDoNome} FROM 1 FOR ${compacto.length + 1}) COLLATE UNICODE_CI_AI)`;
  const filtros = trechos.map(() => `${inicio} CONTAINING CAST(? AS VARCHAR(38) CHARACTER SET UTF8)`);
  const sqlGrafia = `SELECT FIRST ${limiteGrafias} ${campos} WHERE ${filtros.join(" OR ")}`;
  const candidatas = await consultar(conexao, sqlGrafia, trechos);
  if (candidatas.length >= limiteGrafias) return "sem_confirmacao";
  return avaliarGrafias(candidatas, nome, detalhada);
}

function avaliarGrafias(candidatas: readonly unknown[], nome: string, detalhada = false): ResultadoConsulta {
  const porNome = new Map<string, unknown[]>();
  for (const linha of candidatas) {
    const candidata = descricaoNaLinha.safeParse(linha);
    if (!candidata.success) return "sem_confirmacao";
    const candidato = nomeInicialTekFarma(candidata.data.DESCRICAO);
    if (!grafiaCompativelTekFarma(nome, candidato, detalhada)) continue;
    const grupo = porNome.get(candidato) ?? [];
    grupo.push(linha);
    porNome.set(candidato, grupo);
  }
  if (porNome.size !== 1) return porNome.size ? "sem_confirmacao" : detalhada ? "nao_localizado" : "indisponivel";

  const [correspondencia, linhas] = [...porNome.entries()][0];
  const oferta = ofertasDasApresentacoes(linhas, correspondencia, undefined, detalhada);
  if (typeof oferta === "string") return detalhada ? oferta : "sem_confirmacao";
  const nomeEncontrado = /^\p{L}+/u.exec(oferta.produtos[0])?.[0] ?? correspondencia;
  return { ...oferta, nomeEncontrado };
}

function grafiaCompativelTekFarma(nome: string, candidato: string, detalhada: boolean) {
  const compacto = nome.replace(/ /gu, "");
  return nomeComErroUnicoTekFarma(nome, candidato) || (detalhada && nome.includes(" ") &&
    (compacto === candidato || nomeComErroUnicoTekFarma(compacto, candidato)));
}

let recuperacaoEmCurso: Promise<ResultadoLeituraEstoqueTekFarma> | undefined;

async function buscarSemColacao(nome: string, ambiente: AmbienteTekFarma, consultar: Consulta,
  produtoExato?: ProdutoOfertado, detalhada = false, buscaEspecifica?: string, semAproximacao = false): Promise<ResultadoConsulta> {
  const { lerEstoqueAoVivoTekFarma } = await import("./estoque");
  // Compartilha somente uma leitura em andamento. Cada nova leitura começa no Firebird.
  const atual = ambiente === process.env && consultar === lerFirebird
    ? recuperacaoEmCurso ??= lerEstoqueAoVivoTekFarma({ ambiente, consultar }).finally(() => { recuperacaoEmCurso = undefined; })
    : lerEstoqueAoVivoTekFarma({ ambiente, consultar });
  const leitura = await atual;
  if (leitura.status !== "ok") return produtoExato ? formatarOferta([produtoExato]) : "sem_confirmacao";

  const completa = !leitura.truncado && leitura.linhasInvalidas === 0;
  const mesmas = leitura.produtos.filter(produto => comecaPeloNomeTekFarma(produto.descricao, nome));
  const linha = ({ descricao, saldo, codigo, ean }: (typeof mesmas)[number]) => ({ DESCRICAO: descricao, SALDO: saldo, CODIGO: codigo, EAN: ean });
  if (mesmas.length || produtoExato) {
    const resultado = ofertasDasApresentacoes(mesmas.map(linha), nome, produtoExato, detalhada, buscaEspecifica);
    return typeof resultado === "string" && !completa ? "sem_confirmacao" : resultado;
  }
  if (!completa) return "sem_confirmacao";
  if (buscaEspecifica || semAproximacao) return detalhada ? "nao_localizado" : "indisponivel";
  const parecidas = leitura.produtos.filter(produto => grafiaCompativelTekFarma(nome, nomeInicialTekFarma(produto.descricao), detalhada));
  return avaliarGrafias(parecidas.map(linha), nome, detalhada);
}

interface OpcoesConsulta {
  ambiente?: AmbienteTekFarma;
  consultar?: Consulta;
  somenteExata?: boolean;
  detalhada?: boolean;
  semAproximacao?: boolean;
}

export async function consultarEstoqueTekFarma(termo: string, {
  ambiente = process.env,
  consultar = lerFirebird,
  somenteExata = false,
  detalhada = false,
  semAproximacao = false,
}: OpcoesConsulta = {}): Promise<ResultadoConsulta> {
  if (ambiente.TEKFARMA_ATIVO !== "true") return "desativada";

  const conexao = configuracaoConexaoTekFarma(ambiente);
  const colunas = configuracaoColunasTekFarma(ambiente);
  const entrada = termoSchema.safeParse(termo);
  if (!conexao || !colunas || !entrada.success) return "sem_confirmacao";

  const { descricao, saldo, codigo, ean } = colunas;
  const busca = entrada.data;
  const partes = nomeEAtributos(busca);
  const buscaEspecifica = detalhada && !somenteExata && nomeSimples.test(partes.nome) && partes.atributos ? busca : undefined;
  const nome = normalizarNomeTekFarma(buscaEspecifica ? partes.nome : busca);
  const nominal = !somenteExata && nomeSimples.test(busca) && !formaEspecificada.test(busca);
  const filtros = somenteExata ? [] : [`UPPER(TRIM("${descricao}")) = UPPER(CAST(? AS VARCHAR(120)))`];
  if (codigo && codigoValido.test(busca)) {
    filtros.push(`TRIM(CAST("${codigo}" AS VARCHAR(120))) = ?`);
  }
  if (ean && formatoEAN.test(busca)) {
    filtros.push(`TRIM(CAST("${ean}" AS VARCHAR(120))) = ?`);
  }
  if (!filtros.length) return "sem_confirmacao";

  let produtoExato: ProdutoOfertado | undefined;
  try {
    const colunasDeReferencia = detalhada ? [codigo && `, TRIM(CAST("${codigo}" AS VARCHAR(120))) AS "CODIGO"`,
      ean && `, TRIM(CAST("${ean}" AS VARCHAR(120))) AS "EAN"`].filter(Boolean).join("") : "";
    const campos = `TRIM("${descricao}") AS "DESCRICAO", "${saldo}" AS "SALDO"${colunasDeReferencia} FROM "PRODUTO_ONLINE"`;
    const sql = `SELECT FIRST 2 ${campos} WHERE ${filtros.join(" OR ")}`;
    const linhas = await consultar(conexao, sql, filtros.map(() => busca));
    if (linhas.length > 1) return "sem_confirmacao";
    const exata = linhaEstoqueSchema.safeParse(linhas[0]);
    const codigoConsultado = somenteExata || /^\d+$/.test(busca) ? busca : undefined;
    const exataTemSaldo = exata.success && saldoPositivo(exata.data.SALDO);
    produtoExato = exata.success && exataTemSaldo ? criarOferta(exata.data, detalhada, undefined, codigoConsultado) : undefined;

    const linhaExata = descricaoNaLinha.safeParse(linhas[0]);
    const mesmoNome = linhaExata.success && normalizarNomeTekFarma(linhaExata.data.DESCRICAO) === nome;
    if ((!nominal && !buscaEspecifica) || (linhas.length && !mesmoNome && !buscaEspecifica)) {
      if (produtoExato) return formatarOferta([produtoExato]);
      if (detalhada) return exata.success ? "sem_estoque" : linhas.length ? "sem_confirmacao" : "nao_localizado";
      return exata.success && !exataTemSaldo && (mesmoNome || somenteExata) ? "indisponivel" : "sem_confirmacao";
    }

    const semMarcador = `TRIM(TRIM(LEADING '-' FROM TRIM("${descricao}")))`;
    const prefixo = `SUBSTRING(${semMarcador} FROM 1 FOR ${LIMITE_DESCRICAO_TEKFARMA})`;
    const nomeNoCatalogo = `CAST(REPLACE(REPLACE(${prefixo}, '  ', ' '), '  ', ' ') AS VARCHAR(${LIMITE_DESCRICAO_TEKFARMA}) CHARACTER SET UTF8)`;
    const separador = `POSITION('${separadorDeMarcaTekFarma}' IN ${nomeNoCatalogo})`;
    const complemento = `SUBSTRING(${nomeNoCatalogo} FROM ${separador} + ${separadorDeMarcaTekFarma.length})`;
    const iniciaPeloNome = `STARTING WITH CAST(? AS VARCHAR(120) CHARACTER SET UTF8)`;
    const sqlNominal = `SELECT FIRST ${limiteCandidatas} ${campos} WHERE (${nomeNoCatalogo} COLLATE UNICODE_CI_AI) ${iniciaPeloNome}`
      + ` OR (${separador} > 0 AND (${complemento} COLLATE UNICODE_CI_AI) ${iniciaPeloNome})`;
    const candidatas = await consultar(conexao, sqlNominal, [nome, nome]);
    if (candidatas.length >= limiteCandidatas) return produtoExato ? formatarOferta([produtoExato]) : "sem_confirmacao";
    const mesmoNomeOuDescricaoIlegivel = candidatas.some(linha => {
      const candidata = descricaoNaLinha.safeParse(linha);
      return !candidata.success || comecaPeloNomeTekFarma(candidata.data.DESCRICAO, nome);
    });
    if (!linhas.length && !mesmoNomeOuDescricaoIlegivel) {
      if (buscaEspecifica || semAproximacao) return detalhada ? "nao_localizado" : "indisponivel";
      return await buscarGrafia(conexao, consultar, campos, nomeNoCatalogo, nome, detalhada);
    }
    return ofertasDasApresentacoes([...linhas, ...candidatas], nome, produtoExato, detalhada, buscaEspecifica);
  } catch (erro) {
    if (nominal && erro instanceof ErroDeTextoFirebird) return buscarSemColacao(nome, ambiente, consultar, produtoExato, detalhada, undefined, semAproximacao);
    if (buscaEspecifica && erro instanceof ErroDeTextoFirebird) return buscarSemColacao(nome, ambiente, consultar, produtoExato, detalhada, buscaEspecifica, semAproximacao);
    return produtoExato ? formatarOferta([produtoExato]) : "sem_confirmacao";
  }
}
