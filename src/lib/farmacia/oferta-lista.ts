import { mensagensDeFaltaConfirmada } from "../agent/consulta-estoque";
import { digest } from "../agent/message";
import type { ContinuidadeEstoque, RespostaGerada } from "../agent/providers";
import type { BancoSql } from "../db/porta";
import { registrarConsultaAssistida } from "./compra-assistida/fluxo";
import { atualizarCompraAssistida, type CompraAssistida } from "./compra-assistida/repositorio";
import { descricaoComercial, separadorDeProduto } from "./continuidade";
import { lerOfertaLocal, registrarConsultaLocal, textoDaOferta } from "./oferta-local";
import type { consultarEstoqueTekFarma } from "./tekfarma/catalogo";
import { descricoesDaOfertaTekFarma } from "./tekfarma/resposta";

type Opcao = { descricao: string; texto: string; produtoId?: string };
type Grupo = { termo: string; opcoes: Opcao[]; temMais: boolean; externa?: true; aviso?: string; falhou?: true };
const limiteApresentacoes = 8;

async function consultarGrupo(banco: BancoSql, termo: string, consultarExterno: typeof consultarEstoqueTekFarma): Promise<Grupo> {
  const local = await lerOfertaLocal(banco, termo);
  if (local.ofertados.length) return { termo, temMais: local.total > limiteApresentacoes,
    opcoes: local.ofertados.map(p => ({ descricao: descricaoComercial(p), texto: textoDaOferta(p), produtoId: p.id })) };

  const externa = await consultarExterno(termo);
  if (typeof externa === "object") {
    const descricoes = descricoesDaOfertaTekFarma(externa.produtos);
    if (descricoes.length) return { termo, externa: true, temMais: externa.temMais === true,
      opcoes: descricoes.map(descricao => ({ descricao, texto: descricao })) };
  }
  const [falta] = mensagensDeFaltaConfirmada(termo);
  return externa === "desativada" || externa === "indisponivel" ? { termo, opcoes: [], temMais: false, aviso: falta }
    : { termo, opcoes: [], temMais: false, aviso: `Não consegui confirmar se temos ${termo}.`, falhou: true };
}

function limitarApresentacoes(grupos: Grupo[]) {
  // Distribui a numeração sem esconder um produto porque o anterior tem muitas apresentações.
  const vistos = new Set<string>();
  const selecionados = grupos.map(grupo => ({ ...grupo, opcoes: [] as Opcao[] }));
  for (let posicao = 0; posicao < limiteApresentacoes && vistos.size < limiteApresentacoes; posicao++) {
    for (const [indice, grupo] of grupos.entries()) {
      const opcao = grupo.opcoes[posicao];
      if (vistos.size === limiteApresentacoes || !opcao || vistos.has(opcao.descricao)) continue;
      vistos.add(opcao.descricao);
      selecionados[indice].opcoes.push(opcao);
    }
  }
  return selecionados.map((grupo, indice) => ({ ...grupo, temMais: grupo.temMais || grupo.opcoes.length < grupos[indice].opcoes.length }));
}

function textoDaLista(grupos: Grupo[]) {
  let numero = 0;
  const disponiveis = grupos.filter(grupo => grupo.opcoes.length);
  const avisos = grupos.flatMap(grupo => grupo.aviso ?? []);
  if (!disponiveis.length) return [...avisos, "Gostaria de consultar outra opção?"].join("\n");
  const linhas = disponiveis.flatMap(({ termo, opcoes, temMais }) => [
    `${separadorDeProduto}${termo}:`, ...opcoes.map(({ texto }) => `${++numero}. ${texto}`),
    ...(temMais ? ["Há outras apresentações disponíveis."] : []),
  ]);
  return ["Temos estas opções disponíveis:", ...linhas, ...avisos].join("\n");
}

export async function consultarProdutosDaLista(banco: BancoSql, conversaId: string,
  origem: Parameters<typeof atualizarCompraAssistida>[2], termos: string[], consultarExterno: typeof consultarEstoqueTekFarma,
  continuidade?: ContinuidadeEstoque): Promise<RespostaGerada> {
  const resultados = await Promise.all(termos.map(termo => consultarGrupo(banco, termo, consultarExterno)));
  const grupos = limitarApresentacoes(resultados);
  await Promise.all(grupos.map(grupo => registrarConsultaLocal(banco, conversaId, grupo.termo, digest(`${origem.identidade}:${grupo.termo}`),
    grupo.opcoes.flatMap(opcao => opcao.produtoId ?? []))));
  const opcoes = grupos.flatMap(grupo => grupo.opcoes.map(opcao => opcao.descricao));
  if (!opcoes.length && !continuidade && grupos.some(grupo => grupo.falhou))
    return { mensagens: [], transferirEstoque: true, motivoEstoque: "estoque_tekfarma" };

  const mensagens = [textoDaLista(grupos)];
  if (continuidade?.compraAssistida || grupos.some(grupo => grupo.externa && grupo.opcoes.length)) {
    const gravada = await atualizarCompraAssistida(banco, conversaId, origem, anterior => {
      const ativa = anterior && anterior.fase !== "encaminhada" ? anterior : { fase: "montando", itens: [] } satisfies CompraAssistida;
      const compra = grupos.reduce<CompraAssistida>((atual, grupo) => registrarConsultaAssistida(atual,
        grupo.opcoes.length ? { termo: grupo.termo, opcoes: grupo.opcoes.map(opcao => opcao.descricao) } : undefined,
        grupo.opcoes.length ? undefined : grupo.termo), ativa);
      const oferta = opcoes.length ? { termo: termos[0], opcoes } : undefined;
      return { compra: { ...compra, oferta }, resposta: { mensagens } };
    });
    if (!gravada) return "Não consegui retomar essa consulta. Pode me dizer quais produtos você quer consultar?";
    return { mensagens: gravada.mensagens, ...(opcoes.length && { acompanharOferta: true }) };
  }
  return { mensagens, ...(opcoes.length && { acompanharOferta: true }) };
}
