import {
  destinatarioInformado, enderecoInformado, formaMencionada, perguntaDestinatario, perguntaEndereco,
} from "../pagamento";
import {
  LIMITE_ITENS_COMPRA_ASSISTIDA, LIMITE_QUANTIDADE_COMPRA_ASSISTIDA, type CompraAssistida,
} from "./repositorio";
import { pediuAlgoMais, perguntaAcrescimoPendente, quantidadeCurtaDoPedido, respondeuSoIsso, separarPedidoComAcrescimo } from "../fala-pedido";
import { chaveDaApresentacao, correspondeApresentacao, indiceDaApresentacao, perguntaApresentacao } from "../escolha-apresentacao";

type Selecao = { termo: string; quantidade?: number; acrescentar: boolean };
type OpcoesDaSelecao = { acrescentar?: boolean; finalizar?: boolean; adicionarDepois?: true };
type Decisao = { compra: CompraAssistida; resposta: { mensagens: string[]; encaminharEntrega?: true } };

const perguntaQuantidade = "Quantas embalagens você deseja?";
const perguntaAcrescimo = "Deseja acrescentar mais algum produto ou finalizar?";
const perguntaPagamento = "Qual forma de pagamento você prefere: Pix, dinheiro ou cartão?";
const perguntaProduto = "Qual produto você deseja acrescentar?";

const sim = /^(?:sim|quero|quero sim|isso|isso mesmo|pode|pode ser|pode anotar|quero fazer (?:o )?pedido|quero so (?:esse|essa|isso)(?: mesmo| mesma)?)$/u;
const nao = /^(?:nao|nao precisa(?: de mais nada)?|nao quero mais nada|nao[, ]+nao preciso de mais nada|nada mais|sem mais)$/u;
const fechar = /^(?:(?:sim|pronto|certo)[, ]+)?(?:(?:eu )?(?:quero|pode|podemos|vamos) )?(?:finalizar|fechar|concluir)(?:(?: (?:o|meu))? pedido)?(?:[, ]+por favor)?$/u;
const adicionar = /^(?:(?:sim[, ]+|eu )?(?:(?:quero|gostaria de|vou) )?)?(?:acrescentar|adicionar|incluir|consultar)(?: mais| (?:mais )?(?:alguma coisa|algo|outro produto|outra coisa|outro medicamento))?$|^(?:outro produto|outro medicamento|outra coisa)$/u;
const novaConsulta = /^(?:(?:voces?|a farmacia) )?(?:tem|teria|vende|pode consultar) [\p{L}\p{N}]/u;

function normalizar(texto: string) {
  return texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim().replace(/[?!.]+$/u, "").replace(/\s+/gu, " ");
}

function responder(compra: CompraAssistida, ...mensagens: string[]): Decisao {
  return { compra, resposta: { mensagens } };
}

function pedirOpcao(compra: CompraAssistida, opcoes: readonly string[]) {
  const lista = opcoes.map((descricao, indice) => `${indice + 1}. ${descricao}`).join("\n");
  return responder(compra, `${perguntaApresentacao}\n${lista}`);
}

function listarItens(compra: CompraAssistida) {
  return compra.itens.map(({ descricao, quantidade }) => `${quantidade} × ${descricao}`).join("\n");
}

function coletarEntrega(compra: CompraAssistida, ...mensagens: string[]): Decisao {
  const base = { ...compra, oferta: undefined, selecao: undefined, adicionarDepois: undefined };
  if (!base.endereco) return responder({ ...base, fase: "endereco" }, ...mensagens, perguntaEndereco);
  if (!base.destinatario) return responder({ ...base, fase: "destinatario" }, ...mensagens, perguntaDestinatario);
  return responder({ ...base, fase: "pagamento" }, ...mensagens, perguntaPagamento);
}

