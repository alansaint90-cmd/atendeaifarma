import { sql } from "drizzle-orm";
import { linhas, type BancoSql } from "../db/porta";
import { consultarProdutos, type Produto } from "./catalogo";
import { autorizar } from "./comum";
import { descricaoComercial } from "./continuidade";
import { chaveDaApresentacao, perguntaApresentacao } from "./escolha-apresentacao";
import { lerOfertaLocal } from "./oferta-local";
import { chaveAlfabetica } from "./ordenacao";
import { grafiaCompativel, nomeEAtributos, termoCorrigidoPorReferencias } from "./referencia-produto";
import { consultarEstoqueTekFarma } from "./tekfarma/catalogo";
import { descricoesDaOfertaTekFarma } from "./tekfarma/resposta";
import { centavos, decimal } from "./validacao";

const sistema = { sistema: true } as const;
const limiteGrafiasLocais = 251;
const iniciadoresDeCodigo = /^(?:ean|sku|plu|codigo)\b/u;
const moedaValida = /^\d{1,15}\.\d{2}$/u;
const grafiasLegadas = new Map([["neozaldina", "Nezaldina"]]);

export type ResultadoComercial =
  | { estado: "disponivel"; fonte: "local"; ofertados: Produto[]; total: number }
  | { estado: "disponivel"; fonte: "tekfarma"; produtos: string[]; temMais?: true; nomeEncontrado?: string;
    referencias?: { descricao: string; idExterno: string }[] }
  | { estado: "sem_estoque" | "nao_localizado" | "falha"; nomeEncontrado?: string };

interface OpcoesComerciais {
  somenteExata?: boolean;
  semAproximacao?: boolean;
  descricoesConhecidas?: readonly string[];
}

async function corrigirGrafiaNoCatalogo(banco: BancoSql, termo: string) {
  const { nome } = nomeEAtributos(termo);
  if (!/^[a-z]{2,38}(?: [a-z]{2,38})?$/u.test(nome)) return;
  const compacto = nome.replace(/ /gu, "");
  if (compacto.length < 6 || compacto.length > 38) return;
  const corte = Math.floor(compacto.length / 3);
  const fragmentos = [compacto.slice(0, corte), compacto.slice(corte, corte * 2), compacto.slice(corte * 2)];
  const registros = await banco.transaction(async tx => {
    await autorizar(tx, sistema, "visualizador", true);
    const verificado = sql`replace(left(${chaveAlfabetica(sql`p.nome`)}, ${compacto.length + 2}), ' ', '')`;
    const condicoes = fragmentos.map(fragmento => sql`position(${fragmento} in ${verificado})>0`);
    return linhas<{ nome: string }>(await tx.execute(sql`SELECT DISTINCT p.nome FROM atendeia_produtos p
      WHERE p.is_deleted=false AND p.ativo AND (${sql.join(condicoes, sql` OR `)}) LIMIT ${limiteGrafiasLocais}`));
  });
  if (registros.length >= limiteGrafiasLocais) return;
  const compativeis = new Set(registros.flatMap(({ nome }) => grafiaCompativel(termo, nome)?.termo ?? []));
  return compativeis.size === 1 ? [...compativeis][0] : undefined;
}

export async function buscarProdutoComercial(banco: BancoSql, termo: string, consultarExterno = consultarEstoqueTekFarma,
  { somenteExata, semAproximacao, descricoesConhecidas = [] }: OpcoesComerciais = {}): Promise<ResultadoComercial> {
  try {
    const literal = await lerOfertaLocal(banco, termo, true, somenteExata);
    if (literal.ofertados.length) return { estado: "disponivel", fonte: "local", ...literal };
    // Um cadastro exato, ainda que esgotado, não pode virar outro produto por correção de grafia.
    const podeCorrigir = !somenteExata && !semAproximacao && !literal.total && !iniciadoresDeCodigo.test(termo);
    const corrigido = podeCorrigir ? termoCorrigidoPorReferencias(termo, descricoesConhecidas)
      ?? await corrigirGrafiaNoCatalogo(banco, termo) : undefined;
    const termoLegado = podeCorrigir && !corrigido ? grafiasLegadas.get(termo.trim().toLowerCase()) : undefined;
    const referencia = corrigido ?? termoLegado;
    const local = referencia ? await lerOfertaLocal(banco, referencia, true) : literal;
    if (local.ofertados.length) return { estado: "disponivel", fonte: "local", ...local };
    const opcoesExternas = { somenteExata, semAproximacao, detalhada: true } as const;
    const respostaOriginal = await consultarExterno(corrigido ?? termo, opcoesExternas);
    const consultarVariante = termoLegado && (respostaOriginal === "nao_localizado" || respostaOriginal === "indisponivel");
    const externa = consultarVariante ? await consultarExterno(termoLegado, opcoesExternas) : respostaOriginal;
    if (typeof externa === "object" && externa.produtos.length) return { estado: "disponivel", fonte: "tekfarma", ...externa };
    if (externa === "sem_estoque") return { estado: "sem_estoque", ...(consultarVariante && { nomeEncontrado: termoLegado }) };
    if (externa === "desativada" || externa === "indisponivel" || externa === "nao_localizado")
      return { estado: local.total ? "sem_estoque" : "nao_localizado", ...(referencia && { nomeEncontrado: referencia }) };
    return { estado: "falha" };
  } catch {
    return { estado: "falha" };
  }
}

