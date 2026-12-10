const saudacao = /^(?:(?:oi+|ola|bom dia|boa tarde|boa noite)[ ,.!:]+)+/u;
const consultaDeValor = /^(?:e\s+)?(?:(?:por )?(?:quanto|qto)(?:\s+(?:que|isso|tudo|voces?))?\s+(?:custam?|ficam?|deu|da|sai|e|cobram?|(?:ta|esta)(?!\s+(?:em estoque|no estoque|disponivel|abert[oa]|fechad[oa])\b)|vai\s+(?:custar|ficar|sair|dar))\b|(?:qual|quais)(?:\s+(?:e|sao|seria|seriam))?\s+(?:(?:o|a|os|as)\s+)?(?:precos?|valor(?:es)?|total)\b)/u;
const pedidoDeValor = /^(?:e\s+)?(?:voces?\s+)?(?:(?:(?:pode(?:m)?|consegue(?:m)?|poderia(?:m)?|da pra)\s+)?(?:me\s+)?(?:passa(?:r)?|manda(?:r)?|diz(?:er)?|informa(?:r)?|fala(?:r)?)|(?:eu\s+)?(?:quero|queria|gostaria de)\s+saber)\s+(?:pra mim\s+)?(?:(?:qual(?: e)? )?(?:o|a)\s+)?(?:preco|valor|total|quanto (?:fica|custa|da|sai))\b/u;
const perguntaBreve = /^(?:e\s+)?(?:o\s+)?(?:preco|valor|total)(?:\s+total)?(?:\s+(?:(?:d[aoe]|des[st][ea])\s+.+|final|geral|por favor))?$/u;
const valorNoFim = /(?:^|\s)(?:ta|esta|fica|custa|sai) (?:quanto|qto)(?:\s+por favor)?$/u;
const separadorDePergunta = /[?!;]+\s*|\.\s+|(?:,\s*|\s+e\s+)(?=(?:e\s+)?(?:quanto|qto|por quanto|qual|quais|(?:o\s+)?(?:valor|preco|total)|me|pode|ta|fica|custa|sai)\b)/u;

/** Localiza a pergunta sobre preço em uma fala normalizada, inclusive após outra pergunta. */
export function trechoDaPerguntaDePreco(entrada: string) {
  const fala = entrada.replace(saudacao, "").replace(/^e agora[, ]+/u, "").replace(/[,?!.]+$/u, "").trim();
  return fala.split(separadorDePergunta).map(parte => parte.trim()).find(parte =>
    !/\b(?:troco|comprovante)\b/u.test(parte) &&
      (consultaDeValor.test(parte) || pedidoDeValor.test(parte) || perguntaBreve.test(parte) || valorNoFim.test(parte)));
}
