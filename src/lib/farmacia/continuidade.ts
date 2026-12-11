import type { ContinuidadeEstoque, Turn } from "../agent/providers";
import type { ContextoFarmacia } from "./interpretar";
import { tituloDasApresentacoes } from "./escolha-apresentacao";

type Identificacao = { nome: string; concentracao: string; apresentacao: string };
export const descricaoComercial = (produto: Identificacao) => [produto.nome, produto.concentracao, produto.apresentacao].filter(Boolean).join(" — ");
export const separadorDeProduto = "Opções para ";

export function gruposDaOfertaLocal(resposta: string) {
  const [inicio, ...grupos] = resposta.split(`\n${separadorDeProduto}`);
  return grupos.length && (inicio.includes("Temos estas opções disponíveis:") || inicio.includes(tituloDasApresentacoes)) ? grupos : [resposta];
}

/** Identifica as apresentações exibidas em uma resposta, mesmo com um pedido ativo. */
export function opcoesDaOfertaLocal(produtos:ContextoFarmacia["produtos"],conteudo:string) {
  const linhas=conteudo.split("\n").flatMap(linha=>{
    const exibida=/^(?:Temos sim |• |([1-9]\d?)\. )(.+\bpor R\$ .*)$/u.exec(linha);
    return exibida?[{texto:exibida[2],numero:exibida[1]?Number(exibida[1]):undefined}]:[];
  });
  return linhas.slice(0,8).map(({texto,numero})=>{
    const candidatos=produtos.filter(produto=>{
      const descricao=descricaoComercial(produto);
      return texto.startsWith(`${descricao}, por R$ `)||texto.startsWith(`${descricao} (`);
    });
    return {texto,produto:candidatos.length===1?candidatos[0]:undefined,...(numero!==undefined&&{numero})};
  });
}

export function produtosDaOfertaLocal(produtos:ContextoFarmacia["produtos"],conteudo:string) {
  return [...new Set(opcoesDaOfertaLocal(produtos,conteudo).flatMap(({produto})=>produto?[produto.id]:[]))];
}

/** Ofertas e pedidos anteriores só identificam a consulta curta, sem sugerir itens. */
export function continuidadeDaConsulta(contexto: ContextoFarmacia, historico: Turn[]): ContinuidadeEstoque | undefined {
  const abertos = contexto.pedidos.filter(p => ["aguardando_confirmacao", "aguardando_pagamento"].includes(p.status));
  if (abertos.length === 1) return { produtoIds: [], pedidoId: abertos[0].id };
  if (abertos.length > 1 || contexto.pedidos.some(p => !p.atualizadoEm)) return undefined;
  const encerramentoAnterior = Math.max(0, ...contexto.pedidos.map(p => Date.parse(p.atualizadoEm!)));
  const oferta = historico.findLast(t => t.role === "assistant" && (/(?:^|\n)Temos (?:sim |estas opções disponíveis:)/u.test(t.content) ||
    t.content.split("\n").includes(tituloDasApresentacoes) && /\bpor R\$ /u.test(t.content)));
  if (!oferta) return undefined;
  const candidatos=contexto.produtos.filter(p=>!encerramentoAnterior||Date.parse(p.consultadoEm??"")>encerramentoAnterior);
  const produtoIds=produtosDaOfertaLocal(candidatos,oferta.content);
  return produtoIds.length ? { produtoIds } : undefined;
}