function rotulo(nome: string) {
  return /^[\p{L}][\p{L}\p{M}\p{N} ,./'’+-]{0,118}$/u.test(nome)
    ? nome.replace(/^\p{Ll}/u, letra => letra.toLocaleUpperCase("pt-BR")) : "Esse produto";
}

export function responderPrecoProduto(resultado: ResultadoComercial, termo: string) {
  const nome = rotulo(resultado.estado === "disponivel" ? termo : resultado.nomeEncontrado ?? termo);
  if (resultado.estado === "sem_estoque") return `${nome} está no catálogo, mas sem estoque no momento.`;
  if (resultado.estado === "nao_localizado") return `${nome} não foi localizado no catálogo. Você pode conferir o nome ou a apresentação?`;
  if (resultado.estado !== "disponivel") return `O preço de ${nome} está indisponível agora. A equipe pode conferir para você.`;
  if (resultado.fonte === "tekfarma") {
    const descricoes = descricoesDaOfertaTekFarma(resultado.produtos);
    if (descricoes.length === 1 && !resultado.temMais) return `Encontrei ${descricoes[0]}. A equipe precisa confirmar o preço dessa consulta.`;
    return ["Encontrei estas apresentações. A equipe precisa confirmar o preço:",
      ...descricoes.map((descricao, indice) => `${indice + 1}. ${descricao}`), perguntaApresentacao].join("\n");
  }
  const valores = resultado.ofertados.map(p => `${descricaoComercial(p)} custa R$ ${(p.promocional ?? p.preco).replace(".", ",")} por embalagem.`);
  if (valores.length === 1 && resultado.total === 1) return valores[0];
  return [...valores.map((valor, indice) => `${indice + 1}. ${valor}`), perguntaApresentacao].join("\n");
}

type ItemAssistidoComPreco = { descricao: string; quantidade: number; produtoId?: string; precoUnitario?: string };

async function precoDeItemAssistido(banco: BancoSql, item: ItemAssistidoComPreco) {
  if (item.precoUnitario && moedaValida.test(item.precoUnitario)) return item.precoUnitario;
  if (item.produtoId) {
    const [produto] = (await consultarProdutos(banco, sistema, {}, { atendimento: true, produtoId: item.produtoId })).produtos;
    return produto?.ativo ? produto.promocional ?? produto.preco : undefined;
  }
  // Compras antigas guardam só a descrição. Não precificar por aproximação ou por outra apresentação.
  const termo = nomeEAtributos(item.descricao).nome;
  if (!termo || termo.length > 120) return;
  const { produtos, total } = await consultarProdutos(banco, sistema, { termo }, { atendimento: true });
  if (total > produtos.length) return;
  const alvo = chaveDaApresentacao(item.descricao.replace(/, \d+ por embalagem$/u, ""));
  const exatos = produtos.filter(p => p.ativo && chaveDaApresentacao(descricaoComercial(p)) === alvo);
  if (exatos.length === 1) return exatos[0].promocional ?? exatos[0].preco;
}

export async function responderTotalAssistido(banco: BancoSql, itens: readonly ItemAssistidoComPreco[]) {
  if (!itens.length) return "Ainda não há itens anotados para calcular o total. Qual produto você quer incluir?";
  const unitarios = await Promise.all(itens.map(item => precoDeItemAssistido(banco, item).catch(() => undefined)));
  const faltantes = itens.filter((_, indice) => !unitarios[indice]).map(item => item.descricao);
  const subtotal = unitarios.reduce((soma, preco, indice) => preco ? soma + centavos(preco) * BigInt(itens[indice].quantidade) : soma, 0n);
  const exibido = decimal(subtotal).replace(".", ",");
  if (!faltantes.length) return `O total dos itens anotados fica em R$ ${exibido}.`;
  const parte = faltantes.length < itens.length ? `Os itens com preço confirmado somam R$ ${exibido}. ` : "";
  return `${parte}Para confirmar o total, falta a equipe verificar o preço de ${faltantes.join("; ")}.`;
}
