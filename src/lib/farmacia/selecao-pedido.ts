import type { Turn } from "../agent/providers";
import { descricaoComercial, opcoesDaOfertaLocal, produtosDaOfertaLocal } from "./continuidade";
import { correspondeApresentacao, indiceDaApresentacaoExibida, perguntaApresentacao } from "./escolha-apresentacao";
import { limparMarcadoresDeAcrescimo, perguntaAcrescimoPendente, quantidadeCurtaDoPedido, separarPedidoComAcrescimo } from "./fala-pedido";
import type { ContextoFarmacia } from "./interpretar";
import { resolverReferenciasCarrinho } from "./referencias-carrinho";
import { normalizarFalaComercial, termoDeProdutoDeclarado } from "./intencao-comercial";

export const perguntaQuantidade = "Quantas embalagens você deseja?";
const numeros:Record<string,number>={um:1,uma:1,dois:2,duas:2,tres:3,quatro:4,cinco:5};
export type Selecao = {termo:string;quantidade?:number;produtoId?:string;acrescentar:boolean;finalizar?:boolean;continuar?:boolean};

export function selecaoDoCliente(texto:string,contexto:ContextoFarmacia,historico:Turn[]):Selecao|undefined {
  const limpo=limparMarcadoresDeAcrescimo(texto);
  if(/^nao (?:quero|vou levar)\b/u.test(limpo))return;
  const prefixo=separarPedidoComAcrescimo(limpo);
  const quantidade=quantidadeCurtaDoPedido(prefixo??limpo);
  const ultima=historico.findLast(turno=>turno.role==="assistant")?.content;
  const continuar=Boolean(prefixo||ultima?.endsWith(perguntaAcrescimoPendente));
  if(quantidade) {
    if(!ultima||(!ultima.endsWith(perguntaQuantidade)&&!ultima.endsWith(perguntaAcrescimoPendente)))return;
    const citados=produtosDaOfertaLocal(contexto.produtos,ultima);
    const produto=citados.length===1?contexto.produtos.find(produto=>produto.id===citados[0]):undefined;
    if(produto)return {termo:produto.nome,produtoId:produto.id,quantidade:quantidade.quantidade,
      acrescentar:quantidade.acrescentar,finalizar:quantidade.finalizar&&!continuar,continuar};
    return;
  }
  const acrescimo=/^(?:(?:eu )?quero |gostaria de |pode |posso )?(?:acrescente|acrescentar|adicione|adicionar|inclua|incluir)\s+/u;
  const escolha=(prefixo??limpo).replace(/^pronto[, ]+/,"").replace(/, por favor$/u," por favor");
  const acrescentar=acrescimo.test(escolha);
  const pedido=acrescentar?escolha.replace(acrescimo,"quero "):escolha;
  const expresso=/^(?:nao[, ]+)?(?:eu )?(?:quero|gostaria de|vou (?:levar|querer)|pode colocar|coloque|deixe|ajuste para)?\s*(?:(so|apenas|somente|mais)\s+)?(\d{1,4}|um|uma|dois|duas|tres|quatro|cinco)\s+(?:(?:caixas?|embalag(?:em|ens)|unidades?)\s+(?:de\s+)?)?(.+?)(?:\s+(?:so|apenas|somente|por favor))?$/.exec(pedido);
  if(expresso)return {termo:expresso[3],quantidade:numeros[expresso[2]]??Number(expresso[2]),acrescentar:expresso[1]==="mais"||acrescentar,continuar};
  const semQuantidade=/^(?:(?:nao[, ]+)?(?:eu )?(?:quero(?: comprar)?|vou (?:levar|querer)|pode colocar|pode ser|gostaria de)(?:\s+(?:so|somente|apenas))?|(?:so|somente|apenas))\s+(?:(?:a|o)\s+)?([\p{L}\p{N}][\p{L}\p{N} .,/+%-]{1,118}?)(?:\s+(?:so|somente|apenas|por favor))?$/u.exec(pedido);
  if(semQuantidade&&!/^(?:saber|pagar|falar|fazer|fechar|concluir|finalizar|acrescentar|incluir|adicionar|confirmar|corrigir|cancelar|alterar|pedido|algo|mais alguma coisa|mais um item|isso|esse mesmo|essa mesma|outro produto|outra opcao|atendimento|atendente|ajuda|suporte)\b/.test(semQuantidade[1]))return {termo:semQuantidade[1],acrescentar,continuar};
}

