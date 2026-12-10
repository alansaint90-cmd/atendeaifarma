import { sql } from "drizzle-orm";
import { linhas, type BancoSql } from "../db/porta";
import { ErroDeNegocio } from "../acao";
import type { AgentConfig } from "../agent/config";
import type { IncomingMessage } from "../agent/message";
import { limiteProdutosPorConsulta, type ContinuidadeEstoque, type Turn, type RespostaGerada } from "../agent/providers";
import { consultarProdutos } from "./catalogo";
import { criarPedido, executarPedido } from "./pedidos";
import { listarPedidos } from "./consultas";
import { createHash } from "node:crypto";
import { intencaoSchema, interpretarIntencao, type ContextoFarmacia } from "./interpretar";
import { registrarEtapaPedido, respostaPagamento, respostaPixSemPedido, pagamentoSalvo, formaMencionada, enderecoInformado, destinatarioInformado,
  perguntaEndereco, perguntaDestinatario, comPerguntaEntrega, podeColetarEntrega, valorParaTroco, ReservaDoPedidoInvalida, marcosFinalizacao, etapaPixPago,
  respostaComEncaminhamentoSePronto, type DadosEntrega } from "./pagamento";
import { continuidadeDaConsulta, descricaoComercial, produtosDaOfertaLocal } from "./continuidade";
import { convidouOutraConsulta, mensagensDeFaltaConfirmada, perguntaOutraOpcao } from "../agent/consulta-estoque";
import { HORARIO_FARMACIA, perguntouHorarioDaFarmacia, SAUDACAO_FARMACIA } from "./configuracao-agente";
import { consultarEstoqueTekFarma } from "./tekfarma/catalogo";
import { descricoesDaOfertaTekFarma, responderDisponibilidadeTekFarma } from "./tekfarma/resposta";
import { atualizarCompraAssistida, lerCompraAssistida, lerRespostaCompraAssistida, LIMITE_ITENS_COMPRA_ASSISTIDA,
  type CompraAssistida, type RespostaCompraAssistida } from "./compra-assistida/repositorio";
import { decidirCompraAssistida, registrarConsultaAssistida } from "./compra-assistida/fluxo";
import { exibiuOferta, limparMarcadoresDeAcrescimo, mensagemDeDisponibilidade, pediuAlgoMais, pediuFecharCompra, perguntaAcrescimoPendente, quantidadeCurtaDoPedido, respondeuSoIsso } from "./fala-pedido";
import { perguntouPreco } from "./pergunta-preco";
import { mensagemLembreteOferta } from "./lembrete-oferta";
import { escolherDaOfertaLocal, perguntaQuantidade, repetirOpcoesLocais, selecaoDoCliente, selecoesNaMesmaMensagem, ultimaOfertaLocal, type Selecao } from "./selecao-pedido";
import { confirmarFechamento, exibiuResumoParaFechar, lembrouOpcao, mensagensDoFechamento, resumoPedido } from "./fechamento-local";
import { consultarOfertaLocal, respostaProduto, textoDaOferta } from "./oferta-local";
import { consultarProdutosDaLista } from "./oferta-lista";

export { respostaProduto } from "./oferta-local";
const sistema={sistema:true} as const;
const perguntaPagamento = "Qual forma de pagamento você prefere: Pix, dinheiro ou cartão?";
const perguntaAcrescimo = "Qual produto você deseja acrescentar ao pedido?";
const conviteAcrescimos = "Deseja acrescentar mais alguma coisa?";
const confirmarItens = "Confirma os itens para fazer a compra?";
async function contextoDaConversa(banco:BancoSql,instancia:string,m:IncomingMessage):Promise<ContextoFarmacia> {
  const [c]=linhas<{id:string;contato_id:string}>(await banco.execute(sql`SELECT c.id,c.contact_id contato_id FROM atendeia_conversations c JOIN atendeia_channels ch ON ch.id=c.channel_id
    WHERE ch.instance_name=${instancia} AND ch.is_deleted=false AND c.remote_jid=${`${m.number}@s.whatsapp.net`} AND c.status<>'closed' AND c.is_deleted=false`));
  if(!c)throw new ErroDeNegocio("Conversa indisponível.");
  const produtos=linhas<ContextoFarmacia["produtos"][number]>(await banco.execute(sql`SELECT p.id,p.nome,p.concentracao,p.apresentacao,p.principio,p.generico,p.aliases,p.sku,
    to_char(max(q.created_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') "consultadoEm" FROM atendeia_produtos p
    LEFT JOIN atendeia_produtos_consultas q ON p.id=q.produto_id AND q.conversa_id=${c.id}
      AND q.created_at>now()-interval '24 hours' AND q.is_deleted=false
    WHERE p.is_deleted=false AND (q.id IS NOT NULL OR EXISTS(SELECT 1 FROM atendeia_pedidos_itens i JOIN atendeia_pedidos pedido ON pedido.id=i.pedido_id
      WHERE i.produto_id=p.id AND i.is_deleted=false AND pedido.is_deleted=false AND pedido.conversa_id=${c.id}
        AND pedido.status IN ('aguardando_confirmacao','aguardando_pagamento','pagamento_confirmado','em_separacao')))
    GROUP BY p.id,p.nome,p.concentracao,p.apresentacao,p.principio,p.generico,p.aliases,p.sku ORDER BY max(q.created_at) DESC NULLS FIRST,p.id LIMIT 90`));
  const pedidos=linhas<ContextoFarmacia["pedidos"][number]>(await banco.execute(sql`SELECT p.id,p.numero,p.status,
    ARRAY(SELECT i.produto_id FROM atendeia_pedidos_itens i WHERE i.pedido_id=p.id AND i.is_deleted=false ORDER BY i.id) "produtoIds",
    to_char(p.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') "atualizadoEm",
    (SELECT tipo FROM atendeia_pedidos_eventos e WHERE e.pedido_id=p.id AND e.is_deleted=false
      AND e.tipo NOT IN ('endereco_entrega','destinatario_entrega','adicionar','conferir')
      AND (e.tipo<>'reservar' OR compra.tipo IS DISTINCT FROM 'finalizar')
      ORDER BY e.created_at DESC,e.id DESC LIMIT 1) etapa,
    EXISTS(SELECT 1 FROM atendeia_pedidos_eventos e WHERE e.pedido_id=p.id AND e.tipo='endereco_entrega' AND e.is_deleted=false) "temEndereco",
    EXISTS(SELECT 1 FROM atendeia_pedidos_eventos e WHERE e.pedido_id=p.id AND e.tipo='destinatario_entrega' AND e.is_deleted=false) "temDestinatario",
    EXISTS(SELECT 1 FROM atendeia_pedidos_eventos e WHERE e.pedido_id=p.id AND e.tipo='destinatario_entrega'
      AND e.chave=${`fluxo:${m.identity}`} AND e.is_deleted=false) "destinatarioNestaMensagem",
    (SELECT detalhe FROM atendeia_pedidos_eventos e WHERE e.pedido_id=p.id AND e.tipo='pagamento' AND e.is_deleted=false ORDER BY e.created_at DESC,e.id DESC LIMIT 1) pagamento
    FROM atendeia_pedidos p
    LEFT JOIN LATERAL (SELECT tipo FROM atendeia_pedidos_eventos WHERE pedido_id=p.id AND is_deleted=false
      AND ${marcosFinalizacao} ORDER BY created_at DESC,id DESC LIMIT 1) compra ON true
    WHERE p.conversa_id=${c.id} AND p.is_deleted=false ORDER BY p.created_at DESC,p.id LIMIT 10`));
  return {conversaId:c.id,contatoId:c.contato_id,produtos,pedidos};
}
function perguntaDoFechamento(dados?:DadosEntrega) {
  if(!dados?.temEndereco)return perguntaEndereco;
  return dados.temDestinatario?perguntaPagamento:perguntaDestinatario;
}

