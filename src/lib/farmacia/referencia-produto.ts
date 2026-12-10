import { chaveDaApresentacao, correspondeApresentacao } from "./escolha-apresentacao";
import { nomeComErroUnicoTekFarma } from "./tekfarma/identificacao";

const inicioAtributos = /(?:^|\s)(?=\d|(?:adulto|infantil|gotas?|gts|susp(?:ensao)?|sol(?:ucao)?|xpe|xarope|caps?(?:ulas?)?|comprimidos?|cpr?s?|spray|pomada|creme|gel|ampolas?|injetavel|caixa|cx|frasco|envelope|env|saches?)\b)/u;
const associacao = /[+/&]|\b(?:e|com)\b/u;

export function nomeEAtributos(entrada: string) {
  const normalizada = chaveDaApresentacao(entrada).replace(/^(?:a|o|as|os) /u, "");
  const posicao = normalizada.search(inicioAtributos);
  if (posicao < 1) return { nome: normalizada, atributos: "" };
  return { nome: normalizada.slice(0, posicao), atributos: normalizada.slice(posicao).trim() };
}

/** Usa apenas o nome identificado, preservando o restante da fala, inclusive dose e apresentação. */
export function grafiaCompativel(fala: string, candidata: string) {
  const { nome, atributos } = nomeEAtributos(fala);
  if (associacao.test(nome) || !/^[a-z]+(?: [a-z]+)?$/u.test(nome)) return;
  const { nome: cadastrado } = nomeEAtributos(candidata);
  if (associacao.test(cadastrado) || !/^[a-z]+(?: [a-z]+)?$/u.test(cadastrado)) return;
  const compacto = nome.replace(/ /gu, "");
  const compactoCadastrado = cadastrado.replace(/ /gu, "");
  const espacamento = compacto === compactoCadastrado && compacto.length >= 6;
  const erroUnico = (!nome.includes(" ") || !cadastrado.includes(" ")) && nomeComErroUnicoTekFarma(compacto, compactoCadastrado);
  if (espacamento || erroUnico) return { nome: cadastrado, termo: [cadastrado, atributos].filter(Boolean).join(" ") };
}

export function referenciasCompativeis(descricoes: readonly string[], fala: string): number[] {
  const diretas = descricoes.flatMap((descricao, indice) => correspondeApresentacao(descricao, fala) ? [indice] : []);
  if (diretas.length) return diretas;
  const porNome = new Map<string, number[]>();
  descricoes.forEach((descricao, indice) => {
    const ajustada = grafiaCompativel(fala, descricao);
    if (!ajustada || !correspondeApresentacao(descricao, ajustada.termo)) return;
    const anteriores = porNome.get(ajustada.nome) ?? [];
    anteriores.push(indice);
    porNome.set(ajustada.nome, anteriores);
  });
  return porNome.size === 1 ? [...porNome.values()][0] : [];
}

export function termoCorrigidoPorReferencias(termo: string, descricoes: readonly string[]) {
  const ajustadas = new Set(referenciasCompativeis(descricoes, termo)
    .flatMap(indice => grafiaCompativel(termo, descricoes[indice])?.termo ?? []));
  return ajustadas.size === 1 ? [...ajustadas][0] : undefined;
}
