import {
  destinatarioInformado, enderecoInformado, formaMencionada, perguntaDestinatario, perguntaEndereco, respostaChavePix,
} from "../pagamento";
import {
  LIMITE_CONSULTAS_COMPRA_ASSISTIDA, LIMITE_ITENS_COMPRA_ASSISTIDA, LIMITE_QUANTIDADE_COMPRA_ASSISTIDA, type CompraAssistida,
} from "./repositorio";
import { limparMarcadoresDeAcrescimo, pediuAlgoMais, pediuFecharCompra, perguntaAcrescimoPendente, quantidadeCurtaDoPedido, respondeuSoIsso, separarPedidoComAcrescimo } from "../fala-pedido";
import { chaveDaApresentacao, correspondeApresentacao, indiceDaApresentacaoExibida, perguntaApresentacao } from "../escolha-apresentacao";
import { resolverReferenciasCarrinho, type ReferenciaCarrinho } from "../referencias-carrinho";

type Selecao = { termo: string; quantidade?: number; acrescentar: boolean };
type OpcoesDaSelecao = { acrescentar?: boolean; finalizar?: boolean; adicionarDepois?: true };
type Decisao = { compra: CompraAssistida; resposta: { mensagens: string[]; encaminharEntrega?: true } };
type Consulta = NonNullable<CompraAssistida["oferta"]>;

const perguntaQuantidade = "Quantas embalagens você deseja?";
const perguntaAcrescimo = "Deseja acrescentar mais algum produto ou finalizar?";
const perguntaPagamento = "Qual forma de pagamento você prefere: Pix, dinheiro ou cartão?";
const perguntaProduto = "Qual produto você deseja acrescentar?";
const perguntaConfirmacao = "Confirma esses itens para finalizar o pedido?";
const perguntaConsultados = "Quer incluir algum dos produtos consultados ou seguir só com os itens anotados?";
const perguntaRevisao = "Certo. Qual item você quer acrescentar, retirar ou ajustar?";

const sim = /^(?:sim|quero|quero sim|isso|isso mesmo|pode|pode ser|pode anotar|quero fazer (?:o )?pedido|quero so (?:esse|essa|isso)(?: mesmo| mesma)?)$/u;
const nao = /^(?:nao|nao precisa(?: de mais nada)?|nao quero mais nada|nao[, ]+nao preciso de mais nada|nada mais|sem mais)$/u;
const confirmacaoVaga = /^(?:ok(?:[, ]+(?:obrigad[oa]|valeu))?|okay|certo|beleza|obrigad[oa]|valeu|tudo certo)$/u;
const adicionar = /^(?:(?:sim[, ]+|eu )?(?:(?:quero|gostaria de|vou) )?)?(?:acrescentar|adicionar|incluir|consultar)(?: mais| (?:mais )?(?:alguma coisa|algo|outro produto|outra coisa|outro medicamento))?$|^(?:outro produto|outro medicamento|outra coisa)$/u;
const novaConsulta = /^(?:(?:voces?|a farmacia) )?(?:tem|teria|vende|pode consultar) [\p{L}\p{N}]/u;
const confirmaItens = /^(?:sim(?:[, ]+(?:confirmo|esta (?:tudo )?certo|pode (?:confirmar|seguir)|isso mesmo))?|confirmo(?: os itens| o pedido)?|esta (?:tudo )?certo|correto|pode (?:confirmar|seguir)|isso mesmo)$/u;
const somenteAnotados = /^(?:(?:quero|pode|vamos) )?(?:seguir|ficar|fechar|finalizar)?\s*(?:so|somente|apenas) (?:com )?(?:os )?itens anotados$/u;

function normalizar(texto: string) {
  return texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim().replace(/[?!.]+$/u, "").replace(/\s+/gu, " ");
}

function responder(compra: CompraAssistida, ...mensagens: string[]): Decisao {
  return { compra, resposta: { mensagens } };
}

function opcoesParaEscolha(oferta: Consulta | undefined) {
  return oferta?.opcoes.map((descricao, indice) =>
    !oferta.indicesEmEscolha || oferta.indicesEmEscolha.includes(indice) ? descricao : undefined) ?? [];
}

function pedirOpcao(compra: CompraAssistida) {
  const lista = opcoesParaEscolha(compra.oferta).flatMap((descricao, indice) => descricao ? [`${indice + 1}. ${descricao}`] : []).join("\n");
  return responder(compra, `${perguntaApresentacao}\n${lista}`);
}

