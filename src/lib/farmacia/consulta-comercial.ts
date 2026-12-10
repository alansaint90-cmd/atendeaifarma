import { sql } from "drizzle-orm";
import { linhas, type BancoSql } from "../db/porta";
import type { Produto } from "./catalogo";
import { autorizar } from "./comum";
import { lerOfertaLocal } from "./oferta-local";
import { chaveAlfabetica } from "./ordenacao";
import { grafiaCompativel, nomeEAtributos, termoCorrigidoPorReferencias } from "./referencia-produto";
import { consultarEstoqueTekFarma } from "./tekfarma/catalogo";

const sistema = { sistema: true } as const;
const limiteGrafiasLocais = 251;
const iniciadoresDeCodigo = /^(?:ean|sku|plu|codigo)\b/u;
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