function selecionar(compra: CompraAssistida, descricao: string, quantidade: number | undefined,
  { acrescentar = false, finalizar, adicionarDepois }: OpcoesDaSelecao = {}) {
  const selecionada: CompraAssistida = { ...compra, selecao: { descricao, acrescentar }, adicionarDepois };
  if (quantidade === undefined) return responder(selecionada, `${descricao}. ${perguntaQuantidade}`,
    ...(adicionarDepois ? [perguntaAcrescimoPendente] : []));

  const indice = compra.itens.findIndex(item => chaveDaApresentacao(item.descricao) === chaveDaApresentacao(descricao));
  if (indice < 0 && compra.itens.length >= LIMITE_ITENS_COMPRA_ASSISTIDA) {
    return responder({ ...compra, selecao: undefined, oferta: undefined, adicionarDepois: undefined },
      `Anotei até ${LIMITE_ITENS_COMPRA_ASSISTIDA} produtos nesta solicitação. Deseja finalizar com os itens anotados?`);
  }
  const total = quantidade + (indice >= 0 && acrescentar ? compra.itens[indice].quantidade : 0);
  if (!Number.isInteger(quantidade) || quantidade < 1 || total > LIMITE_QUANTIDADE_COMPRA_ASSISTIDA) {
    return responder(selecionada, `Informe uma quantidade válida de embalagens, de 1 a ${LIMITE_QUANTIDADE_COMPRA_ASSISTIDA} por item.`);
  }

  const item = { descricao, quantidade: total };
  const itens = indice < 0 ? [...compra.itens, item] : compra.itens.map((anterior, posicao) => posicao === indice ? item : anterior);
  const atualizada = { ...compra, itens, oferta: undefined, selecao: undefined, adicionarDepois: undefined };
  if (finalizar && !adicionarDepois) return coletarEntrega(atualizada, "Um momento.");
  return responder(atualizada, `Item anotado: ${total} × ${descricao}.`, adicionarDepois ? perguntaProduto : perguntaAcrescimo);
}