function resumoDosItens(compra: CompraAssistida) {
  const itens = compra.itens.map(({ descricao, quantidade }) => `${quantidade} × ${descricao}`);
  return ["Itens anotados:", ...itens].join("\n");
}

function manterItens(compra: CompraAssistida, referencias: readonly ReferenciaCarrinho[], escolha?: string): Decisao {
  if (!compra.itens.length || !referencias.length || referencias.length > LIMITE_ITENS_COMPRA_ASSISTIDA) {
    return responder(compra, "Informe os itens anotados que você quer manter.");
  }
  const linhas = compra.itens.map(({ descricao }, indice) => ({ descricao, chave: String(indice) }));
  const resultado = resolverReferenciasCarrinho(linhas, referencias, escolha);
  if (resultado.tipo === "ausente") {
    return responder(compra, `Não encontrei “${resultado.termo}” nos itens anotados. Informe quais itens da lista quer manter.`);
  }
  if (resultado.tipo === "ambiguo") {
    const lista = resultado.opcoes.map(({ descricao }, indice) => `${indice + 1}. ${descricao}`).join("\n");
    return responder({ ...compra, edicaoPendente: resultado.referencias },
      `Qual apresentação de ${resultado.termo} você quer manter? Responda com o número ou a apresentação.\n${lista}`);
  }
  const manter = new Set(resultado.chaves);
  const atualizada = { ...compra, itens: compra.itens.filter((_, indice) => manter.has(String(indice))),
    edicaoPendente: undefined, consultasPendentes: undefined, oferta: undefined };
  return iniciarConfirmacao(atualizada, "Estes são os itens que ficaram na sua lista.");
}

function mesmasOpcoes(a: Consulta, b: Consulta) {
  const opcoes = new Set(a.opcoes.map(chaveDaApresentacao));
  return a.opcoes.length === b.opcoes.length && b.opcoes.every(opcao => opcoes.has(chaveDaApresentacao(opcao)));
}

function pendentesDaCompra(compra: CompraAssistida) {
  const pendentes = [...(compra.consultasPendentes ?? [])];
  const { oferta } = compra;
  if (oferta && !pendentes.some(consulta => mesmasOpcoes(consulta, oferta))) pendentes.push(oferta);
  const itens = new Set(compra.itens.map(item => chaveDaApresentacao(item.descricao)));
  return pendentes.filter(consulta => !consulta.opcoes.some(opcao => itens.has(chaveDaApresentacao(opcao))));
}

export function registrarConsultaAssistida(compra: CompraAssistida, oferta: Consulta | undefined, termoFalhou?: string): CompraAssistida {
  const termo = oferta?.termo ?? termoFalhou;
  const mesmaConsulta = (consulta: Consulta) => Boolean(termo && chaveDaApresentacao(consulta.termo) === chaveDaApresentacao(termo));
  const anteriores = pendentesDaCompra(compra).filter(consulta =>
    !mesmaConsulta(consulta) && (!oferta || !mesmasOpcoes(consulta, oferta)));
  const ofertaAnteriorFalhou = !oferta && compra.oferta && mesmaConsulta(compra.oferta);
  const atualizada = { ...compra, oferta, consultasPendentes: anteriores,
    ...(ofertaAnteriorFalhou && { selecao: undefined, adicionarDepois: undefined }) };
  const pendentes = pendentesDaCompra(atualizada).slice(-LIMITE_CONSULTAS_COMPRA_ASSISTIDA);
  if (!oferta && compra.conferindoConsultas && !pendentes.length) {
    return { ...atualizada, conferindoConsultas: undefined, consultasPendentes: undefined };
  }
  return { ...atualizada, consultasPendentes: pendentes.length ? pendentes : undefined,
    ...(oferta && { fase: "montando", selecao: undefined, adicionarDepois: undefined,
      confirmandoItens: undefined, conferindoConsultas: undefined }) };
}

function iniciarConfirmacao(compra: CompraAssistida, ...mensagens: string[]): Decisao {
  const pendentes = pendentesDaCompra(compra);
  const base: CompraAssistida = { ...compra, fase: "montando", oferta: undefined, selecao: undefined, adicionarDepois: undefined };
  if (pendentes.length) {
    const nomes = pendentes.map(({ opcoes }) => {
      const primeira = opcoes[0].length > 200 ? `${opcoes[0].slice(0, 200)}…` : opcoes[0];
      const outras = opcoes.length > 1 ? " e outras apresentações" : "";
      return `- ${primeira}${outras}`;
    }).join("\n");
    return responder({ ...base, confirmandoItens: undefined, conferindoConsultas: true, consultasPendentes: pendentes },
      ...mensagens, `Você também consultou estes produtos:\n${nomes}\n\nQuer incluir algum deles ou seguir só com os itens anotados?`);
  }
  return responder({ ...base, conferindoConsultas: undefined, confirmandoItens: true, consultasPendentes: undefined },
    ...mensagens, resumoDosItens(base), perguntaConfirmacao);
}

