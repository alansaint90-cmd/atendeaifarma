import {
  destinatarioInformado, enderecoInformado, formaMencionada, perguntaDestinatario, perguntaEndereco,
} from "../pagamento";
import {
  LIMITE_ITENS_COMPRA_ASSISTIDA, LIMITE_QUANTIDADE_COMPRA_ASSISTIDA, type CompraAssistida,
} from "./repositorio";

type Selecao = { termo: string; quantidade?: number; acrescentar: boolean };
type Decisao = { compra: CompraAssistida; resposta: { mensagens: string[]; encaminharEntrega?: true } };

const perguntaQuantidade = "Quantas embalagens você deseja?";
const perguntaAcrescimo = "Deseja acrescentar mais algum produto ou finalizar?";
const perguntaPagamento = "Qual forma de pagamento você prefere: Pix, dinheiro ou cartão?";
const perguntaProduto = "Qual produto você deseja acrescentar?";

const sim = /^(?:sim|quero|quero sim|isso|isso mesmo|pode|pode ser|pode anotar|quero fazer (?:o )?pedido|quero so (?:esse|essa|isso)(?: mesmo| mesma)?)$/u;
const nao = /^(?:nao|nao precisa(?: de mais nada)?|nao quero mais nada|nao[, ]+nao preciso de mais nada|nada mais|sem mais)$/u;
const somenteEste = /^(?:quero )?so (?:isso|(?:esse|essa)(?: mesmo| mesma)?)$/u;
const fechar = /^(?:(?:sim|pronto|certo)[, ]+)?(?:(?:eu )?(?:quero|pode|podemos|vamos) )?(?:finalizar|fechar|concluir)(?:(?: (?:o|meu))? pedido)?(?:[, ]+por favor)?$/u;
const adicionar = /^(?:(?:sim[, ]+|eu )?(?:(?:quero|gostaria de|vou) )?)?(?:acrescentar|adicionar|incluir|consultar)(?: mais| (?:mais )?(?:alguma coisa|algo|outro produto|outra coisa|outro medicamento))?$|^(?:outro produto|outro medicamento|outra coisa)$/u;
const novaConsulta = /^(?:(?:voces?|a farmacia) )?(?:tem|teria|vende|pode consultar) [\p{L}\p{N}]/u;
const numeros: Readonly<Record<string, number>> = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5 };
const quantidadeSo = /^(?:quero )?(?:(mais) )?(\d{1,5}|um|uma|dois|duas|tres|quatro|cinco)(?: (?:embalag(?:em|ens)|caixas?|unidades?))?(?:[, ]+por favor)?$/u;
const numeroOpcao = /^(?:(?:quero|prefiro|escolho|pode ser|vou levar) )?(?:a |o |da |do )?(?:opcao|apresentacao|numero) (\d{1,2})$/u;

function normalizar(texto: string) {
  return texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim().replace(/[?!.]+$/u, "").replace(/\s+/gu, " ");
}

function chaveOpcao(texto: string) {
  return normalizar(texto).replace(/(\d),(?=\d)/gu, "$1.").replace(/\s+(?:—|–|-)\s+|,\s*/gu, " ")
    .replace(/(\d)\s+(?=(?:mcg|mg|ml|g|ui)\b)/gu, "$1").replace(/\s+/gu, " ");
}

function opcoesParaTermo(opcoes: readonly string[], termo: string, permitirPrefixo = true) {
  const chave = chaveOpcao(termo);
  if (!chave) return [];
  return opcoes.filter(descricao => {
    const candidata = chaveOpcao(descricao);
    if (candidata === chave) return true;
    if (!permitirPrefixo || !candidata.startsWith(`${chave} `)) return false;
    const complemento = candidata.slice(chave.length + 1);
    return !/^(?:[+/]|e\b|com \p{L})/u.test(complemento);
  });
}

function responder(compra: CompraAssistida, ...mensagens: string[]): Decisao {
  return { compra, resposta: { mensagens } };
}

function pedirOpcao(compra: CompraAssistida, opcoes: readonly string[]) {
  const lista = opcoes.map((descricao, indice) => `${indice + 1}. ${descricao}`).join("\n");
  return responder(compra, `Qual apresentação você prefere? Responda, por exemplo, “opção 1”.\n${lista}`);
}

function listarItens(compra: CompraAssistida) {
  return compra.itens.map(({ descricao, quantidade }) => `${quantidade} × ${descricao}`).join("\n");
}

function coletarEntrega(compra: CompraAssistida, ...mensagens: string[]): Decisao {
  const base = { ...compra, oferta: undefined, selecao: undefined };
  if (!base.endereco) return responder({ ...base, fase: "endereco" }, ...mensagens, perguntaEndereco);
  if (!base.destinatario) return responder({ ...base, fase: "destinatario" }, ...mensagens, perguntaDestinatario);
  return responder({ ...base, fase: "pagamento" }, ...mensagens, perguntaPagamento);
}

