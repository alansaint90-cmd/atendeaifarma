const saudacao = /^(?:(?:oi+|ola|bom dia|boa tarde|boa noite)[ ,.!:]+)+/u;
const consultaDeValor = /^(?:e\s+)?(?:(?:quanto|qto)(?:\s+(?:que|isso|tudo))?\s+(?:custa(?:m)?|fica(?:m)?|deu|da|sai|e|vai\s+(?:custar|ficar|sair))\b|(?:qual|quais)(?:\s+(?:e|sao))?\s+(?:(?:o|a|os|as)\s+)?(?:precos?|valor(?:es)?|total)\b)/u;
const pedidoDeValor = /^(?:e\s+)?(?:voces?\s+)?(?:(?:(?:pode(?:m)?|consegue(?:m)?|poderia(?:m)?)\s+)?(?:me\s+)?(?:passa(?:r)?|manda(?:r)?|diz(?:er)?|informa(?:r)?|fala(?:r)?)|(?:eu\s+)?(?:quero|gostaria de)\s+saber)\s+(?:pra mim\s+)?(?:(?:qual(?: e)? )?(?:o|a)\s+)?(?:preco|valor|total|quanto (?:fica|custa|da|sai))\b/u;
const perguntaBreve = /^(?:e\s+)?(?:o\s+)?(?:preco|valor|total)(?:\s+total)?(?:\s+(?:(?:d[aoe]|des[st][ea])\s+.+|final|geral|por favor))?$/u;

/** Reconhece perguntas sobre preço antes de interpretar nome de produto ou etapa de pagamento. */
export function perguntouPreco(entrada: string) {
  const fala = entrada.replace(saudacao, "").replace(/^e agora[, ]+/u, "").replace(/[,?!]+$/u, "").trim();
  return fala.split(/\s+e\s+(?=(?:quanto|qual|quais|me passa|me manda)\s)/u).some(parte =>
    !/\b(?:troco|comprovante)\b/u.test(parte) &&
      (consultaDeValor.test(parte) || pedidoDeValor.test(parte) || perguntaBreve.test(parte)));
}