function coletarEntrega(compra: CompraAssistida, ...mensagens: string[]): Decisao {
  const base = { ...compra, oferta: undefined, selecao: undefined, adicionarDepois: undefined,
    consultasPendentes: undefined, conferindoConsultas: undefined, confirmandoItens: undefined };
  if (!base.endereco) return responder({ ...base, fase: "endereco" }, ...mensagens, perguntaEndereco);
  if (!base.destinatario) return responder({ ...base, fase: "destinatario" }, ...mensagens, perguntaDestinatario);
  return responder({ ...base, fase: "pagamento" }, ...mensagens, perguntaPagamento);
}

function selecionar(compra: CompraAssistida, descricao: string, quantidade: number | undefined,
  { acrescentar = false, finalizar, adicionarDepois }: OpcoesDaSelecao = {}) {
  const dados = compra.oferta?.opcoesDetalhes?.find(opcao => opcao.descricao === descricao);
  const somar = acrescentar || (quantidade === undefined && dados?.acrescentar === true);
  quantidade ??= dados?.quantidadeSolicitada;
  const selecionada: CompraAssistida = { ...compra, selecao: { descricao, acrescentar }, adicionarDepois,
    conferindoConsultas: undefined, confirmandoItens: undefined };
  if (quantidade === undefined) return responder(selecionada, `${descricao}. ${perguntaQuantidade}`,
    ...(adicionarDepois ? [perguntaAcrescimoPendente] : []));

  const novaIdentidade = dados?.produtoId ?? dados?.idExterno;
  const indice = compra.itens.findIndex(item => {
    const anterior = item.produtoId ?? item.idExterno;
    return novaIdentidade && anterior ? novaIdentidade === anterior : chaveDaApresentacao(item.descricao) === chaveDaApresentacao(descricao);
  });
  if (indice < 0 && compra.itens.length >= LIMITE_ITENS_COMPRA_ASSISTIDA) {
    return responder({ ...selecionada, selecao: undefined, oferta: undefined, adicionarDepois: undefined },
      `Anotei até ${LIMITE_ITENS_COMPRA_ASSISTIDA} produtos nesta solicitação. Deseja finalizar com os itens anotados?`);
  }
  const total = quantidade + (indice >= 0 && somar ? compra.itens[indice].quantidade : 0);
  if (!Number.isInteger(quantidade) || quantidade < 1 || total > LIMITE_QUANTIDADE_COMPRA_ASSISTIDA) {
    return responder(selecionada, `Informe uma quantidade válida de embalagens, de 1 a ${LIMITE_QUANTIDADE_COMPRA_ASSISTIDA} por item.`);
  }

  const anterior = compra.itens[indice];
  const produtoId = dados?.produtoId ?? anterior?.produtoId;
  const idExterno = dados?.idExterno ?? anterior?.idExterno;
  const precoUnitario = dados?.precoUnitario ?? anterior?.precoUnitario;
  const item = { descricao, quantidade: total, ...(produtoId && { produtoId }), ...(idExterno && { idExterno }), ...(precoUnitario && { precoUnitario }) };
  const itens = indice < 0 ? [...compra.itens, item] : compra.itens.map((anterior, posicao) => posicao === indice ? item : anterior);
  const pendentes = pendentesDaCompra({ ...compra, itens });
  const atualizada = { ...selecionada, itens, oferta: undefined, selecao: undefined, adicionarDepois: undefined,
    consultasPendentes: pendentes.length ? pendentes : undefined };
  if (finalizar && !adicionarDepois) return iniciarConfirmacao(atualizada, "Um momento.");
  return responder(atualizada, `Item anotado: ${total} × ${descricao}.`, adicionarDepois ? perguntaProduto : perguntaAcrescimo);
}