function selecionar(compra: CompraAssistida, descricao: string, quantidade: number | undefined, acrescentar: boolean) {
  const selecionada: CompraAssistida = { ...compra, selecao: { descricao, acrescentar } };
  if (quantidade === undefined) return responder(selecionada, `${descricao}. ${perguntaQuantidade}`);

  const indice = compra.itens.findIndex(item => chaveOpcao(item.descricao) === chaveOpcao(descricao));
  if (indice < 0 && compra.itens.length >= LIMITE_ITENS_COMPRA_ASSISTIDA) {
    return responder({ ...compra, selecao: undefined, oferta: undefined },
      `Anotei até ${LIMITE_ITENS_COMPRA_ASSISTIDA} produtos nesta solicitação. Deseja finalizar com os itens anotados?`);
  }
  const total = quantidade + (indice >= 0 && acrescentar ? compra.itens[indice].quantidade : 0);
  if (!Number.isInteger(quantidade) || quantidade < 1 || total > LIMITE_QUANTIDADE_COMPRA_ASSISTIDA) {
    return responder(selecionada, `Informe uma quantidade válida de embalagens, de 1 a ${LIMITE_QUANTIDADE_COMPRA_ASSISTIDA} por item.`);
  }

  const item = { descricao, quantidade: total };
  const itens = indice < 0 ? [...compra.itens, item] : compra.itens.map((anterior, posicao) => posicao === indice ? item : anterior);
  return responder({ ...compra, itens, oferta: undefined, selecao: undefined },
    `Item anotado: ${total} × ${descricao}.`, perguntaAcrescimo);
}

/** Decide só com opções oferecidas e dados explícitos da mensagem atual. */
export function decidirCompraAssistida(compra: CompraAssistida, texto: string, selecao?: Selecao): Decisao | null {
  if (compra.fase === "encaminhada") return null;

  const entrada = normalizar(texto);
  const forma = formaMencionada(texto);
  const pediuChave = /\bchave (?:d[eo] )?pix\b/u.test(entrada);
  const sobrePagamento = forma || pediuChave || /^(?:tem|aceita|recebe) pix$/u.test(entrada);
  if (adicionar.test(entrada)) return responder({ ...compra, fase: "montando", selecao: undefined, oferta: undefined }, perguntaProduto);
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
  if ((fechar.test(entrada) || somenteEste.test(entrada)) && compra.itens.length && !atual && !opcoes.length) {
    return coletarEntrega(compra, `Itens anotados:\n${listarItens(compra)}`);
  }
  if (nao.test(entrada)) {
    if (atual || opcoes.length) {
      return responder({ ...compra, selecao: undefined, oferta: undefined }, compra.itens.length ? perguntaAcrescimo : perguntaProduto);
    }
    return compra.itens.length ? coletarEntrega(compra, `Itens anotados:\n${listarItens(compra)}`) : null;
  }

  const quantidade = quantidadeSo.exec(entrada);
  if (quantidade && (atual || opcoes.length === 1)) {
    return selecionar(compra, atual?.descricao ?? opcoes[0], numeros[quantidade[2]] ?? Number(quantidade[2]), Boolean(atual?.acrescentar || quantidade[1]));
  }
  if (sim.test(entrada) || fechar.test(entrada) || somenteEste.test(entrada)) {
    if (atual || opcoes.length === 1) return selecionar(compra, atual?.descricao ?? opcoes[0], undefined, atual?.acrescentar ?? false);
    if (opcoes.length > 1) return pedirOpcao(compra, opcoes);
    return compra.itens.length ? responder(compra, perguntaProduto) : null;
  }
  // Uma recusa em linguagem livre não conta como ordem para acrescentar itens.
  if (/^nao\b/u.test(entrada)) return responder(compra, atual ? perguntaQuantidade : opcoes.length ? "Qual apresentação você deseja?" : perguntaAcrescimo);

  const termo = selecao?.termo ?? entrada;
  const numerada = numeroOpcao.exec(normalizar(termo));
  if (numerada && opcoes.length) {
    const descricao = opcoes[Number(numerada[1]) - 1];
    return descricao ? selecionar(compra, descricao, selecao?.quantidade, selecao?.acrescentar ?? false) : pedirOpcao(compra, opcoes);
  }
  const candidatas = opcoes.length
    ? opcoesParaTermo(opcoes, termo)
    : opcoesParaTermo(compra.itens.map(item => item.descricao), termo, Boolean(selecao));
  if (candidatas.length === 1) return selecionar(compra, candidatas[0], selecao?.quantidade, selecao?.acrescentar ?? false);
  // O índice sempre se refere à lista original exibida, inclusive se só um subconjunto bateu com o nome.
  if (candidatas.length > 1 && opcoes.length) return pedirOpcao(compra, opcoes);
  return null;
}
