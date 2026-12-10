import { mensagensDeFaltaConfirmada } from "../agent/consulta-estoque";
import { digest } from "../agent/message";
import { avisoTransferenciaHumana, type ContinuidadeEstoque, type DetalhesConsultaEstoque, type RespostaGerada } from "../agent/providers";
import type { BancoSql } from "../db/porta";
import { registrarConsultaAssistida } from "./compra-assistida/fluxo";
import { atualizarCompraAssistida, type CompraAssistida } from "./compra-assistida/repositorio";
import { descricaoComercial, separadorDeProduto } from "./continuidade";
import { buscarProdutoComercial } from "./consulta-comercial";
import { mensagensDeApresentacoes } from "./escolha-apresentacao";
import { registrarConsultaLocal, textoDaOferta } from "./oferta-local";
import type { consultarEstoqueTekFarma } from "./tekfarma/catalogo";
import { opcoesDaOfertaTekFarma } from "./tekfarma/resposta";

type Opcao = { descricao: string; texto: string; produtoId?: string; idExterno?: string; precoUnitario?: string;
  quantidadeSolicitada?: number; acrescentar?: true };
type Grupo = { termo: string; opcoes: Opcao[]; temMais: boolean; externa?: true; aviso?: string; falhou?: true };
const limiteApresentacoes = 8;

async function consultarGrupo(banco: BancoSql, termo: string, consultarExterno: typeof consultarEstoqueTekFarma,
  descricoesConhecidas: readonly string[], detalhes?: DetalhesConsultaEstoque): Promise<Grupo> {
  const resultado = await buscarProdutoComercial(banco, termo, consultarExterno, { descricoesConhecidas });
  const pedido = detalhes?.inclusoes?.find(item => item.termo === termo);
  const escolha = { quantidadeSolicitada: pedido?.quantidade, acrescentar: pedido?.somar };
  if (resultado.estado === "disponivel" && resultado.fonte === "local") {
    return { termo, temMais: resultado.total > limiteApresentacoes,
      opcoes: resultado.ofertados.map(p => ({ descricao: descricaoComercial(p), texto: textoDaOferta(p), produtoId: p.id,
        precoUnitario: p.promocional ?? p.preco, ...escolha })) };
  }
  if (resultado.estado === "disponivel") {
    const opcoes = opcoesDaOfertaTekFarma(resultado.produtos, resultado.referencias);
    if (opcoes.length) return { termo, externa: true, temMais: resultado.temMais === true,
      opcoes: opcoes.map(opcao => ({ ...opcao, texto: opcao.descricao, ...escolha })) };
  }
  const [falta] = mensagensDeFaltaConfirmada(termo);
  const aviso = resultado.estado === "nao_localizado" ? falta : resultado.estado === "sem_estoque"
    ? `${termo} está cadastrado, mas está sem estoque no momento.` : `Não consegui consultar a disponibilidade de ${termo} agora.`;
  return { termo, opcoes: [], temMais: false, aviso, ...(resultado.estado === "falha" && { falhou: true }) };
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
  return [...linhas, ...avisos].join("\n");
}

export async function consultarProdutosDaLista(banco: BancoSql, conversaId: string,
  origem: Parameters<typeof atualizarCompraAssistida>[2], termos: string[], consultarExterno: typeof consultarEstoqueTekFarma,
  continuidade?: ContinuidadeEstoque, detalhes?: DetalhesConsultaEstoque, descricoesConhecidas: readonly string[] = []): Promise<RespostaGerada> {
  const resultados = await Promise.all(termos.map(termo => consultarGrupo(banco, termo, consultarExterno, descricoesConhecidas, detalhes)));
  const grupos = limitarApresentacoes(resultados);
  await Promise.all(grupos.map(grupo => registrarConsultaLocal(banco, conversaId, grupo.termo, digest(`${origem.identidade}:${grupo.termo}`),
    grupo.opcoes.flatMap(opcao => opcao.produtoId ?? []))));
  const opcoesDetalhes = grupos.flatMap(grupo => grupo.opcoes.map(({ descricao, produtoId, idExterno, precoUnitario, quantidadeSolicitada, acrescentar }) =>
    ({ descricao, produtoId, idExterno, precoUnitario, quantidadeSolicitada, acrescentar })));
  const opcoes = opcoesDetalhes.map(opcao => opcao.descricao);
  if (!opcoes.length && grupos.some(grupo => grupo.falhou))
    return continuidade ? { mensagens: [avisoTransferenciaHumana], transferirEstoque: true, motivoEstoque: "falha_atendimento" }
      : { mensagens: [], transferirEstoque: true, motivoEstoque: "estoque_tekfarma" };

  const lista = textoDaLista(grupos);
  const mensagens = grupos.some(grupo => grupo.opcoes.length > 1) ? mensagensDeApresentacoes(lista)
    : [opcoes.length ? `Temos estas opções disponíveis:\n${lista}` : lista];
  if (continuidade?.compraAssistida || grupos.some(grupo => grupo.externa && grupo.opcoes.length)) {
    const gravada = await atualizarCompraAssistida(banco, conversaId, origem, anterior => {
      const ativa = anterior && anterior.fase !== "encaminhada" ? anterior : { fase: "montando", itens: [] } satisfies CompraAssistida;
      const compra = grupos.reduce<CompraAssistida>((atual, grupo) => registrarConsultaAssistida(atual,
        grupo.opcoes.length ? { termo: grupo.termo, opcoes: grupo.opcoes.map(p => p.descricao),
          opcoesDetalhes: opcoesDetalhes.filter(p => grupo.opcoes.some(opcao => opcao.descricao === p.descricao)) } : undefined,
        grupo.opcoes.length ? undefined : grupo.termo), ativa);
      const oferta = opcoes.length ? { termo: termos[0], opcoes, opcoesDetalhes } : undefined;
      return { compra: { ...compra, oferta }, resposta: { mensagens } };
    });
    if (!gravada) return "Não consegui retomar essa consulta. Pode me dizer quais produtos você quer consultar?";
    return { mensagens: gravada.mensagens, ...(opcoes.length && { acompanharOferta: true }) };
  }
  return { mensagens, ...(opcoes.length && { acompanharOferta: true }) };
}