function selecionarDaConsulta(compra: CompraAssistida, oferta: Consulta, opcoes: readonly string[],
  selecao?: Selecao, adicionarDepois?: true): Decisao {
  const quantidadeSolicitada = selecao?.quantidade;
  const precisaEscolher = opcoes.length > 1 && quantidadeSolicitada !== undefined
    && quantidadeSolicitada > 0 && quantidadeSolicitada <= LIMITE_QUANTIDADE_COMPRA_ASSISTIDA;
  const indicesEmEscolha = opcoes.length > 1 && opcoes.length < oferta.opcoes.length
    ? oferta.opcoes.flatMap((descricao, indice) => opcoes.includes(descricao) ? [indice] : [])
    : undefined;
  const ofertaAtiva: Consulta = { ...oferta, indicesEmEscolha };
  if (precisaEscolher) {
    ofertaAtiva.opcoesDetalhes = oferta.opcoes.flatMap(descricao => {
      const dados = oferta.opcoesDetalhes?.find(opcao => opcao.descricao === descricao);
      return opcoes.includes(descricao)
        ? [{ ...dados, descricao, quantidadeSolicitada, acrescentar: selecao?.acrescentar ? true : undefined }]
        : dados ? [dados] : [];
    });
  }
  const ativa: CompraAssistida = { ...compra, oferta: ofertaAtiva, selecao: undefined, conferindoConsultas: undefined,
    confirmandoItens: undefined, adicionarDepois };
  return opcoes.length === 1 ? selecionar(ativa, opcoes[0], selecao?.quantidade, { acrescentar: selecao?.acrescentar, adicionarDepois })
    : pedirOpcao(ativa);
}

function selecionarConsulta(compra: CompraAssistida, termo: string, selecao: Selecao | undefined,
  adicionarDepois: true | undefined): Decisao | null {
  const candidatas = pendentesDaCompra(compra).map(oferta => ({
    oferta, opcoes: oferta.opcoes.filter(opcao => correspondeApresentacao(opcao, termo)),
  })).filter(({ opcoes }) => opcoes.length);
  if (!candidatas.length) return null;
  const [{ oferta, opcoes }] = candidatas;
  if (candidatas.length === 1) return selecionarDaConsulta(compra, oferta, opcoes, selecao, adicionarDepois);
  const unicas = Array.from(new Map(candidatas.flatMap(consulta => consulta.opcoes)
    .map(descricao => [chaveDaApresentacao(descricao), descricao])).values()).slice(0, 8);
  const detalhes = candidatas.flatMap(consulta => consulta.oferta.opcoesDetalhes ?? []);
  const reunida = { termo, opcoes: unicas, opcoesDetalhes: unicas.flatMap(descricao => detalhes.findLast(dados => dados.descricao === descricao) ?? []) };
  return selecionarDaConsulta(compra, reunida, unicas, selecao, adicionarDepois);
}

function removerItem(compra: CompraAssistida, termo: string): Decisao {
  const candidatos = compra.itens.filter(item => correspondeApresentacao(item.descricao, termo));
  if (candidatos.length !== 1) return responder(compra, "Qual item anotado você quer retirar? Informe o nome e a apresentação.");
  const [removido] = candidatos;
  const itens = compra.itens.filter(item => item !== removido);
  const atualizada: CompraAssistida = { ...compra, fase: "montando", itens, conferindoConsultas: undefined, confirmandoItens: undefined };
  return responder(atualizada, `Retirei ${removido.descricao} da lista.`, itens.length ? perguntaAcrescimo : perguntaProduto);
}

