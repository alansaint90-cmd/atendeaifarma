import { sql } from "drizzle-orm";
import { z } from "zod";
import { linhas, type BancoSql, type TransacaoSql } from "../db/porta";
import { ErroDeNegocio } from "../acao";
import { autorizar, evento, travarEstoque } from "./comum";
import { reservaCobreItens, reservarItens } from "./transacoes";
import type { PedidoInterno } from "./pedidos";

export const pagamentoSchema=z.strictObject({forma:z.enum(["pix","dinheiro","cartao"]),troco:z.enum(["pendente","nao","sim"]).default("pendente"),valor:z.string().regex(/^\d{1,9}\.\d{2}$/).default("0.00")});
export type Pagamento=z.infer<typeof pagamentoSchema>;
const nomeDestinatarioSchema=z.string().trim().min(2).max(100).regex(/^[\p{L}\p{M}]+(?:[ '’\-][\p{L}\p{M}]+){0,9}$/u);
const registroSchema=z.strictObject({id:z.uuid(),conversaId:z.uuid(),chave:z.string().min(8).max(220),etapa:z.enum(["adicionar","finalizar","pagamento","endereco_entrega","destinatario_entrega","revisar"]),pagamento:pagamentoSchema.optional(),endereco:z.string().trim().min(8).max(500).optional(),destinatario:nomeDestinatarioSchema.optional(),versaoConfirmada:z.iso.datetime({offset:true}).optional()});
export const perguntaEndereco = `Para o endereço de entrega, envie:
- Rua
- Número
- Bairro
- Complemento, se houver

Observação: envie nessa ordem.`;
export const perguntaDestinatario = "Qual é o nome de quem vai receber o remédio?";

export interface DadosEntrega { temEndereco?:boolean; temDestinatario?:boolean }
// Renovar a reserva do mesmo carrinho não desfaz a finalização dos itens.
export const marcosFinalizacao = sql`tipo IN ('finalizar','itens_acrescentados','itens_corrigidos','revisar')`;
export const tiposFluxoPagamento = sql`${marcosFinalizacao} OR tipo IN ('pagamento','comprovante_pix','pix_conferido')`;

export interface EstadoPagamento {
  forma: Pagamento["forma"] | null;
  estado: "pendente" | "na_entrega" | "pago" | "cancelado";
}

export function etapaPixPago(tipo?:string) {
  return tipo==="comprovante_pix"||tipo==="pix_conferido";
}

export function estadoPagamento(status:string, confirmado:boolean, eventos:readonly {tipo:string;detalhe:string}[]):EstadoPagamento {
  let forma:EstadoPagamento["forma"]=null;
  let estado:EstadoPagamento["estado"]="pendente";
  for(const {tipo,detalhe} of eventos) {
    if(["finalizar","itens_acrescentados","itens_corrigidos","revisar"].includes(tipo)) {
      forma=null;
      estado="pendente";
    } else if(tipo==="pagamento") {
      forma=pagamentoSalvo(detalhe)?.forma??null;
      estado=forma==="cartao"||forma==="dinheiro"?"na_entrega":"pendente";
    } else if(forma==="pix"&&etapaPixPago(tipo)) estado="pago";
  }
  if(status==="cancelado")estado="cancelado";
  else if(confirmado)estado="pago";
  return {forma,estado};
}

async function atualizarVersaoPagamento(tx:TransacaoSql,id:string,autor:string) {
  await tx.execute(sql`UPDATE atendeia_pedidos SET updated_at=greatest(clock_timestamp(),updated_at+interval '1 millisecond'),modified_by=${autor}
    WHERE id=${id} AND is_deleted=false`);
}

export async function ultimaEtapaPagamento(tx:TransacaoSql,id:string) {
  const [etapa]=linhas<{tipo:string;detalhe:string}>(await tx.execute(sql`SELECT tipo,detalhe FROM atendeia_pedidos_eventos
    WHERE pedido_id=${id} AND is_deleted=false AND (${tiposFluxoPagamento}) ORDER BY created_at DESC,id DESC LIMIT 1`));
  return etapa;
}

/** Chamada dentro do recebimento autenticado, com a trava de estoque já obtida. */
export async function registrarComprovanteRecebido(tx:TransacaoSql,conversaId:string,instante:string,identidade:string) {
  const candidatos=linhas<{id:string;tipo:string;detalhe:string;enviadoDepois:boolean}>(await tx.execute(sql`
    SELECT p.id,etapa.tipo,etapa.detalhe,date_trunc('second',etapa.created_at)<=${instante}::timestamptz "enviadoDepois"
    FROM atendeia_pedidos p JOIN LATERAL (SELECT tipo,detalhe,created_at FROM atendeia_pedidos_eventos
      WHERE pedido_id=p.id AND is_deleted=false AND (${tiposFluxoPagamento})
      ORDER BY created_at DESC,id DESC LIMIT 1) etapa ON true
    WHERE p.conversa_id=${conversaId} AND p.is_deleted=false AND p.status='aguardando_pagamento'
      AND etapa.tipo IN ('pagamento','comprovante_pix','pix_conferido') LIMIT 2`));
  const [pedido]=candidatos;
  if(candidatos.length!==1||pedido.tipo!=="pagamento"||!pedido.enviadoDepois||pagamentoSalvo(pedido.detalhe)?.forma!=="pix")return false;
  const autor=await autorizar(tx,{sistema:true},"operador",true);
  await evento(tx,autor,pedido.id,"comprovante_pix","Pix registrado como pago pelo comprovante recebido no WhatsApp.",`fluxo:${identidade}`);
  await atualizarVersaoPagamento(tx,pedido.id,autor);
  return true;
}

export class ReservaDoPedidoInvalida extends ErroDeNegocio {
  constructor() {
    super("A reserva do seu pedido não está mais válida. A equipe precisa reconfirmar a disponibilidade antes de continuar.");
  }
}

export function comPerguntaEntrega(mensagens:string[],dados:DadosEntrega) {
  const pergunta=dados.temEndereco?(dados.temDestinatario?undefined:perguntaDestinatario):perguntaEndereco;
  return {mensagens:pergunta?[...mensagens,pergunta]:mensagens};
}

export function podeColetarEntrega(pg:Pagamento|undefined,comprovante:boolean) {
  return comprovante||pg?.forma==="cartao"||(pg?.forma==="dinheiro"&&(pg.troco==="nao"||(pg.troco==="sim"&&pg.valor!=="0.00")));
}

export function respostaComEncaminhamentoSePronto(
  mensagens: string[],
  entrega: DadosEntrega,
  pagamentoPronto: boolean,
): { mensagens: string[]; encaminharEntrega?: true } {
  if (!entrega.temEndereco || !entrega.temDestinatario || !pagamentoPronto) return { mensagens };

  const aviso = "Certo! Os dados de entrega já estão registrados e a equipe vai dar continuidade ao pedido.";
  const comAviso = mensagens.length < 3
    ? [...mensagens, aviso]
    : [...mensagens.slice(0, 2), [...mensagens.slice(2), aviso].join("\n\n")];
  return { mensagens: comAviso, encaminharEntrega: true };
}

const iniciosQueNaoSaoNomes=new Set(["ainda","bem","boa","bom","cade","cartao","como","dinheiro","endereco","entrega","eu","isso","ja","manda","me","meu","minha","nao","obrigado","obrigada","ok","ola","oi","onde","paguei","pagar","pix","pode","preciso","qual","quando","quem","quero","sim","ta","tem","troco","tudo","valor","vou"]);
export function destinatarioInformado(texto:string) {
  const resposta=texto.trim().replace(/^(?:(?:quem vai receber é|vai receber|a entrega é para|o nome é|meu nome é|me chamo|sou)\s+|(?:nome|destinat[aá]rio):\s*)/iu,"").replace(/[.!]+$/u,"").trim().replace(/ +/g," ");
  const inicio=resposta.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().split(" ")[0];
  if(iniciosQueNaoSaoNomes.has(inicio))return undefined;
  return nomeDestinatarioSchema.safeParse(resposta).data;
}

/** Preferência comercial no histórico; nunca comprova pagamento ou baixa estoque. */
export async function registrarEtapaPedido(banco:BancoSql,entrada:unknown) {
  const v=registroSchema.parse(entrada);
  return banco.transaction(async tx=>{
    await travarEstoque(tx);const autor=await autorizar(tx,{sistema:true},"operador",true);
    const [p]=linhas<PedidoInterno&{versao:string}>(await tx.execute(sql`SELECT id,status,total::text,contato_id,conversa_id,confirmado_em,conferido_por,
      to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') versao
      FROM atendeia_pedidos WHERE id=${v.id} AND conversa_id=${v.conversaId} AND is_deleted=false FOR UPDATE`));
    const fechamentoComResumo=v.etapa==="finalizar"&&v.versaoConfirmada;
    const permitePendente=v.etapa==="revisar"||fechamentoComResumo;
    if(!p||(p.status!=="aguardando_pagamento"&&(!permitePendente||p.status!=="aguardando_confirmacao")))throw new ErroDeNegocio("Confirme primeiro os itens do pedido.");
    const chave=`fluxo:${v.chave}`;
    const [repetido]=linhas<{tipo:string;detalhe:string}>(await tx.execute(sql`SELECT tipo,detalhe FROM atendeia_pedidos_eventos WHERE pedido_id=${v.id} AND chave=${chave} AND is_deleted=false`));
    const detalhe=v.etapa==="pagamento"?JSON.stringify(pagamentoSchema.parse(v.pagamento))
      :v.etapa==="endereco_entrega"?registroSchema.shape.endereco.unwrap().parse(v.endereco)
      :v.etapa==="destinatario_entrega"?nomeDestinatarioSchema.parse(v.destinatario)
      :v.etapa==="revisar"?"Cliente recusou o resumo e deseja corrigir o pedido."
      :v.etapa==="adicionar"?"Cliente deseja acrescentar produtos.":"Itens concluídos; aguardando escolha do pagamento.";
    if(repetido){if(repetido.tipo!==v.etapa||repetido.detalhe!==detalhe)throw new ErroDeNegocio("Operação já utilizada com outros dados.");return p.total;}
    const ultimo=await ultimaEtapaPagamento(tx,v.id);
    if(v.etapa==="revisar"&&p.status==="aguardando_pagamento"&&
      (ultimo?.tipo==="finalizar"||ultimo?.tipo==="pagamento"||etapaPixPago(ultimo?.tipo)))throw new ErroDeNegocio("Este pedido já está em andamento. A equipe pode ajudar a corrigir os itens.");
    if((v.etapa==="adicionar"||v.etapa==="finalizar"||v.etapa==="pagamento")&&etapaPixPago(ultimo?.tipo))throw new ErroDeNegocio("O Pix deste pedido já está registrado como pago. Fale com a farmácia para solicitar alterações.");
    if(fechamentoComResumo) {
      if(p.versao!==v.versaoConfirmada)throw new ErroDeNegocio("Os itens do pedido mudaram. Peça o resumo atualizado antes de confirmar.");
      if(ultimo?.tipo==="revisar")throw new ErroDeNegocio("Informe quais itens ou quantidades deseja corrigir antes de confirmar.");
      if(p.status==="aguardando_confirmacao") {
        await reservarItens(tx,p,autor);
        await evento(tx,autor,v.id,"reservar","Itens e quantidades confirmados no WhatsApp.",`reserva_finalizacao:${v.chave}`);
      }
    }
    if((v.etapa==="finalizar"||v.etapa==="pagamento")&&!await reservaCobreItens(tx,v.id))throw new ReservaDoPedidoInvalida();
    if(v.etapa==="pagamento") {
      const [finalizado]=linhas<{tipo:string}>(await tx.execute(sql`SELECT tipo FROM atendeia_pedidos_eventos WHERE pedido_id=${v.id} AND ${marcosFinalizacao} AND is_deleted=false ORDER BY created_at DESC,id DESC LIMIT 1`));
      if(finalizado?.tipo!=="finalizar")throw new ErroDeNegocio("Conclua a escolha dos itens antes do pagamento.");
      const pg=pagamentoSchema.parse(v.pagamento);
      if(pg.forma!=="dinheiro"&&(pg.troco!=="pendente"||pg.valor!=="0.00"))throw new ErroDeNegocio("Troco só se aplica ao pagamento em dinheiro.");
      if(pg.troco!=="sim"&&pg.valor!=="0.00")throw new ErroDeNegocio("Informe o valor somente quando precisar de troco.");
      if(pg.troco==="sim"&&pg.valor!=="0.00"&&BigInt(pg.valor.replace(".",""))<BigInt(p.total.replace(".","")))throw new ErroDeNegocio("O valor para troco precisa cobrir o total do pedido.");
    }
    if(v.etapa==="endereco_entrega"||v.etapa==="destinatario_entrega") {
      const permitido=ultimo?.tipo==="finalizar"||ultimo?.tipo==="pagamento"||etapaPixPago(ultimo?.tipo);
      if(!permitido)throw new ErroDeNegocio("Conclua a etapa atual do pedido antes de registrar a entrega.");
      if(v.etapa==="destinatario_entrega") {
        const endereco=linhas(await tx.execute(sql`SELECT id FROM atendeia_pedidos_eventos WHERE pedido_id=${v.id}
          AND tipo='endereco_entrega' AND is_deleted=false LIMIT 1`));
        if(!endereco.length)throw new ErroDeNegocio("Informe primeiro o endereço da entrega.");
      }
    }
    await evento(tx,autor,v.id,v.etapa,detalhe,chave);
    await atualizarVersaoPagamento(tx,v.id,autor);
    return p.total;
  });
}

export function pagamentoSalvo(detalhe?:string|null) {
  try { return pagamentoSchema.safeParse(JSON.parse(detalhe ?? "null")).data; }
  catch { return undefined; }
}

const pedidoDeChavePix = /^(?:(?:kd|cade|qual(?: e)?|(?:(?:voce|voces) )?(?:podem? )?(?:me )?(?:mand(?:e|a|ar)|envi(?:e|a|ar)|pass(?:e|a|ar)|inform(?:e|a|ar)))\s+)?(?:a\s+)?chave\s+(?:(?:d[oe])\s+)?pix(?:[, ]+por favor)?[\s?!.:;]*$/;

function normalizarMensagemPagamento(texto: string) {
  return texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim().replace(/\s+/gu, " ");
}

export function pediuChavePix(texto: string) {
  return pedidoDeChavePix.test(normalizarMensagemPagamento(texto));
}

export function formaMencionada(texto:string):Pagamento["forma"]|undefined {
  const normalizado=normalizarMensagemPagamento(texto);
  if(pedidoDeChavePix.test(normalizado))return "pix";
  const maquininha=/^(?:(?:(?:voces?|o entregador|o motoboy)\s+)?(?:pode\s+)?(?:traz(?:er|em)?|leva(?:r|m)?|manda(?:r)?|envia(?:r)?)\s+(?:a\s+|uma\s+)?|(?:quero|preciso de|tem)\s+(?:a\s+|uma\s+)?)?maquininha(?:\s+(?:de cartao|na entrega))?(?:[, ]+por favor)?[\s?!.]*$/;
  if(maquininha.test(normalizado))return "cartao";
  const pedido=/^(?:(?:quero|vou|prefiro|posso|pode ser|gostaria de)\s+(?:pagar\s+)?)?(?:(?:no|na|em|por|com|via)\s+)?(pix|dinheiro|cartao)(?:\s+(?:por favor|na entrega|de credito|de debito))?[\s?!.]*$/.exec(normalizado);
  return z.enum(["pix","dinheiro","cartao"]).safeParse(pedido?.[1]).data;
}

export function enderecoInformado(texto:string) {
  const endereco=texto.trim();
  if(endereco.length<8||endereco.length>500)return false;
  const campos=endereco.split(/\r?\n/u).map(linha=>linha.trim()).filter(Boolean);
  if(campos.length===3||campos.length===4) {
    const [rua,numero,bairro]=campos;
    const campoNumero=/^(?:n[uú]mero\s*:\s*)?(?:\d+[\p{L}]?|s\s*\/?\s*n)$/iu;
    if(/\p{L}/u.test(rua)&&campoNumero.test(numero)&&/\p{L}/u.test(bairro))return true;
  }
  const temLogradouro=/\b(?:rua|avenida|av\.?|travessa|alameda|estrada|rodovia|ladeira|pra[cç]a|quadra)\s+\S/iu.test(endereco);
  return temLogradouro&&/\d|\bs\/?n\b/iu.test(endereco);
}

export function valorParaTroco(texto:string) {
  const valor=/^(?:(?:troco\s+)?(?:pra|para)\s+)?(?:r\$\s*)?(\d{1,9})(?:[,.](\d{2}))?(?:\s+reais)?[\s!.]*$/iu.exec(texto.trim());
  return valor ? `${valor[1]}.${valor[2]??"00"}` : undefined;
}

const chaveDemonstracao = "Segue a chave Pix de demonstração. Chave fictícia: 99999999. Não faça transferência.";
const comprovanteDemonstracao = "Quando concluir a simulação, me envie o comprovante de teste para a gente finalizar o pedido e simular o envio para entrega.";
const formatoChaveCnpj = /^(?:[a-z0-9]{12}\d{2}|[a-z0-9]{2}\.[a-z0-9]{3}\.[a-z0-9]{3}\/[a-z0-9]{4}-\d{2})$/iu;

export function respostaChavePix() {
  const chave = process.env.FARMACIA_PIX_CHAVE?.trim();
  const recebedor = process.env.FARMACIA_PIX_RECEBEDOR?.trim();
  if (!chave || !recebedor || !formatoChaveCnpj.test(chave)) return;

  const cnpj = chave.replace(/[./-]/gu, "").toUpperCase()
    .replace(/^(.{2})(.{3})(.{3})(.{4})(.{2})$/u, "$1.$2.$3/$4-$5");
  return { mensagens: [cnpj, "CNPJ", recebedor] };
}

export function respostaPixSemPedido():{mensagens:string[]} {
  const aviso="Confirme os itens com a equipe para receber os dados de pagamento deste pedido.";
  return {mensagens:process.env.FARMACIA_PIX_CHAVE?.trim()?[aviso]:[chaveDemonstracao,comprovanteDemonstracao]};
}

export function respostaPagamento(pg:Pagamento,total:string,entrega:DadosEntrega={}):{mensagens:string[]} {
  if(pg.forma==="pix") {
    const chave=process.env.FARMACIA_PIX_CHAVE?.trim();
    const recebedor=process.env.FARMACIA_PIX_RECEBEDOR?.trim();
    const valor=`R$ ${total.replace(".",",")}`;
    if(!chave)return {mensagens:[
      chaveDemonstracao,
      `Valor simulado do pedido: ${valor}. Aguardando pagamento simulado.`,
      comprovanteDemonstracao,
    ]};
    const cnpj = formatoChaveCnpj.test(chave);
    const identificacao = [cnpj ? "Tipo de chave: CNPJ" : "", recebedor ? `Recebedor: ${recebedor}` : ""].filter(Boolean);
    const comprovante = "Quando concluir o pagamento, envie o comprovante aqui para registrar o Pix no pedido.";
    return {mensagens:[
      cnpj ? chave.replace(/[./-]/g, "").toUpperCase() : chave,
      `Pagamento por Pix registrado. Valor do pedido: ${valor}. Aguardando pagamento.`,
      identificacao.length ? `${identificacao.join("\n")}\n\n${comprovante}` : comprovante,
    ]};
  }
  if(pg.forma==="cartao")return comPerguntaEntrega(["O entregador levará a maquininha para você passar o cartão na hora da entrega.","Seu pedido está sendo preparado."],entrega);
  if(pg.troco==="pendente")return {mensagens:["O pagamento em dinheiro será feito na entrega. Você vai precisar de troco?"]};
  if(pg.troco==="sim"&&pg.valor==="0.00")return {mensagens:["Vai precisar de troco para qual valor?"]};
  return comPerguntaEntrega([pg.troco==="nao"?"Pagamento em dinheiro na entrega, sem troco, registrado no pedido.":`Troco para R$ ${pg.valor.replace(".",",")} registrado para a equipe.`],entrega);
}

export function descreverPagamento(detalhe:string):string {
  try {
    const p=pagamentoSchema.parse(JSON.parse(detalhe));
    return p.forma==="pix"?"Pix · aguardando comprovante":p.forma==="cartao"?"Cartão na entrega · levar maquininha":`Dinheiro na entrega · ${p.troco==="nao"?"sem troco":p.troco==="sim"&&p.valor!=="0.00"?`troco para R$ ${p.valor.replace(".",",")}`:"troco a informar"}`;
  }catch{return "Preferência de pagamento indisponível.";}
}
