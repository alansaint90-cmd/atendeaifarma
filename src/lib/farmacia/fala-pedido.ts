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

export function separarPedidoComAcrescimo(entradaNormalizada: string) {
  const acrescimo = /^(.+?)[, ]+e (?:tambem )?(?:eu )?(?:(?:vou querer|quero|gostaria de|preciso de|vou) )?(?:(?:adicionar|acrescentar|incluir|pedir) )?(?:outr[oa] (?:coisa|produto|medicamento|remedio|item)|mais (?:alguma coisa|um produto|um medicamento|um remedio|um item|algo))(?:[, ]+por favor)?$/u;
  const pedido = acrescimo.exec(entradaNormalizada)?.[1];
  return pedido?.replace(/^(?:sim|pronto|certo)[, ]+/u, "").replace(/^(?:eu )?vou querer /u, "quero ");
}