/** Decide só com opções oferecidas e dados explícitos da mensagem atual. */
export function decidirCompraAssistida(compra: CompraAssistida, texto: string, selecao?: Selecao,
  manterSomente?: readonly string[], termoComposto?: string): Decisao | null {
  if (compra.fase === "encaminhada") return null;

  const entrada = normalizar(texto);
  if (manterSomente) {
    const compostoAnotado = termoComposto && compra.itens.some(item => correspondeApresentacao(item.descricao, termoComposto));
    return manterItens(compra, (compostoAnotado ? [termoComposto] : manterSomente).map(termo => ({ termo })));
  }
  if (compra.edicaoPendente) {
    if (/^(?:cancele|cancelar) (?:a )?edicao$/u.test(entrada)) return iniciarConfirmacao({ ...compra, edicaoPendente: undefined });
    return manterItens(compra, compra.edicaoPendente, texto);
  }
  const forma = formaMencionada(texto);
  const pediuChave = /\bchave (?:d[eo] )?pix\b/u.test(entrada);
  const sobrePagamento = forma || pediuChave || /^(?:tem|aceita|recebe) pix$/u.test(entrada);
  const remover = /^(?:retire|tire|remova|remover|exclua|excluir|nao quero(?: mais)?) (?:a |o )?(.+)$/u.exec(entrada);
  if (remover && compra.itens.length && !nao.test(entrada)) return removerItem(compra, remover[1]);
  const fechamentoExplicito = pediuFecharCompra(entrada);
  const fecharPedido = fechamentoExplicito || respondeuSoIsso(entrada) || somenteAnotados.test(entrada);
  const confirmouVagamente = confirmacaoVaga.test(entrada);
  if (compra.confirmandoItens) {
    if (/^nao\b/u.test(entrada) || adicionar.test(entrada) || pediuAlgoMais(entrada)) {
      return responder({ ...compra, confirmandoItens: undefined }, perguntaRevisao);
    }
    if (confirmaItens.test(entrada) || fecharPedido) return coletarEntrega(compra);
    if (confirmouVagamente || sobrePagamento || enderecoInformado(texto)) return responder(compra, perguntaConfirmacao);
  }
  if (compra.conferindoConsultas) {
    if (nao.test(entrada) || fecharPedido) {
      return iniciarConfirmacao({ ...compra, consultasPendentes: undefined, conferindoConsultas: undefined });
    }
    if (sim.test(entrada) || adicionar.test(entrada) || pediuAlgoMais(entrada)) {
      const pendentes = pendentesDaCompra(compra);
      if (pendentes.length === 1) return selecionarDaConsulta(compra, pendentes[0], pendentes[0].opcoes);
      return responder(compra, "Qual dos produtos consultados você quer incluir?");
    }
    if (confirmouVagamente) return responder(compra, perguntaConsultados);
  }
  if (compra.fase === "montando" && compra.oferta && !compra.selecao && pediuAlgoMais(entrada))
    return responder(compra, perguntaProduto);
  if (adicionar.test(entrada)) {
    if (compra.selecao) return selecionar(compra, compra.selecao.descricao, undefined, {
      acrescentar: compra.selecao.acrescentar, adicionarDepois: true,
    });
    const pendentes = pendentesDaCompra(compra);
    return responder({ ...compra, fase: "montando", selecao: undefined, oferta: undefined, adicionarDepois: undefined,
      consultasPendentes: pendentes.length ? pendentes : undefined, confirmandoItens: undefined, conferindoConsultas: undefined }, perguntaProduto);
  }
  if (!sobrePagamento && novaConsulta.test(entrada)) return null;
  if (compra.fase !== "montando" && (confirmouVagamente || fecharPedido || confirmaItens.test(entrada))) {
    return coletarEntrega(compra);
  }
  if (compra.fase !== "montando" && !sobrePagamento && /\?\s*$/u.test(texto) && !enderecoInformado(texto)) return null;

  if (compra.fase === "endereco") {
    if (!enderecoInformado(texto)) return selecao ? null : responder(compra, perguntaEndereco);
    const endereco = texto.trim().replace(/\s+/gu, " ");
    if (/[\p{C}]/u.test(endereco)) return responder(compra, perguntaEndereco);
    return coletarEntrega({ ...compra, endereco });
  }
  if (compra.fase === "destinatario") {
    if (sobrePagamento) return responder(compra, perguntaDestinatario);
    if (selecao) return null;
    const destinatario = !enderecoInformado(texto) && destinatarioInformado(texto);
    return destinatario ? coletarEntrega({ ...compra, destinatario }) : responder(compra, perguntaDestinatario);
  }
  if (compra.fase === "pagamento") {
    if (selecao) return null;
    const pagamento = pediuChave ? undefined : forma;
    if (!pagamento) return responder(compra, perguntaPagamento);

    const preferencia = { pix: "Pix", cartao: "cartão", dinheiro: "dinheiro" }[pagamento];
    const orientacaoPix = pagamento === "pix" ? respostaChavePix() : undefined;
    return {
      compra: { ...compra, fase: "encaminhada", pagamento },
      resposta: {
        mensagens: orientacaoPix?.mensagens ?? [`Solicitação registrada. Preferência de pagamento: ${preferencia}. A equipe vai conferir os itens, informar o valor e dar continuidade à entrega.`],
        encaminharEntrega: true,
      },
    };
  }

  const oferta = compra.oferta;
  const opcoes = oferta?.opcoes ?? [];
  const atual = compra.selecao;
  if (sobrePagamento) {
    const aviso = "A equipe vai confirmar o valor e orientar o pagamento depois do fechamento.";
    const proxima = compra.conferindoConsultas ? perguntaConsultados
      : atual ? perguntaQuantidade : opcoes.length ? "Qual apresentação você deseja?" : perguntaAcrescimo;
    return responder(compra, aviso, proxima);
  }
  if (confirmouVagamente) {
    if (atual) return responder(compra, perguntaQuantidade);
    if (opcoes.length) return pedirOpcao(compra);
    return responder(compra, compra.itens.length ? perguntaAcrescimo : perguntaProduto);
  }
  if (fecharPedido && compra.itens.length && !atual) {
    return iniciarConfirmacao(compra);
  }
  if (nao.test(entrada)) {
    if (atual || opcoes.length) {
      if (compra.itens.length && !atual) return iniciarConfirmacao(compra);
      const semOferta = registrarConsultaAssistida(compra, undefined, compra.oferta?.termo);
      return responder({ ...semOferta, selecao: undefined, adicionarDepois: undefined }, compra.itens.length ? perguntaAcrescimo : perguntaProduto);
    }
    return compra.itens.length ? iniciarConfirmacao(compra) : null;
  }

  const nomeado = limparMarcadoresDeAcrescimo(entrada);
  const pedidoComAcrescimo = separarPedidoComAcrescimo(nomeado);
  const quantidade = quantidadeCurtaDoPedido(pedidoComAcrescimo ?? nomeado);
  const adicionarDepois = pedidoComAcrescimo ? true : compra.adicionarDepois;
  const aguardaVariante = { ...compra, adicionarDepois };
  const termo = selecao?.termo ?? (pedidoComAcrescimo ?? nomeado).replace(/^(?:quero )?(?:adicione|adicionar|inclua|incluir|acrescente|acrescentar) /u, "");
  const direcao = { acrescentar: selecao?.acrescentar, adicionarDepois };
  const exibidas = opcoesParaEscolha(oferta);
  const indice = indiceDaApresentacaoExibida(termo, !atual && opcoes.length > 1, opcoes);
  if (indice === "repetir") return pedirOpcao(aguardaVariante);
  if (indice !== undefined && opcoes.length) {
    const descricao = exibidas[indice];
    return descricao ? selecionar(compra, descricao, selecao?.quantidade, direcao) : pedirOpcao(aguardaVariante);
  }
  if (quantidade) {
    if (atual || opcoes.length === 1) {
      return selecionar(compra, atual?.descricao ?? opcoes[0], quantidade.quantidade, {
        finalizar: quantidade.finalizar, acrescentar: Boolean(atual?.acrescentar || quantidade.acrescentar), adicionarDepois,
      });
    }
    return quantidade.finalizar && opcoes.length > 1 ? pedirOpcao(aguardaVariante) : null;
  }
  if (sim.test(entrada) || fecharPedido) {
    if (atual || opcoes.length === 1) return selecionar(compra, atual?.descricao ?? opcoes[0], undefined, {
      acrescentar: atual?.acrescentar, adicionarDepois: fechamentoExplicito ? undefined : adicionarDepois,
    });
    if (opcoes.length > 1) return pedirOpcao(aguardaVariante);
    return compra.itens.length || fechamentoExplicito ? responder(compra, perguntaProduto) : null;
  }
  // Uma recusa em linguagem livre não conta como ordem para acrescentar itens.
  if (/^nao\b/u.test(entrada)) return responder(compra, atual ? perguntaQuantidade : opcoes.length ? "Qual apresentação você deseja?" : perguntaAcrescimo);

  const daLista = exibidas.filter((descricao): descricao is string => Boolean(descricao && correspondeApresentacao(descricao, termo)));
  const candidatas = daLista.length ? daLista : opcoes.filter(descricao => correspondeApresentacao(descricao, termo));
  if (candidatas.length === 1) return selecionar(compra, candidatas[0], selecao?.quantidade, direcao);
  if (oferta && candidatas.length > 1) return selecionarDaConsulta(compra, oferta, candidatas, selecao, adicionarDepois);
  const anotados = compra.itens.filter(item => correspondeApresentacao(item.descricao, termo, Boolean(selecao)));
  const daConsulta = selecionarConsulta(compra, termo, selecao, adicionarDepois);
  if (daConsulta && anotados.length) return responder(compra, "Qual apresentação você quer ajustar ou incluir?");
  return daConsulta ?? (anotados.length === 1 ? selecionar(compra, anotados[0].descricao, selecao?.quantidade, direcao) : null);
}