async function reservarNoAtendimento(banco:BancoSql,id:string,identidade:string) {
  const hash=createHash("sha256").update(`reserva:${identidade}`).digest("hex");
  const chave=`${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
  await executarPedido(banco,sistema,{id,acao:"reservar",chave,referencia:"Itens confirmados no WhatsApp"});
}

export async function atenderIntencao(banco:BancoSql,contexto:ContextoFarmacia,intencao:unknown,identidade:string,
  ajustarQuantidade=false,selecao?:Pick<Selecao,"finalizar"|"continuar">,historico:Turn[]=[]):Promise<RespostaGerada> {
  const a=intencaoSchema.parse(intencao);
  if(a.acao==="humano")return {transferir:true};
  if(a.acao==="fora_escopo")return {foraEscopo:true};
  if(a.acao==="saudacao")return SAUDACAO_FARMACIA;
  if(a.acao==="horario_atendimento")return HORARIO_FARMACIA;
  if(a.acao==="esclarecer")return {
    produto:"Qual medicamento ou produto você procura?",concentracao:"Qual concentração você procura?",
    apresentacao:"Qual apresentação você procura?",quantidade:"Quantas embalagens você deseja?",
    escolha:"Qual das apresentações consultadas você deseja?",
    "":"Informe o produto, a concentração, a apresentação e quantas embalagens deseja. Para dúvidas sobre tratamento ou receita, nossa equipe farmacêutica pode ajudar.",
  }[a.campo];
  if(a.acao==="buscar") {
    if(a.termo.trim().length<2)return "Qual medicamento ou produto você deseja consultar?";
    const {ofertados,total}=await consultarOfertaLocal(banco,contexto.conversaId,a.termo,identidade);
    return respostaProduto(ofertados,total);
  }
  if(a.acao==="criar_pedido") {
    if(!a.itens.length||a.itens.some(i=>!contexto.produtos.some(p=>p.id===i.produtoId)))return "Consulte primeiro os produtos e escolha a apresentação desejada.";
    const pendente=contexto.pedidos.find(p=>["aguardando_confirmacao","aguardando_pagamento"].includes(p.status)&&(!a.pedidoId||p.id===a.pedidoId));
    if(a.pedidoId&&!pendente)return "Não encontrei esse pedido em andamento neste atendimento. Nossa equipe pode ajudar.";
    const id=await criarPedido(banco,sistema,{contatoId:contexto.contatoId,conversaId:contexto.conversaId,chave:`ia:${identidade}`,itens:a.itens},pendente?.id,ajustarQuantidade);
    const [p]=(await listarPedidos(banco,sistema,{id})).pedidos;
    if(selecao?.finalizar&&!selecao.continuar)return {mensagens:mensagensDoFechamento(contexto,p,historico)};
    return {mensagens:[resumoPedido(p),selecao?.continuar?perguntaAcrescimo:confirmarItens]};
  }
  if(!contexto.pedidos.some(p=>p.id===a.pedidoId))return "Não encontrei esse pedido neste atendimento. Nossa equipe pode ajudar.";
  if(a.acao==="reservar") {
    await reservarNoAtendimento(banco,a.pedidoId,identidade);
    return `Itens confirmados. ${conviteAcrescimos}`;
  }
  if(a.acao==="finalizar")return "Confira os itens e as quantidades antes de finalizar o pedido.";
  if(a.acao==="adicionar"||a.acao==="pagamento") {
    const pg=a.pagamento&&a.pagamento.forma!=="dinheiro"?{...a.pagamento,troco:"pendente" as const,valor:"0.00"}:a.pagamento;
    const total=await registrarEtapaPedido(banco,{id:a.pedidoId,conversaId:contexto.conversaId,chave:identidade,etapa:a.acao,...(a.acao==="pagamento"?{pagamento:pg}:{} )});
    if(a.acao==="adicionar")return perguntaAcrescimo;
    const entrega=contexto.pedidos.find(p=>p.id===a.pedidoId)??{};
    return encaminharSePronto(respostaPagamento(pg!,total,entrega).mensagens,entrega,podeColetarEntrega(pg??undefined,false));
  }
  const [p]=(await listarPedidos(banco,sistema,{id:a.pedidoId})).pedidos;
  if(p.status==="aguardando_pagamento"&&p.pagamento.forma==="pix"&&p.pagamento.estado==="pago") {
    return `O Pix já está registrado. Seu pedido está em andamento para entrega. Total: R$ ${p.total.replace(".",",")}.`;
  }
  return `Seu pedido está ${p.status.split("_").join(" ")}. Total: R$ ${p.total.replace(".",",")}.${p.status==="aguardando_pagamento"?" O pagamento será conferido pela equipe.":""}`;
}
function pedidoEmPagamento(contexto:ContextoFarmacia) {
  const pendentes=contexto.pedidos.filter(p=>p.status==="aguardando_pagamento"&&
    ["finalizar","pagamento","comprovante_pix","pix_conferido"].includes(p.etapa??""));
  return pendentes.length===1?pendentes[0]:undefined;
}

function correspondeProduto(produto:ContextoFarmacia["produtos"][number],termo:string,alternativos=false) {
  const nomes=alternativos?[produto.principio,produto.generico,...(produto.aliases?.split(/[,;\n]/)??[])]:[produto.nome];
  return nomes.some(nome=>nome&&[nome,`${nome} ${produto.concentracao}`,`${nome} ${produto.concentracao} ${produto.apresentacao}`]
    .some(descricao=>normalizarPedido(descricao)===termo));
}

function pedidoPago(pedido:ContextoFarmacia["pedidos"][number]) {
  return etapaPixPago(pedido.etapa)||["pagamento_confirmado","em_separacao"].includes(pedido.status);
}

function origemDaCompra(m:IncomingMessage) {
  return {identidade:m.identity,instante:m.timestamp};
}

function contextoDeEstoque(contexto:ContextoFarmacia,historico:Turn[],compra:CompraAssistida|null) {
  return compra&&(compra.oferta||compra.itens.length||compra.consultasPendentes?.length)
    ? {produtoIds:[],compraAssistida:true as const} : continuidadeDaConsulta(contexto,historico);
}

function respostaAssistida(resposta:RespostaCompraAssistida):RespostaGerada {
  if(resposta.encaminharEntrega)return {mensagens:resposta.mensagens,encaminharEntrega:true};
  const acompanharOferta=resposta.mensagens.length===1&&mensagemDeDisponibilidade(resposta.mensagens[0]);
  return {mensagens:resposta.mensagens,...(acompanharOferta?{acompanharOferta:true}:{})};
}

async function responderCompraNoAtendimento(banco:BancoSql,contexto:ContextoFarmacia,m:IncomingMessage,
  compra:CompraAssistida,texto:string,selecao:Selecao|undefined):Promise<RespostaGerada|null> {
  const decisao=decidirCompraAssistida(compra,texto,selecao);
  if(!decisao)return null;
  const candidatos=contexto.pedidos.filter(p=>p.status==="aguardando_confirmacao"||
    (p.status==="aguardando_pagamento"&&!p.pagamento&&!pedidoPago(p)));
  const trazerItensLocais=!compra.itens.length&&decisao.compra.itens.length>0&&candidatos.length===1;
  const local=trazerItensLocais?(await listarPedidos(banco,sistema,{id:candidatos[0].id})).pedidos[0]:undefined;
  const resultado=await atualizarCompraAssistida(banco,contexto.conversaId,origemDaCompra(m),atual=>{
    if(!atual||atual.fase==="encaminhada")return null;
    const proxima=decidirCompraAssistida(atual,texto,selecao);
    if(!proxima||!local||atual.itens.length||!proxima.compra.itens.length)return proxima;
    const itensLocais=local.itens.filter(i=>!proxima.compra.itens.some(p=>normalizarPedido(p.descricao)===normalizarPedido(i.descricao)));
    if(itensLocais.length+proxima.compra.itens.length>LIMITE_ITENS_COMPRA_ASSISTIDA||
      itensLocais.some(item=>item.descricao.length>256||item.quantidade>9_999)) {
      return {compra:atual,resposta:{mensagens:["Esse pedido precisa ser conferido pela equipe para reunir todos os itens."]}};
    }
    return decidirCompraAssistida({...atual,itens:itensLocais.map(i=>({descricao:i.descricao,quantidade:i.quantidade}))},texto,selecao)??proxima;
  });
  return resultado?respostaAssistida(resultado):null;
}

async function responderSelecao(banco:BancoSql,contexto:ContextoFarmacia,selecao:Selecao,historico:Turn[],identidade:string):Promise<RespostaGerada> {
  const consultar=():RespostaGerada=>({consultarEstoque:selecao.termo.slice(0,120),continuidade:continuidadeDaConsulta(contexto,historico)});
  const porNome=contexto.produtos.filter(p=>selecao.produtoId?p.id===selecao.produtoId:correspondeProduto(p,selecao.termo));
  const candidatos=porNome.length||selecao.produtoId?porNome:contexto.produtos.filter(p=>correspondeProduto(p,selecao.termo,true));
  if(!candidatos.length)return consultar();
  const abertos=contexto.pedidos.filter(p=>["aguardando_confirmacao","aguardando_pagamento","pagamento_confirmado","em_separacao"].includes(p.status));
  const vinculados=abertos.filter(p=>candidatos.some(item=>p.produtoIds?.includes(item.id)));
  if(vinculados.length>1)return "Encontrei esse produto em mais de um pedido. Qual pedido você quer consultar?";
  const vinculado=vinculados[0];
  if(vinculado&&(pedidoPago(vinculado)||selecao.quantidade===undefined)) {
    const [p]=(await listarPedidos(banco,sistema,{id:vinculado.id})).pedidos;
    if(!p)throw new ErroDeNegocio("Pedido indisponível.");
    if(p.status==="cancelado"||p.status==="concluido")return {mensagens:[resumoPedido(p),p.status==="cancelado"?"Esse pedido foi cancelado.":"Esse pedido já foi concluído."]};
    if(p.pagamento.estado==="pago")return comPerguntaEntrega([resumoPedido(p),"O pagamento já está registrado e seu pedido está em andamento para entrega."],vinculado);
    const seguinte=selecao.continuar?perguntaAcrescimo:p.status==="aguardando_confirmacao"?confirmarItens:"Seu pedido está em andamento.";
    return {mensagens:[resumoPedido(p),seguinte]};
  }
  const pendentes=abertos.filter(p=>!pedidoPago(p));
  const opcoes=vinculado&&!selecao.acrescentar?candidatos.filter(item=>vinculado.produtoIds?.includes(item.id)):candidatos;
  if(pendentes.length>1)return "Encontrei mais de um pedido em andamento. Qual deles você quer atualizar?";
  if(opcoes.length!==1)return "Qual apresentação você prefere? Pode me informar a concentração ou a embalagem.";
  const [produto]=opcoes;
  if(selecao.quantidade===undefined) {
    const atual=produto.sku&&(await consultarProdutos(banco,sistema,{termo:produto.sku,disponibilidade:"disponivel"})).produtos.find(p=>p.id===produto.id);
    const pergunta=selecao.continuar?`${perguntaQuantidade} ${perguntaAcrescimoPendente}`:perguntaQuantidade;
    return atual?{mensagens:[`Temos sim ${textoDaOferta(atual)}`,pergunta]}:consultar();
  }
  if(!selecao.quantidade)return "Informe uma quantidade maior que zero.";
  if(!pendentes.length&&abertos.some(pedidoPago))return "Seu pedido já está pago e segue para entrega. Fale com a farmácia para combinar um pedido separado.";
  return atenderIntencao(banco,contexto,{acao:"criar_pedido",pedidoId:pendentes[0]?.id??"",termo:"",itens:[{produtoId:produto.id,quantidade:selecao.quantidade}]},identidade,!selecao.acrescentar&&pendentes.length===1,selecao,historico);
}

const entregaRegistrada={mensagens:["Certo! Os dados de entrega já estão registrados e a equipe vai dar continuidade ao pedido."],encaminharEntrega:true as const};
const encerramentoSemAlteracao=/^(?:ok(?:[, ]+(?:obrigad[oa]|valeu))?|okay|certo|beleza|obrigad[oa]|valeu|tudo certo|so (?:isso|esse mesmo|essa mesma|quero esse mesmo|quero essa mesma)|nao(?:[, ]+(?:so isso|so esse mesmo|so essa mesma))?)$/;
const querIncluir=/^(?:(?:eu )?(?:quero|gostaria de|posso|pode) )?(?:adicionar|acrescentar|incluir)(?: (?:algo|outra coisa|mais alguma coisa|mais um item|mais um produto|outro produto|outro medicamento))?$/;
const confirmouItens=/^(?:sim|confirmo|pode confirmar|esta certo|isso mesmo|correto)(?:[, ]+(?:por favor|esta certo))?$/;

function encaminharSePronto(mensagens:string[],dados:DadosEntrega,pagamentoPronto:boolean):RespostaGerada {
  const resposta=respostaComEncaminhamentoSePronto(mensagens,dados,pagamentoPronto);
  return resposta.encaminharEntrega?{mensagens:resposta.mensagens,encaminharEntrega:true}:{mensagens:resposta.mensagens};
}

export async function responderComprovanteFarmacia(banco:BancoSql,instancia:string,m:IncomingMessage):Promise<RespostaGerada|null> {
  if(!m.midia)return null;
  const contexto=await contextoDaConversa(banco,instancia,m);
  const pedido=pedidoEmPagamento(contexto);
  if(!pedido||!etapaPixPago(pedido.etapa))return null;
  const comprovante=linhas(await banco.execute(sql`SELECT id FROM atendeia_pedidos_eventos WHERE pedido_id=${pedido.id}
    AND tipo='comprovante_pix' AND chave=${`fluxo:${m.identity}`} AND is_deleted=false`));
  const resposta=comPerguntaEntrega([comprovante.length?"Recebi o comprovante e registrei o Pix no pedido. Seu pedido segue em andamento para entrega.":"O Pix deste pedido já está registrado."],pedido);
  return encaminharSePronto(resposta.mensagens,pedido,true);
}

export function geradorFarmacia(banco:BancoSql,instancia:string,m:IncomingMessage,request=fetch) {
  return async(config:AgentConfig,historicoRecebido:Turn[],texto:string):Promise<RespostaGerada>=>{
    try {
      const textoNormal=normalizarPedido(texto);
      if(perguntouPreco(textoNormal))return {notificarPreco:true};
      const fecharCompra=pediuFecharCompra(textoNormal);
      const contexto=await contextoDaConversa(banco,instancia,m);
      const saudacao=/^(?:(?:oi+|ola)[,\s]+)?(?:bom dia|boa tarde|boa noite)$|^(?:oi+|ola)$/u;
      if(saudacao.test(textoNormal))return SAUDACAO_FARMACIA;
      if(perguntouHorarioDaFarmacia(textoNormal))return HORARIO_FARMACIA;
      const historico=historicoRecebido.filter(turno=>turno.role!=="assistant"||![HORARIO_FARMACIA,mensagemLembreteOferta].includes(turno.content));
      const anterior=await lerCompraAssistida(banco,contexto.conversaId);
      if(anterior) {
        const repetida=await lerRespostaCompraAssistida(banco,contexto.conversaId,origemDaCompra(m));
        if(repetida)return respostaAssistida(repetida);
      }
      const compra=anterior?.fase==="encaminhada"?null:anterior;
      const produtoPerguntadoAgora=produtoPerguntado(texto);
      const ultimaResposta=historico.findLast(t=>t.role==="assistant")?.content;
      const continuidade=contextoDeEstoque(contexto,historico,compra);
      const consultar=(termo:string):RespostaGerada=>({consultarEstoque:termo.slice(0,120),continuidade});
      const aceitouOutraConsulta=/^(?:sim(?:[, ]+(?:por favor|quero|gostaria))?|pode ser|quero|gostaria|(?:quero |gostaria de )?outr[oa] (?:produto|medicacao|medicamento|opcao))$/;
      if(aceitouOutraConsulta.test(textoNormal)&&convidouOutraConsulta(ultimaResposta)) {
        return "Qual medicamento ou produto você gostaria de consultar?";
      }
      const forma=formaMencionada(texto);
      const falaSemMarcador=limparMarcadoresDeAcrescimo(textoNormal);
      const escolhas=forma||produtoPerguntadoAgora?undefined:selecoesNaMesmaMensagem(textoNormal,contexto,historico);
      if(escolhas) {
        const termos=[...new Set(escolhas.map(escolha=>escolha.termo))];
        if(termos.length>limiteProdutosPorConsulta)return `Posso consultar até ${limiteProdutosPorConsulta} produtos por mensagem. Quais você quer consultar primeiro?`;
        if(termos.length>1)return {consultarEstoque:termos[0],termosAdicionais:termos.slice(1),continuidade};
        return consultar(termos[0]);
      }
      const nomeConhecido=contexto.produtos.some(produto=>correspondeProduto(produto,falaSemMarcador));
      const selecao=forma||encerramentoSemAlteracao.test(textoNormal)?undefined:selecaoDoCliente(textoNormal,contexto,historico)
        ?? (continuidade&&(nomeConhecido||falaSemMarcador!==textoNormal)&&!produtoPerguntadoAgora
          ?selecaoDoCliente(`quero ${falaSemMarcador}`,contexto,historico):undefined);
      const compraEmCurso=compra&&(compra.oferta||compra.itens.length||compra.consultasPendentes?.length||compra.fase!=="montando");
      if(compraEmCurso) {
        if(produtoPerguntadoAgora&&!formaMencionada(produtoPerguntadoAgora))return consultar(produtoPerguntadoAgora);
        const resposta=await responderCompraNoAtendimento(banco,contexto,m,compra,texto,selecao);
        if(resposta)return resposta;
        if(selecao&&compra.itens.length)return consultar(selecao.termo);
      }
      const ofertaLocal=ultimaOfertaLocal(contexto.produtos,historico);
      const mostrouOferta=exibiuOferta(ultimaResposta);
      if(mostrouOferta&&pediuAlgoMais(textoNormal))return perguntaAcrescimo;
      if(!produtoPerguntadoAgora&&!forma) {
        const escolha=escolherDaOfertaLocal(ofertaLocal,falaSemMarcador,selecao);
        if(typeof escolha==="string")return escolha;
        if(escolha)return responderSelecao(banco,contexto,escolha,historico,m.identity);
      }
      if(querIncluir.test(textoNormal))return perguntaAcrescimo;
      const pendentes=contexto.pedidos.filter(p=>["aguardando_confirmacao","aguardando_pagamento"].includes(p.status));
      const revisavel=pendentes.length===1&&pendentes[0].status==="aguardando_confirmacao"?pendentes[0]:undefined;
      const corrigir="Certo. Qual produto e quantidade você quer no pedido? Por exemplo: 1 dipirona.";
      const semAcrescimos=(ultimaResposta?.endsWith(conviteAcrescimos)||ultimaResposta?.endsWith(perguntaAcrescimo))&&
        (textoNormal==="nao"||respondeuSoIsso(textoNormal));
      const pedido=pedidoEmPagamento(contexto);
      const candidato=pendentes.length===1?pendentes[0]:undefined;
      const perguntaFinalFeita=ultimaResposta?.endsWith(confirmarFechamento);
      if(pedido?.etapa==="finalizar"&&perguntaFinalFeita&&(confirmouItens.test(textoNormal)||fecharCompra)&&
        linhas(await banco.execute(sql`SELECT id FROM atendeia_pedidos_eventos WHERE pedido_id=${pedido.id} AND tipo='finalizar'
          AND chave=${`fluxo:${m.identity}`} AND is_deleted=false`)).length)
        return {mensagens:["Pedido registrado, aguardando pagamento.",perguntaDoFechamento(pedido)]};
      const aRevisar=revisavel??(!pedido&&perguntaFinalFeita?candidato:undefined);
      if(aRevisar&&!semAcrescimos&&/^(?:nao|nao esta certo|nao confirmo|esta errado)$/.test(textoNormal)) {
        await registrarEtapaPedido(banco,{id:aRevisar.id,conversaId:contexto.conversaId,chave:m.identity,etapa:"revisar"});
        return corrigir;
      }
      if(mostrouOferta&&
        (confirmouItens.test(textoNormal)||fecharCompra||respondeuSoIsso(textoNormal))) {
        const oferecidos=pendentes.length?produtosDaOfertaLocal(contexto.produtos,ultimaResposta??""):continuidade?.produtoIds??[];
        if(oferecidos.length===1) {
          const produto=contexto.produtos.find(p=>p.id===oferecidos[0]);
          if(produto)return responderSelecao(banco,contexto,{termo:produto.nome,produtoId:produto.id,acrescentar:false},historico,m.identity);
        }
        if(oferecidos.length)return repetirOpcoesLocais(ofertaLocal);
      }
      if(!pedido&&candidato&&(forma||fecharCompra||semAcrescimos||
        (perguntaFinalFeita&&(confirmouItens.test(textoNormal)||respondeuSoIsso(textoNormal))))) {
        if(candidato.etapa==="revisar")return corrigir;
        const [atual]=(await listarPedidos(banco,sistema,{id:candidato.id})).pedidos;
        if(!atual||!["aguardando_confirmacao","aguardando_pagamento"].includes(atual.status))throw new ErroDeNegocio("Pedido indisponível.");
        if(forma||respondeuSoIsso(textoNormal)||!exibiuResumoParaFechar(ultimaResposta,atual))return {mensagens:mensagensDoFechamento(contexto,atual,historico)};
        await registrarEtapaPedido(banco,{id:atual.id,conversaId:contexto.conversaId,chave:m.identity,etapa:"finalizar",versaoConfirmada:atual.atualizadoEm});
        return {mensagens:["Pedido registrado, aguardando pagamento.",perguntaDoFechamento(candidato)]};
      }
      if(revisavel&&confirmouItens.test(textoNormal)&&ultimaResposta?.endsWith(confirmarItens))
        return atenderIntencao(banco,contexto,{acao:"reservar",pedidoId:revisavel.id,termo:"",itens:[]},m.identity);
      if(fecharCompra&&!pedido&&!candidato&&!compraEmCurso)return anterior?.fase==="encaminhada"
        ?"O pedido já está com a equipe da farmácia." : "Qual medicamento ou produto você quer incluir no pedido?";
      if(!pedido&&!selecao&&quantidadeCurtaDoPedido(textoNormal)?.finalizar)return "Qual produto você quer levar?";
      if(forma==="pix"&&!pedido)return respostaPixSemPedido();
      if(forma==="cartao"&&!pedido)return "O pagamento com cartão pode ser feito na entrega, com maquininha. A equipe pode confirmar essa opção no seu pedido.";
      if(candidato&&perguntaFinalFeita&&!selecao&&!produtoPerguntadoAgora&&!forma) {
        const opcionais=contexto.produtos.filter(p=>lembrouOpcao(ultimaResposta,p)&&correspondeProduto(p,textoNormal));
        if(opcionais.length===1)return responderSelecao(banco,contexto,{termo:opcionais[0].nome,produtoId:opcionais[0].id,acrescentar:false},historico,m.identity);
        if(opcionais.length>1)return "Qual apresentação você prefere? Pode me informar a concentração ou a embalagem.";
      }
      if(selecao)return await responderSelecao(banco,contexto,selecao,historico,m.identity);
      if(pedido) {
        const pg=pedido.etapa==="finalizar"?undefined:pagamentoSalvo(pedido.pagamento);
        const executarPagamento=(pagamento:unknown)=>atenderIntencao(banco,contexto,
          {acao:"pagamento",pedidoId:pedido.id,termo:"",itens:[],pagamento},m.identity);
        if(forma&&etapaPixPago(pedido.etapa)) {
          return encaminharSePronto(comPerguntaEntrega(["O Pix deste pedido já está registrado."],pedido).mensagens,pedido,true);
        }
        if(forma==="cartao"&&pg?.forma==="cartao") {
          return encaminharSePronto(comPerguntaEntrega(["O pagamento com cartão na entrega já está registrado. O entregador leva a maquininha."],pedido).mensagens,pedido,true);
        }
        if(forma) {
          try { return await executarPagamento({forma}); }
          catch(erro) {
            if(forma==="pix"&&erro instanceof ErroDeNegocio&&!(erro instanceof ReservaDoPedidoInvalida))return respostaPixSemPedido();
            throw erro;
          }
        }
        if(pg?.forma==="dinheiro"&&pedido.etapa==="pagamento") {
          if(pg.valor==="0.00"&&pg.troco!=="nao") {
            if(/^(?:sim(?:[, ]+(?:preciso|por favor))?|preciso|vou precisar)[\s!.]*$/iu.test(texto.trim()))return await executarPagamento({forma:"dinheiro",troco:"sim"});
            if(/^(?:n[aã]o|sem troco|n[aã]o preciso)[\s!.]*$/iu.test(texto.trim()))return await executarPagamento({forma:"dinheiro",troco:"nao"});
          }
          const valor=valorParaTroco(texto);
          if(pg.troco!=="nao"&&valor)return await executarPagamento({forma:"dinheiro",troco:"sim",valor});
        }
        const pagamentoPronto=podeColetarEntrega(pg,etapaPixPago(pedido.etapa));
        if(fecharCompra&&(!pedido.temEndereco||!pedido.temDestinatario||!pg))return perguntaDoFechamento(pedido);
        if(fecharCompra&&pg?.forma==="pix"&&!pagamentoPronto)return "Envie o comprovante por aqui para registrar o Pix no pedido.";
        if(pedido.temEndereco&&pedido.temDestinatario&&encerramentoSemAlteracao.test(textoNormal)) {
          if(pagamentoPronto)return entregaRegistrada;
          if(!pg)return perguntaPagamento;
        }
        if(enderecoInformado(texto)) {
          await registrarEtapaPedido(banco,{id:pedido.id,conversaId:contexto.conversaId,chave:m.identity,etapa:"endereco_entrega",endereco:texto});
          if(pedido.temDestinatario&&!pg)return {mensagens:["Endereço registrado.",perguntaPagamento]};
          return comPerguntaEntrega(["Endereço registrado."],{...pedido,temEndereco:true});
        }
        if(pedido.temEndereco&&(!pedido.temDestinatario||pedido.destinatarioNestaMensagem)) {
          const destinatario=ultimaResposta?.includes(perguntaDestinatario)||pedido.destinatarioNestaMensagem
            ?destinatarioInformado(texto):undefined;
          if(destinatario) {
            await registrarEtapaPedido(banco,{id:pedido.id,conversaId:contexto.conversaId,chave:m.identity,etapa:"destinatario_entrega",destinatario});
            const dados={...pedido,temDestinatario:true};
            const mensagens=["Nome de quem vai receber registrado."];
            if(!pg)mensagens.push(perguntaPagamento);
            else if(!pagamentoPronto&&pg.forma==="pix")mensagens.push("Quando concluir o Pix, envie o comprovante por aqui.");
            else if(!pagamentoPronto&&pg.forma==="dinheiro")mensagens.push(pg.troco==="sim"?"Para qual valor você precisa de troco?":"Você vai precisar de troco?");
            return encaminharSePronto(mensagens,dados,pagamentoPronto);
          }
          if(/^.{1,6}$/u.test(texto.trim()))return perguntaDestinatario;
        }
        if(!pedido.temEndereco&&(/^.{1,6}$|\b(?:rua|avenida|bairro|cep|endere[cç]o)\b/iu.test(texto.trim())))return perguntaEndereco;
        if(pg?.forma==="pix"&&pedido.etapa==="pagamento"&&/^(?:j[aá]\s+)?(?:paguei|fiz o pix|pagamento (?:feito|conclu[ií]do))[\s!.]*$/iu.test(texto.trim())) {
          return "Envie o comprovante por aqui para registrar o Pix no pedido.";
        }
      }
      const consultaCurta=continuidade&&(mostrouOferta||convidouOutraConsulta(ultimaResposta))?produtoDaConsultaCurta(textoNormal,texto):undefined;
      const intencao=await interpretarIntencao(config,historicoRecebido,texto,contexto,request).catch((erro:unknown)=>{
        if(!consultaCurta)throw erro;
        return intencaoSchema.parse({acao:"buscar",termo:consultaCurta,pedidoId:"",itens:[]});
      });
      if(intencao.acao==="fora_escopo") {
        const jaAtendido=historicoRecebido.some(turno=>turno.role==="assistant");
        return {foraEscopo:true,...(!jaAtendido&&{recepcao:SAUDACAO_FARMACIA})};
      }
      if(pedido?.temEndereco&&pedido.temDestinatario&&intencao.acao==="pagamento") {
        return podeColetarEntrega(pagamentoSalvo(pedido.pagamento),etapaPixPago(pedido.etapa))?entregaRegistrada:perguntaPagamento;
      }
      if(pedido&&(intencao.acao==="adicionar"||intencao.acao==="finalizar")) {
        if(/^(?:(?:eu )?(?:quero|gostaria de|posso) )?(?:adicionar|acrescentar|incluir)(?: (?:algo|mais alguma coisa|mais um item))?$/.test(textoNormal)) {
          return perguntaAcrescimo;
        }
        if(pedido.temEndereco&&pedido.temDestinatario&&podeColetarEntrega(pagamentoSalvo(pedido.pagamento),etapaPixPago(pedido.etapa)))return entregaRegistrada;
        return "O pedido continua registrado. Você quer alterar algum item ou conferir o andamento?";
      }
      if(produtoPerguntadoAgora&&(intencao.acao==="buscar"||intencao.acao==="criar_pedido"||intencao.acao==="saudacao"))return consultar(produtoPerguntadoAgora);
      if(consultaCurta&&(intencao.acao==="buscar"||intencao.acao==="criar_pedido"))return consultar(consultaCurta);
      if(intencao.acao==="criar_pedido") {
        if(/^[\p{L}\p{N} .-]{2,60}$/u.test(textoNormal)&&!/\b(?:quero|pedido|acrescentar|adicione|coloque|corrigir|confirmar)\b/.test(textoNormal))return consultar(texto);
        return "Para incluir ou corrigir um item, informe o nome e a quantidade. Por exemplo: 1 dipirona.";
      }
      if(intencao.acao==="reservar")return corrigir;
      if(intencao.acao==="pagamento"&&!pedido)return "Confira os itens e as quantidades antes de escolher a forma de pagamento.";
      if(intencao.acao==="buscar") {
        const termo=intencao.termo.trim();
        if(termo.length>=2)return consultar(termo);
      }
      if(intencao.acao==="humano"&&config.atendimento?.transferHuman===false)return "Essa solicitação precisa da avaliação da equipe da farmácia. O encaminhamento automático está indisponível neste canal; procure o atendimento da farmácia para continuar.";
      return await atenderIntencao(banco,contexto,intencao,m.identity);
    }catch(e){
      if(e instanceof ReservaDoPedidoInvalida)return e.message;
      if(e instanceof ErroDeNegocio)return `${e.message} Nossa equipe pode ajudar a concluir o atendimento.`;
      return "Não consegui consultar o sistema agora. Não posso confirmar preço, disponibilidade ou pedido. Tente novamente ou solicite atendimento humano.";
    }
  };
}

function normalizarPedido(texto:string) {
  return texto.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().trim().replace(/[?!.]+$/g,"").replace(/\s+/g," ");
}

const codigoNoFimDaPergunta=/(?:^|\s)(?:c[oó]digo(?:\s+de\s+barras)?|ean|sku|plu)(?:\s*:\s*|\s+)([\p{L}\p{N}_.-]{1,60})$/iu;

function limparPerguntaDeEstoque(texto:string) {
  return limparMarcadoresDeAcrescimo(texto.trim().replace(/^(?:(?:oi|ol[aá]|bom\s+dia|boa\s+(?:tarde|noite))[\s,.:!]+)+/iu,"")
    .replace(/[?!.]+$/g,"").replace(/(?:,\s*|\s+)por favor$/iu,"")
    .replace(/(?:\s+(?:(?:em|no) estoque|dispon[ií]vel|hoje|a[ií]))+$/iu,""));
}

function produtoDaConsultaCurta(normalizado:string,texto:string) {
  const operacao=/^e (?:tambem )?(?:atendimento|cancelamento|descontos?|devolucao|endereco|entrega|estoque|frete|garantia|horarios?|motoboy|pagamento|parcelamento|posologia|precos?|prescricao|receitas?|reembolso|retirada|trocas?|validade)$/u;
  if(operacao.test(normalizado))return undefined;
  return /^e(?:\s+tamb[eé]m)?\s+(\p{L}{5,38})\s*\?+$/iu.exec(texto.trim())?.[1];
}

function produtoPerguntado(texto:string) {
  const pergunta=/^(?:(?:eu\s+quero\s*[,.:]\s*|e(?:\s+tamb[eé]m)?\s*[,.:]?\s+))?(?:voc[eê]s?\s+)?(?:t[eê]m(?:\s+dispon[ií]vel)?|h[aá]|consultar)\s+(.+)$/iu
    .exec(limparPerguntaDeEstoque(texto));
  const termo=pergunta?.[1].trim();
  if(!termo||termo.length<2||termo.length>120)return undefined;
  const codigo=codigoNoFimDaPergunta.exec(termo);
  if(codigo)return codigo[1];
  const produto=termo.replace(/^(?:o|a|os|as)\s+/iu, "");
  if(produto.length<2||/^(?:como|algum(?:a)?|rem[eé]dios?|medicamentos?|produtos?|c[oó]digo|ean|sku|plu)\b|\b(?:para|pra|ou)\b/iu.test(produto))return undefined;
  return produto;
}

export function consultaEstoqueFarmacia(banco:BancoSql,instancia:string,m:IncomingMessage,consultarExterno=consultarEstoqueTekFarma) {
  return async(termo:string,continuidade?:ContinuidadeEstoque,termosAdicionais?:string[]):Promise<RespostaGerada>=>{
    const contexto=await contextoDaConversa(banco,instancia,m);
    if(termosAdicionais?.length)return consultarProdutosDaLista(banco,contexto.conversaId,origemDaCompra(m),[termo,...termosAdicionais],consultarExterno,continuidade);
    const somenteExata=codigoNoFimDaPergunta.test(limparPerguntaDeEstoque(m.text));
    const variante=!somenteExata&&/^neozaldina$/iu.test(termo.trim())?"Nezaldina":undefined;
    const local=await consultarOfertaLocal(banco,contexto.conversaId,termo,m.identity);
    const {ofertados,total}=local.ofertados.length||!variante?local:await consultarOfertaLocal(banco,contexto.conversaId,variante,m.identity);
    const guardarOferta=async(opcoes:string[],mensagens:string[],somenteCompraEmCurso=false)=>{
      const resultado=await atualizarCompraAssistida(banco,contexto.conversaId,origemDaCompra(m),atual=>{
        const ativa=atual?.fase==="encaminhada"?null:atual;
        if(somenteCompraEmCurso&&!ativa)return null;
        const oferta=opcoes.length&&(!somenteCompraEmCurso||ativa?.itens.length)?{termo,opcoes}:undefined;
        return {compra:registrarConsultaAssistida(ativa??{fase:"montando",itens:[]},oferta,opcoes.length?undefined:termo),resposta:{mensagens}};
      });
      return resultado?respostaAssistida(resultado):null;
    };
    if(ofertados.length) {
      const resposta=respostaProduto(ofertados,total);
      if(continuidade?.compraAssistida&&typeof resposta!=="string"&&"mensagens" in resposta) {
        const opcoes=ofertados.map(p=>descricaoComercial(p));
        return await guardarOferta(opcoes,resposta.mensagens,true)??resposta;
      }
      return resposta;
    }
    const literal=await consultarExterno(termo,{somenteExata});
    const externa=literal==="indisponivel"&&variante?await consultarExterno(variante,{somenteExata}):literal;
    if(typeof externa==="object") {
      const opcoes=descricoesDaOfertaTekFarma(externa.produtos);
      const mensagens=responderDisponibilidadeTekFarma(externa.produtos,externa.temMais,externa.nomeEncontrado);
      if(opcoes.length) return await guardarOferta(opcoes,mensagens)??{mensagens:["Não consegui retomar essa consulta. Pode me dizer qual produto você quer consultar?"]};
    }
    const faltaConfirmada=externa==="desativada"||externa==="indisponivel";
    if(!faltaConfirmada&&!continuidade)return {mensagens:[],transferirEstoque:true,motivoEstoque:"estoque_tekfarma"};
    const mensagens=faltaConfirmada?mensagensDeFaltaConfirmada(somenteExata?undefined:variante??termo)
      :["Não consegui confirmar a disponibilidade desse produto.",perguntaOutraOpcao];
    return continuidade?.compraAssistida?await guardarOferta([],mensagens,true)??{mensagens}:{mensagens};
  };
}
