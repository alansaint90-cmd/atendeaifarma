import { sql } from "drizzle-orm";
import type { RespostaConsultaEstoque } from "../agent/providers";
import { systemUserId } from "../db/bootstrap";
import type { BancoSql } from "../db/porta";
import { consultarProdutos, type Produto } from "./catalogo";
import { descricaoComercial } from "./continuidade";
import { mensagensDeApresentacoes } from "./escolha-apresentacao";

export function textoDaOferta(produto: Produto) {
  const embalagem = produto.embalagem > 1 && !/\d/.test(produto.apresentacao) ? ` (${produto.embalagem} unidades por embalagem)` : "";
  return `${descricaoComercial(produto)}${embalagem}, por R$ ${(produto.promocional ?? produto.preco).replace(".", ",")}.${produto.receita || produto.controle ? " A liberação exige conferência de receita pelo farmacêutico." : ""}`;
}

export function respostaProduto(produtos: Produto[], total: number): Exclude<RespostaConsultaEstoque, string> {
  const disponiveis = produtos.filter(p => p.ativo && p.disponivel > 0).slice(0, 8);
  if (!disponiveis.length) return { mensagens: [], transferirEstoque: true };
  const lista = disponiveis.map(textoDaOferta);
  if (lista.length === 1) return { mensagens: [`Temos sim ${lista[0]}`], acompanharOferta: true };
  const linhas = lista.map((texto, indice) => `${indice + 1}. ${texto}`).join("\n");
  const complemento = total > disponiveis.length ? "\nHá outras apresentações disponíveis." : "";
  return { mensagens: mensagensDeApresentacoes(linhas + complemento), acompanharOferta: true };
}

export async function lerOfertaLocal(banco: BancoSql, termo: string, atendimento?: true, somenteIdentificador?: boolean) {
  const sistema = { sistema: true } as const;
  const restricao = atendimento ? { atendimento, somenteIdentificador } : undefined;
  const disponiveis = await consultarProdutos(banco, sistema, { termo, disponibilidade: "disponivel" }, restricao);
  const resultado = disponiveis.total ? disponiveis : await consultarProdutos(banco, sistema, { termo }, restricao);
  const ofertados = resultado.produtos.filter(p => p.ativo && p.disponivel > 0).slice(0, 8);
  return { ofertados, total: resultado.total };
}

export async function registrarConsultaLocal(banco: BancoSql, conversaId: string, termo: string, identidade: string, produtoIds: string[]) {
  await banco.transaction(async tx => {
    for (const produtoId of produtoIds.length ? produtoIds : [null]) await tx.execute(sql`INSERT INTO atendeia_produtos_consultas(conversa_id,produto_id,termo,chave,modified_by)
      VALUES (${conversaId},${produtoId},${termo},${`${identidade}:${produtoId ?? "sem_resultado"}`},${systemUserId}) ON CONFLICT DO NOTHING`);
  });
}

export async function consultarOfertaLocal(banco: BancoSql, conversaId: string, termo: string, identidade: string) {
  const oferta = await lerOfertaLocal(banco, termo);
  await registrarConsultaLocal(banco, conversaId, termo, identidade, oferta.ofertados.map(p => p.id));
  return oferta;
}
