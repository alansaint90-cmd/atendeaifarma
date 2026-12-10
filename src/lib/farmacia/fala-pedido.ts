import { perguntaApresentacao, tituloDasApresentacoes } from "./escolha-apresentacao";

const quantidadesPorExtenso: Readonly<Record<string, number>> = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5 };
const quantidadeBreve = /^(?:(?:(?:eu )?(?:quero|vou querer)|pode colocar) )?(?:(?<restricao>so|apenas|somente) )?(?:(?<mais>mais) )?(?<valor>\d{1,5}|um|uma|dois|duas|tres|quatro|cinco)(?: (?:embalag(?:em|ens)|caixas?|unidades?))?(?:[, ]+(?:e )?(?<sufixo>so|apenas|somente))?(?:[, ]+por favor)?$/u;

/** Recebe uma fala normalizada. O chamador precisa vinculá-la a uma apresentação inequívoca. */
export function quantidadeCurtaDoPedido(entradaNormalizada: string) {
  const grupos = quantidadeBreve.exec(entradaNormalizada)?.groups;
  if (!grupos) return;

  return {
    quantidade: quantidadesPorExtenso[grupos.valor] ?? Number(grupos.valor),
    acrescentar: Boolean(grupos.mais),
    finalizar: !grupos.mais && Boolean(grupos.restricao || grupos.sufixo),
  };
}

export const perguntaAcrescimoPendente = "Depois me diga o que mais você quer incluir.";

export function limparMarcadoresDeAcrescimo(texto: string) {
  const fim = /(?:,\s*|\s+)tamb[eé]m(?=(?:[\s,]+por favor)?[\s?!.,]*$)/iu;
  const inicial = /^(?:e\s+)?tamb[eé]m[\s,]+/iu;
  const aposIntencao = /^((?:eu\s+)?(?:quero|vou\s+(?:levar|querer)|gostaria\s+de|pode\s+colocar|adicione|acrescente|inclua))\s+tamb[eé]m[\s,]+/iu;
  const limpo = texto.trim().replace(inicial, "").replace(aposIntencao, "$1 ").replace(fim, "");
  return limpo === texto.trim() ? limpo : limpo.replace(/^e[\s,]+/iu, "").trim();
}

export function mensagemDeDisponibilidade(mensagem: string) {
  return mensagem === tituloDasApresentacoes ||
    /^(?:Temos (?:sim |estas opções disponíveis:)|Opa, temos (?:estas opções disponíveis:|.+ disponível\.))/mu.test(mensagem);
}

export function exibiuOferta(resposta?: string) {
  const partes = resposta?.trim().split("\n\n") ?? [];
  const ultimaParte = partes.at(-1);
  if (!ultimaParte) return false;
  if (ultimaParte === perguntaApresentacao) return partes.at(-3) === tituloDasApresentacoes;
  // Conversas anteriores podem ter a pergunta como o último balão da oferta.
  if (ultimaParte === "É só isso mesmo ou gostaria de algo mais?" || ultimaParte === "Gostaria de fazer o seu pedido?") return true;
  return mensagemDeDisponibilidade(ultimaParte);
}

export function respondeuSoIsso(entradaNormalizada: string) {
  return /^(?:(?:sim|nao|pronto|certo)[, ]+)?(?:(?:e|(?:eu )?quero) )?so (?:isso(?: mesmo)?|esse(?: mesmo)?|essa(?: mesma)?)$/u.test(entradaNormalizada);
}

export function pediuFecharCompra(entradaNormalizada: string) {
  return /^(?:(?:sim|pronto|certo)[, ]+)?(?:(?:eu )?(?:quero|vou|pode|podemos|vamos) )?(?:fechar|concluir|finalizar)(?: (?:(?:o |meu )?pedido|(?:a |minha |a minha )?compra))?(?:[, ]+por favor)?$/u.test(entradaNormalizada);
}

export function pediuAlgoMais(entradaNormalizada: string) {
  return /^(?:sim[, ]+)?(?:(?:eu )?(?:quero|gostaria de|vou querer) )?(?:algo mais|mais alguma coisa|outr[oa] (?:coisa|produto|medicamento|remedio))$/u.test(entradaNormalizada);
}

export function separarPedidoComAcrescimo(entradaNormalizada: string) {
  const acrescimo = /^(.+?)[, ]+e (?:tambem )?(?:eu )?(?:(?:vou querer|quero|gostaria de|preciso de|vou) )?(?:(?:adicionar|acrescentar|incluir|pedir) )?(?:outr[oa] (?:coisa|produto|medicamento|remedio|item)|mais (?:alguma coisa|um produto|um medicamento|um remedio|um item|algo))(?:[, ]+por favor)?$/u;
  const pedido = acrescimo.exec(entradaNormalizada)?.[1];
  return pedido?.replace(/^(?:sim|pronto|certo)[, ]+/u, "").replace(/^(?:eu )?vou querer /u, "quero ");
}
