import type { ContinuidadeEstoque, Turn } from "../agent/providers";
import type { ContextoFarmacia } from "./interpretar";

type Identificacao = { nome: string; concentracao: string; apresentacao: string };
export const descricaoComercial = (produto: Identificacao) => [produto.nome, produto.concentracao, produto.apresentacao].filter(Boolean).join(" — ");

/** Identifica as apresentações exibidas em uma resposta, mesmo com um pedido ativo. */
export function produtosDaOfertaLocal(produtos:ContextoFarmacia["produtos"],conteudo:string) {
  const linhas=conteudo.split("\n").flatMap(linha=>/^(?:Temos sim |• )(.+)$/u.exec(linha)?.[1]??[]);
  return produtos.filter(produto=>{
    const descricao=descricaoComercial(produto);
    return linhas.some(linha=>linha.startsWith(`${descricao}, por R$ `)||linha.startsWith(`${descricao} (`));
  }).map(produto=>produto.id).slice(0,8);
}

/** Ofertas e pedidos anteriores só identificam a consulta curta, sem sugerir itens. */
export function continuidadeDaConsulta(contexto: ContextoFarmacia, historico: Turn[]): ContinuidadeEstoque | undefined {
  const abertos = contexto.pedidos.filter(p => ["aguardando_confirmacao", "aguardando_pagamento"].includes(p.status));
  if (abertos.length === 1) return { produtoIds: [], pedidoId: abertos[0].id };
  if (abertos.length > 1 || contexto.pedidos.some(p => !p.atualizadoEm)) return undefined;
  const encerramentoAnterior = Math.max(0, ...contexto.pedidos.map(p => Date.parse(p.atualizadoEm!)));
  const oferta = [...historico].reverse().find(t => t.role === "assistant" && /(?:^|\n)Temos (?:sim |estas opções disponíveis:)/u.test(t.content));
  if (!oferta) return undefined;
  const candidatos=contexto.produtos.filter(p=>!encerramentoAnterior||Date.parse(p.consultadoEm??"")>encerramentoAnterior);
  const produtoIds=produtosDaOfertaLocal(candidatos,oferta.content);
  return produtoIds.length ? { produtoIds } : undefined;
}
