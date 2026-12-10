import type { Turn } from "../agent/providers";
import type { PedidoLista } from "./consultas";
import { descricaoComercial, gruposDaOfertaLocal, produtosDaOfertaLocal } from "./continuidade";
import type { ContextoFarmacia } from "./interpretar";

export const confirmarFechamento = "Confirma esses itens e quantidades para finalizar o pedido?";

export function resumoPedido(pedido:PedidoLista) {
  const itens=pedido.itens.map(item=>`${item.quantidade} × ${item.descricao} — R$ ${item.preco.replace(".",",")} cada`).join("\n");
  return `Pedido registrado:\n${itens}\nTotal: R$ ${pedido.total.replace(".",",")}.${pedido.itens.some(item=>item.receita)?" A liberação exige conferência do farmacêutico.":""}`;
}

const tituloConsultados="Você também consultou:";
const instrucaoAcrescimo="Se quiser acrescentar, diga o nome do produto.";
const nomeComparavel=(nome:string)=>nome.normalize("NFD").replace(/\p{M}/gu,"").trim().toLowerCase();

function opcoesConsultadas(contexto:ContextoFarmacia,pedido:PedidoLista,historico:Turn[]) {
  const anteriores=contexto.pedidos.filter(anterior=>anterior.id!==pedido.id);
  if(anteriores.some(anterior=>!anterior.atualizadoEm))return [];
  const limite=Math.max(0,...anteriores.map(anterior=>Date.parse(anterior.atualizadoEm!)));
  const selecionados=new Set(pedido.itens.map(item=>item.produtoId));
  const nomesSelecionados=new Set(contexto.produtos.filter(produto=>selecionados.has(produto.id)).map(produto=>nomeComparavel(produto.nome)));
  const elegiveis=contexto.produtos.filter(produto=>Date.parse(produto.consultadoEm??"")>limite);
  const ofertas=historico.slice(-24).reverse().filter(turno=>turno.role==="assistant");
  const ids=Array.from(new Set(ofertas.flatMap(turno=>gruposDaOfertaLocal(turno.content)).flatMap(grupo=>{
    const idsDaOferta=produtosDaOfertaLocal(elegiveis,grupo);
    return idsDaOferta.some(id=>selecionados.has(id))?[]:idsDaOferta;
  })));
  return ids.flatMap(id=>elegiveis.find(produto=>produto.id===id&&!nomesSelecionados.has(nomeComparavel(produto.nome)))??[]).slice(0,5);
}

function linhaDeOpcao(produto:ContextoFarmacia["produtos"][number]) {
  return `- ${descricaoComercial(produto)}`;
}

export function mensagensDoFechamento(contexto:ContextoFarmacia,pedido:PedidoLista,historico:Turn[]) {
  const consultados=opcoesConsultadas(contexto,pedido,historico);
  const lembrete=consultados.length?[`${tituloConsultados}\n${consultados.map(linhaDeOpcao).join("\n")}\n\n${instrucaoAcrescimo}`]:[];
  return [resumoPedido(pedido),...lembrete,confirmarFechamento];
}

export function exibiuResumoParaFechar(resposta:string|undefined,pedido:PedidoLista) {
  return resposta?.endsWith(`\n\n${confirmarFechamento}`)&&resposta.startsWith(`${resumoPedido(pedido)}\n\n`);
}

export function lembrouOpcao(resposta:string|undefined,produto:ContextoFarmacia["produtos"][number]) {
  const linhas=resposta?.split("\n")??[];
  return linhas.includes(tituloConsultados)&&linhas.includes(linhaDeOpcao(produto));
}
