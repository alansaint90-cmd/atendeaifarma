import { mensagensDeApresentacoes } from "../escolha-apresentacao";

const unidades: Readonly<Record<string, string>> = {
  G: "g",
  MG: "mg",
  MCG: "mcg",
  ML: "mL",
  UI: "UI",
};

function formatarDescricao(descricao: string): string {
  return descricao.trim().replace(/\s+/gu, " ")
    .replace(/\p{Lu}{4,}/gu, palavra => palavra.toLocaleLowerCase("pt-BR"))
    .replace(/^\p{Ll}/u, letra => letra.toLocaleUpperCase("pt-BR"))
    .replace(/\bDipirona SOD\b/iu, "Dipirona sódica")
    .replace(/\b(\d+(?:[.,]\d+)?)\s*(MCG|MG|ML|G|UI)(?:\s*\/\s*(MCG|MG|ML|G|UI))?\b/giu,
      (_trecho, valor: string, unidade: string, denominador?: string) => {
        const medida = `${valor} ${unidades[unidade.toUpperCase()]}`;
        return denominador ? `${medida}/${unidades[denominador.toUpperCase()]}` : medida;
      })
    .replace(/\b(\d+)\s*[x×]\s*(?=\d)/giu, "$1 × ")
    .replace(/\b(\d+)\s*CPR?\b/giu, (_trecho, quantidade: string) =>
      `${quantidade} ${quantidade === "1" ? "comprimido" : "comprimidos"}`)
    .replace(/\s+ENV(?=\s+\d+\s+comprimidos?\b)/giu, ", envelope com")
    .replace(/\s+CX(?=\s+\d+\s+comprimidos?\b)/giu, ", caixa com")
    .replace(/\s+LIQ(?=\s+\d+(?:[.,]\d+)?\s+mL\b)/giu, ", líquida de")
    .replace(/\s+GTS NAS(?=\s+\d+(?:[.,]\d+)?\s+mL\b)/giu, ", gotas nasais de");
}

export function descricoesDaOfertaTekFarma(produtos: readonly string[]): string[] {
  return [...new Set(produtos.map(formatarDescricao).filter(Boolean))];
}

export function opcoesDaOfertaTekFarma(produtos: readonly string[], referencias: readonly { descricao: string; idExterno: string }[] = []) {
  return descricoesDaOfertaTekFarma(produtos).map(descricao => {
    const ids = new Set(referencias.filter(item => formatarDescricao(item.descricao) === descricao).map(item => item.idExterno));
    return { descricao, ...(ids.size === 1 && { idExterno: [...ids][0] }) };
  });
}

export function responderDisponibilidadeTekFarma(produtos: readonly string[], temMais = false, nomeEncontrado?: string): string[] {
  const descricoes = descricoesDaOfertaTekFarma(produtos);
  if (!descricoes.length) return [];

  const nomeNoEstoque = nomeEncontrado ? `Encontrei este nome no estoque: ${formatarDescricao(nomeEncontrado)}.\n` : "";
  if (descricoes.length === 1 && !temMais) return [`${nomeNoEstoque}Opa, temos ${descricoes[0]} disponível.`];
  const lista = descricoes.map((descricao, indice) => `${indice + 1}. ${descricao}`).join("\n");
  return mensagensDeApresentacoes(`${nomeNoEstoque}${lista}${temMais ? "\nHá outras apresentações disponíveis." : ""}`);
}
