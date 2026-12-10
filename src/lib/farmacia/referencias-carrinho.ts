import { chaveDaApresentacao, correspondeApresentacao, indiceDaApresentacaoExibida } from "./escolha-apresentacao";
import { referenciasCompativeis } from "./referencia-produto";

export type LinhaReferenciavel = { chave: string; descricao: string; nome?: string; aliases?: readonly string[] };
export type ReferenciaCarrinho = { termo: string; escolhida?: string };
type Resolucao = { tipo: "resolvido"; chaves: string[] } | { tipo: "ausente"; termo: string }
  | { tipo: "ambiguo"; termo: string; opcoes: LinhaReferenciavel[]; referencias: ReferenciaCarrinho[] };

function candidatos(linhas: readonly LinhaReferenciavel[], termo: string) {
  const chave = chaveDaApresentacao(termo);
  const exatos = linhas.filter(({ descricao, nome, aliases }) => correspondeApresentacao(descricao, termo)
    || [nome, ...(aliases ?? [])].some(alias => alias && chaveDaApresentacao(alias) === chave));
  return exatos.length ? exatos : referenciasCompativeis(linhas.map(linha => linha.descricao), termo).map(indice => linhas[indice]);
}

function escolher(opcoes: LinhaReferenciavel[], termo: string, fala: string) {
  const descricoes = opcoes.map(linha => linha.descricao);
  const indice = indiceDaApresentacaoExibida(fala, true, descricoes);
  if (typeof indice === "number") return opcoes[indice];
  if (indice === "repetir") return;
  const complemento = chaveDaApresentacao(fala).replace(/^(?:quero (?:a |o )?|a |o )?(?:de )?/u, "");
  const especificacao = /^\d{1,5}(?:\.\d+)?(?:mcg|mg|ml|g|l|ui|u|%)?(?:\/[\p{L}\p{N}.]+)?$/u.test(complemento);
  const compativeis = candidatos(opcoes, especificacao ? `${termo} ${complemento}` : fala);
  if (compativeis.length === 1) return compativeis[0];
}

export function resolverReferenciasCarrinho(linhas: readonly LinhaReferenciavel[], referencias: readonly ReferenciaCarrinho[], escolha?: string): Resolucao {
  const resolvidas = referencias.map(referencia => {
    const opcoes = candidatos(linhas, referencia.termo);
    return referencia.escolhida ? opcoes.filter(linha => linha.chave === referencia.escolhida) : opcoes;
  });
  const ausente = resolvidas.findIndex(opcoes => !opcoes.length);
  if (ausente >= 0) return { tipo: "ausente", termo: referencias[ausente].termo };

  const novas: ReferenciaCarrinho[] = referencias.map((referencia, indice) => ({ termo: referencia.termo,
    ...(resolvidas[indice].length === 1 && { escolhida: resolvidas[indice][0].chave }) }));
  const aEscolher = novas.findIndex(referencia => !referencia.escolhida);
  if (aEscolher >= 0 && escolha) {
    const item = escolher(resolvidas[aEscolher], novas[aEscolher].termo, escolha);
    if (item) novas[aEscolher].escolhida = item.chave;
  }
  const pendente = novas.findIndex(referencia => !referencia.escolhida);
  if (pendente >= 0) return { tipo: "ambiguo", termo: novas[pendente].termo, opcoes: resolvidas[pendente], referencias: novas };
  return { tipo: "resolvido", chaves: Array.from(new Set(novas.flatMap(referencia => referencia.escolhida ?? []))) };
}