export function correspondeTermoDeclarado(texto: string, selecao: Selecao) {
  const fala = separarPedidoComAcrescimo(normalizarFalaComercial(texto)) ?? texto;
  return termoDeProdutoDeclarado(fala, selecao.termo) || selecao.quantidade !== undefined && termoDeProdutoDeclarado(`quero ${fala}`, selecao.termo);
}

/** A repetição da intenção separa produtos sem dividir nomes como “vitamina C e zinco”. */
export function selecoesNaMesmaMensagem(texto:string,contexto:ContextoFarmacia,historico:Turn[]) {
  if(separarPedidoComAcrescimo(texto))return;
  const partes=texto.split(/[, ]+e\s+(?=(?:tambem\s+)?(?:eu\s+)?(?:quero|vou (?:querer|levar)|gostaria de|adicione|acrescente|inclua)\s)/u);
  if(partes.length<2)return;
  const escolhas=partes.map(parte=>selecaoDoCliente(parte,contexto,historico));
  if(escolhas.every(escolha=>escolha!==undefined))return escolhas;
}

type OfertaLocal = ReturnType<typeof opcoesDaOfertaLocal>;
const perguntaLegada = "Qual das apresentações você quer levar?";

export function ultimaOfertaLocal(produtos:ContextoFarmacia["produtos"],historico:Turn[]):OfertaLocal {
  const assistentes=historico.filter(turno=>turno.role==="assistant");
  const ultima=assistentes.at(-1)?.content;
  return opcoesDaOfertaLocal(produtos,ultima===perguntaLegada?assistentes.at(-2)?.content??"":ultima??"");
}

export function repetirOpcoesLocais(oferta:OfertaLocal,candidatas=oferta) {
  const lista=oferta.flatMap((opcao,indice)=>candidatas.includes(opcao)?`${opcao.numero??indice+1}. ${opcao.texto}`:[]);
  return [perguntaApresentacao,...lista].join("\n");
}

export function escolherDaOfertaLocal(oferta:OfertaLocal,texto:string,selecao:Selecao|undefined):Selecao|string|undefined {
  if(!oferta.length||selecao?.produtoId)return;
  const termo=selecao?.termo??texto;
  const opcoesPorIndice:(OfertaLocal[number]|undefined)[]=[];
  oferta.forEach((opcao,indice)=>{opcoesPorIndice[(opcao.numero??indice+1)-1]=opcao;});
  const descricoes=opcoesPorIndice.map(opcao=>opcao?.produto&&descricaoComercial(opcao.produto));
  const indice=indiceDaApresentacaoExibida(termo,oferta.length>1,descricoes);
  if(indice==="repetir")return repetirOpcoesLocais(oferta);
  const candidatas=indice===undefined?oferta.filter(({produto})=>produto&&correspondeApresentacao(descricaoComercial(produto),termo)):[];
  if(candidatas.length>1)return repetirOpcoesLocais(oferta,candidatas);
  if(indice===undefined&&!candidatas.length)return;
  const produto=(indice===undefined?candidatas[0]:opcoesPorIndice[indice])?.produto;
  if(!produto)return repetirOpcoesLocais(oferta);
  return {termo:produto.nome,produtoId:produto.id,quantidade:selecao?.quantidade,acrescentar:selecao?.acrescentar??false,continuar:selecao?.continuar};
}

export function completarQuantidadeDaOferta(escolha: Selecao, produtos: ContextoFarmacia["produtos"], historico: Turn[]): Selecao {
  if (escolha.quantidade !== undefined) return escolha;
  const produto = produtos.find(item => item.id === escolha.produtoId);
  const inclusoes = historico.findLast(turno => turno.role === "assistant")?.inclusoes;
  if (!produto || !inclusoes) return escolha;
  const linha = { chave: produto.id, nome: produto.nome, descricao: descricaoComercial(produto) };
  const compativeis = inclusoes.filter(item => item.quantidade !== undefined &&
    resolverReferenciasCarrinho([linha], [{ termo: item.termo }]).tipo === "resolvido");
  return compativeis.length === 1 ? { ...escolha, quantidade: compativeis[0].quantidade,
    acrescentar: Boolean(compativeis[0].somar || escolha.acrescentar) } : escolha;
}
