export const tituloDasApresentacoes = "Opa, temos essas opções disponíveis:";
export const perguntaApresentacao = "Qual dessas opções você prefere? Pode responder com um número ou o nome do produto.";

export function mensagensDeApresentacoes(lista: string) {
  return [tituloDasApresentacoes, lista, perguntaApresentacao];
}

export function chaveDaApresentacao(texto: string) {
  return texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim()
    .replace(/(\d),(\d)/gu, "$1.$2").replace(/[?!.,]+$/u, "")
    .replace(/\s+[—–-]\s+|,\s*/gu, " ").replace(/\bde\s+(?=\d)/gu, "")
    .replace(/(\d)\s*miligrama(?:s)?\s+por\s+mililitro(?:s)?\b/gu, "$1mg/ml")
    .replace(/(\d)\s*miligrama(?:s)?\b/gu, "$1mg")
    .replace(/\s*\/\s*/gu, "/").replace(/(\d)\s+(?=(?:mcg|mg|ml|g|l|ui|u)\b|%)/gu, "$1")
    .replace(/\s+/gu, " ");
}

export function indiceDaApresentacao(texto: string, aceitaNumeroSolto: boolean) {
  const chave = chaveDaApresentacao(texto);
  const explicito = /^(?:(?:quero|prefiro|escolho|pode ser|vou levar) )?(?:(?:a|o|da|do) )?(?:opcao|apresentacao|numero) (\d{1,2})$/u.exec(chave);
  const numero = explicito?.[1] ?? (aceitaNumeroSolto ? /^(\d{1,2})(?: (?:so|apenas|somente))?$/u.exec(chave)?.[1] : undefined);
  return numero === undefined ? undefined : Number(numero) - 1;
}

const inicioEscolha = /^(?:(?:eu )?(?:quero|vou levar|vou querer|prefiro|pode ser) )?(?:(?:a|o) )?/u;
const nomeComOpcao = /^(?<nome>.+?) (?:(?<marcador>opcao|apresentacao|numero) )?(?<numero>\d{1,2})$/u;
const doseFalandoDe = /\bde\s+\d{1,2}(?:[?!.]+)?(?:\s+por favor)?\s*$/iu;
const inicioAssociacao = /^(?:[+/]|e\b|com \p{L})/u;
const doseInformada = /^(?<nome>.+?) (?<valor>\d+(?:\.\d+)?)(?<unidade>(?:mcg|mg|ml|g|l|ui|u|%)(?:\/(?:\d+(?:\.\d+)?)?(?:ml|l|g|dose))?)?$/u;
const doseDaOferta = /^(?:[\p{L}-]+ )*(?<valor>\d+(?:\.\d+)?)(?<unidade>(?:mcg|mg|ml|g|l|ui|u|%)(?:\/(?:\d+(?:\.\d+)?)?(?:ml|l|g|dose))?)(?= |$)/u;

/** Compara só as apresentações exibidas, preservando o número inteiro, a unidade e os qualificadores do nome. */
export function correspondeApresentacao(descricao: string, fala: string, aceitarPrefixo = true) {
  const termo = chaveDaApresentacao(fala).replace(inicioEscolha, "");
  if (!termo) return false;
  const candidata = chaveDaApresentacao(descricao);
  if (candidata === termo) return true;
  if (!aceitarPrefixo) return false;
  if (candidata.startsWith(`${termo} `)) {
    const restante = candidata.slice(termo.length + 1);
    return !inicioAssociacao.test(restante) && !restante.includes(" + ");
  }

  const buscada = doseInformada.exec(termo)?.groups;
  if (!buscada || !candidata.startsWith(`${buscada.nome} `)) return false;
  const aposNome = candidata.slice(buscada.nome.length + 1);
  const dose = doseDaOferta.exec(aposNome);
  return Boolean(dose?.groups && !inicioAssociacao.test(aposNome) &&
    dose.groups.valor === buscada.valor && (!buscada.unidade || dose.groups.unidade === buscada.unidade) &&
    !inicioAssociacao.test(aposNome.slice(dose[0].length).trim()));
}

/** Aceita o número junto do nome apenas na lista original e preserva doses válidas. */
export function indiceDaApresentacaoExibida(texto: string, aceitaNumeroSolto: boolean, opcoes: readonly (string | undefined)[]) {
  const indiceDireto = indiceDaApresentacao(texto, aceitaNumeroSolto);
  if (indiceDireto !== undefined || opcoes.length < 2) return indiceDireto;

  const termo = chaveDaApresentacao(texto).replace(inicioEscolha, "").replace(/ por favor$/u, "");
  const escolha = nomeComOpcao.exec(termo)?.groups;
  if (!escolha || !opcoes.some(opcao => opcao && correspondeApresentacao(opcao, escolha.nome))) return;
  if (!escolha.marcador && (doseFalandoDe.test(texto) || opcoes.some(opcao => opcao && correspondeApresentacao(opcao, termo)))) return;

  const indice = Number(escolha.numero) - 1;
  const opcao = opcoes[indice];
  return opcao && correspondeApresentacao(opcao, escolha.nome) ? indice : "repetir" as const;
}