/** Decide só com opções oferecidas e dados explícitos da mensagem atual. */
export function decidirCompraAssistida(compra: CompraAssistida, texto: string, selecao?: Selecao): Decisao | null {
  if (compra.fase === "encaminhada") return null;

  const entrada = normalizar(texto);
  const forma = formaMencionada(texto);
  const pediuChave = /\bchave (?:d[eo] )?pix\b/u.test(entrada);
  const sobrePagamento = forma || pediuChave || /^(?:tem|aceita|recebe) pix$/u.test(entrada);
  if (compra.fase === "montando" && compra.oferta && !compra.selecao && pediuAlgoMais(entrada))
    return responder(compra, perguntaProduto);
  if (adicionar.test(entrada)) {
    if (compra.selecao) return selecionar(compra, compra.selecao.descricao, undefined, {
      acrescentar: compra.selecao.acrescentar, adicionarDepois: true,
    });
    return responder({ ...compra, fase: "montando", selecao: undefined, oferta: undefined, adicionarDepois: undefined }, perguntaProduto);
  }
  if (!sobrePagamento && novaConsulta.test(entrada)) return null;
  if (compra.fase !== "montando" && !sobrePagamento && /\?\s*$/u.test(texto) && !enderecoInformado(texto)) return null;

  if (compra.fase === "endereco") {
    if (!enderecoInformado(texto)) return selecao ? null : responder(compra, perguntaEndereco);
    const endereco = texto.trim().replace(/\s+/gu, " ");
    if (/[\p{C}]/u.test(endereco)) return responder(compra, perguntaEndereco);
    return coletarEntrega({ ...compra, endereco });
  }
  if (compra.fase === "destinatario") {
    if (sobrePagamento) return responder(compra, perguntaDestinatario);
    if (selecao) return null;
    const destinatario = !enderecoInformado(texto) && destinatarioInformado(texto);
    return destinatario ? coletarEntrega({ ...compra, destinatario }) : responder(compra, perguntaDestinatario);
  }
  if (compra.fase === "pagamento") {
    if (selecao) return null;
    const pagamento = pediuChave ? undefined : forma;
    if (!pagamento) return responder(compra, perguntaPagamento);

    const preferencia = { pix: "Pix", cartao: "cartão", dinheiro: "dinheiro" }[pagamento];
    return {
      compra: { ...compra, fase: "encaminhada", pagamento },
      resposta: {
        mensagens: [`Solicitação registrada. Preferência de pagamento: ${preferencia}. A equipe vai conferir os itens, informar o valor e dar continuidade à entrega.`],
        encaminharEntrega: true,
      },
    };
  }

  const opcoes = compra.oferta?.opcoes ?? [];
  const atual = compra.selecao;
  if (sobrePagamento) {
    const aviso = "A equipe vai confirmar o valor e orientar o pagamento depois do fechamento.";
    const proxima = atual ? perguntaQuantidade : opcoes.length ? "Qual apresentação você deseja?" : perguntaAcrescimo;
    return responder(compra, aviso, proxima);
  }
  if ((fechar.test(entrada) || respondeuSoIsso(entrada)) && compra.itens.length && !atual && !opcoes.length) {
    return coletarEntrega(compra, `Itens anotados:\n${listarItens(compra)}`);
  }
  if (nao.test(entrada)) {
    if (atual || opcoes.length) {
      return responder({ ...compra, selecao: undefined, oferta: undefined, adicionarDepois: undefined }, compra.itens.length ? perguntaAcrescimo : perguntaProduto);
    }
    return compra.itens.length ? coletarEntrega(compra, `Itens anotados:\n${listarItens(compra)}`) : null;
  }

  const pedidoComAcrescimo = separarPedidoComAcrescimo(entrada);
  const quantidade = quantidadeCurtaDoPedido(pedidoComAcrescimo ?? entrada);
  const adicionarDepois = pedidoComAcrescimo ? true : compra.adicionarDepois;
  const aguardaVariante = { ...compra, adicionarDepois };
  const termo = selecao?.termo ?? pedidoComAcrescimo ?? entrada;
  const direcao = { acrescentar: selecao?.acrescentar, adicionarDepois };
  const indice = indiceDaApresentacao(termo, !atual && opcoes.length > 1);
  if (indice !== undefined && opcoes.length) {
    const descricao = opcoes[indice];
    return descricao ? selecionar(compra, descricao, selecao?.quantidade, direcao) : pedirOpcao(aguardaVariante, opcoes);
  }
  if (quantidade) {
    if (atual || opcoes.length === 1) {
      return selecionar(compra, atual?.descricao ?? opcoes[0], quantidade.quantidade, {
        finalizar: quantidade.finalizar, acrescentar: Boolean(atual?.acrescentar || quantidade.acrescentar), adicionarDepois,
      });
    }
    return quantidade.finalizar && opcoes.length > 1 ? pedirOpcao(aguardaVariante, opcoes) : null;
  }
  if (sim.test(entrada) || fechar.test(entrada) || respondeuSoIsso(entrada)) {
    if (atual || opcoes.length === 1) return selecionar(compra, atual?.descricao ?? opcoes[0], undefined, {
      acrescentar: atual?.acrescentar, adicionarDepois: fechar.test(entrada) ? undefined : adicionarDepois,
    });
    if (opcoes.length > 1) return pedirOpcao(aguardaVariante, opcoes);
    return compra.itens.length ? responder(compra, perguntaProduto) : null;
  }
  // Uma recusa em linguagem livre não conta como ordem para acrescentar itens.
  if (/^nao\b/u.test(entrada)) return responder(compra, atual ? perguntaQuantidade : opcoes.length ? "Qual apresentação você deseja?" : perguntaAcrescimo);

  const candidatas = opcoes.length
    ? opcoes.filter(descricao => correspondeApresentacao(descricao, termo))
    : compra.itens.map(item => item.descricao).filter(descricao => correspondeApresentacao(descricao, termo, Boolean(selecao)));
  if (candidatas.length === 1) return selecionar(compra, candidatas[0], selecao?.quantidade, direcao);
  // O índice sempre se refere à lista original exibida, inclusive se só um subconjunto bateu com o nome.
  if (candidatas.length > 1 && opcoes.length) return pedirOpcao(aguardaVariante, opcoes);
  return null;
}
