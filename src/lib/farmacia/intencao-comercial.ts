import { limparMarcadoresDeAcrescimo, pediuFecharCompra, quantidadeCurtaDoPedido, separarPedidoComAcrescimo } from "./fala-pedido";
import { trechoDaPerguntaDePreco } from "./pergunta-preco";

export type ItemMencionado = { termo: string; quantidade?: number; somar?: true };
type PedidoDeProdutos = { itens: ItemMencionado[]; termoComposto?: string };
export type IntencaoComercial =
  | ({ tipo: "consultar_disponibilidade" } & PedidoDeProdutos)
  | ({ tipo: "consultar_preco" } & PedidoDeProdutos)
  | ({ tipo: "adicionar"; verificarDisponibilidade?: true } & PedidoDeProdutos)
  | ({ tipo: "manter_itens" } & PedidoDeProdutos)
  | { tipo: "consultar_total" }
  | { tipo: "preco_sem_alvo" }
  | { tipo: "atendimento_humano" }
  | { tipo: "finalizar" };

const saudacao = /^(?:(?:oi+|ola|bom dia|boa tarde|boa noite|e agora)[ ,.!:]+)+/u;
const artigo = /^(?:o|a|os|as|do|da|dos|das) /u;
const pedido = /^(?:(?:sim|pronto|certo)[, ]+)?(?:eu )?(?:(?:quero(?: comprar)?|gostaria de|vou (?:levar|querer)|pode colocar|pode ser) +)?(?<verbo>adicione|adicionar|acrescente|acrescentar|inclua|incluir|coloque) +|^(?:(?:sim|pronto|certo)[, ]+)?(?:eu )?(?:quero(?: comprar)?|gostaria de|vou (?:levar|querer)|pode colocar|pode ser) +/u;
const manter = /^(?:(?:sim|pronto|certo)[, ]+)?(?:eu )?(?:(?:so|somente|apenas) (?:quero|vou levar)|(?:quero|vou levar|deixe|mantenha|pode deixar|pode manter|ficar com) (?:so|somente|apenas)|(?:so|somente|apenas)(?= (?:a|o|as|os) )) +/u;
const alternativa = /^(?:(?:e )?tambem |(?:e )?eu )?/u;
const perguntaInicio = /^(?:(?:eu quero|e tambem|e)[,.: ]+)?(?:(?:queria saber se|gostaria de saber se|sabe se) )?(?:(?:voces?|vcs?|a farmacia) )?(?:(?:por acaso )?(?:tem|teria|ha)(?: disponivel)?|(?:pode|podem|poderia|poderiam) (?:me dizer se tem|verificar|consultar)|consultar|(?:estou )?(?:procurando|buscando)(?: por)?|procuro|busco) +/u;
const perguntaFim = /(?:[,;] ?| )(?:(?:voces?|vcs?|a farmacia) (?:tem|teriam|tem disponivel)|(?:tem|teria|esta disponivel)(?: (?:hoje|ai|no estoque|em estoque))?)$/u;
const quantidadeNoInicio = /^(?:(?<mais>mais) )?(?<qtd>\d{1,4}|um|uma|dois|duas|tres|quatro|cinco)(?: (?:embalag(?:em|ens)|caixas?|unidades?)(?: de)?)? +(?<termo>.+)$/u;
const medidaNoInicio = /^(?:mcg|mg|g|ml|l|ui|u|%)(?:\b|\/)/u;
const codigoDeclarado = /^(?:(?:o |a )?(?:produto|medicamento) (?:com (?:o )?)?)?(?:codigo(?: (?:de barras|do produto))?|ean|sku|plu)(?:\s*:\s*|\s+)([\p{L}\p{N}_.-]{1,60})$/u;
const substantivoGenerico = /^(?:(?:uma?|algum(?:a)?|outro|outra|mais) )?(?:(?:remedios?|medicamentos?|produtos?|itens?)(?:$| (?:da|do|das|dos|que|nao|pra|para|qualquer)\b)|(?:coisa|opcao|pedido|compra|carrinho|lista|isso|esse|essa|algo|estoque|frete|entrega|retirada|motoboy|pagamentos?|cartao|credito|debito|maquininha|dinheiro|pix|troco|receitas?|atendimento|validade|reembolso|devolucao|troca|desconto|prazo|horarios?|ajuda|suporte)(?: |$))/u;
const marcadoresDeFrase = /\b(?:quero|queria|gostaria|preciso|voces|voce|podem|pode|passa|mandar|consultar|informar|comprar|adicionar|incluir|acrescentar|manter|tirar|remover|retirar|finalizar|fechar|confirmar|concluir|quando|qual|quanto|por que|porque|obrigad[oa]|bom dia|boa tarde|boa noite|por favor|tem|teria|ha|fala comigo|me ajuda|aceitam)\b/u;
const inicioApresentacao = /^(?:de |com |sem |para )?(?:\d|(?:gotas?|capsulas?|comprimidos?|liquido|solucao|suspensao|xarope|spray|creme|pomada|gel|infantil|adulto|efervescente|revestid[oa]s?|sodic[oa]s?|sache|ampolas?|frascos?|caixas?|embalagens?)\b)/u;
const pedidoDeTotal = /\b(?:total|tudo|meu pedido|o pedido|do pedido|da compra|do carrinho|da lista|dos itens|dos produtos|esses itens)\b/u;
const alvoTotal = /^(?:(?:o|a|os|as|meu|minha|esse|essa|esses|essas) )?(?:pedido|compra|carrinho|lista|itens|produtos|tudo|total)(?: (?:todo|toda|inteiro|inteira|geral|final))?$/u;
const pedidoParaFalar = /^(?:(?:eu )?(?:quero|queria|gostaria de|preciso|posso|poderia) )?(?:falar|falr|conversar) (?:com |c\/ *)/u;
const pedidoParaTransferir = /^(?:(?:voce )?pode(?:m|ria)? )?(?:me )?(?:passa(?:r)?|passe|transfere|transfira|transferir|encaminha(?:r)?|encaminhe) (?:para|pra|pro) /u;
const pedidoDePessoa = /^(?:(?:eu )?(?:quero|queria|gostaria de|preciso de)|(?:voces? )?(?:tem|teria|ha)|chame|chama) /u;
const pessoaDoAtendimento = /^(?:(?:o|a|um|uma|algum|alguma|seu|sua) )?(?:alguem|farmaceutic[oa]|atendente|responsavel|vendedor(?:a)?|hospede|gerente|supervisor(?:a)?|(?:ser )?human[oa]|pessoa|equipe|setor (?:de )?(?:atendimento|vendas)|atendimento humano)\b/u;

export function normalizarFalaComercial(texto: string) {
  return texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[‐‑‒–—]/gu, "-")
    .trim().replace(/[?!.]+$/u, "").replace(/\s+/gu, " ");
}

function limparCortesia(texto: string) {
  return texto.replace(saudacao, "").replace(/(?:[, ]+por favor|[, ]+se puder)$/u, "").trim();
}

function limparDisponibilidade(texto: string) {
  return texto.replace(/(?:[, ]+(?:em estoque|no estoque|disponivel|hoje|ai))+$/u, "").trim();
}

function termoNominal(trecho: string): string | undefined {
  const termo = limparMarcadoresDeAcrescimo(limparCortesia(trecho)).replace(artigo, "").replace(/^[ ,:;]+|[ ,:;]+$/gu, "");
  const codigo = codigoDeclarado.exec(termo)?.[1];
  if (codigo) return codigo;
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ./,'’+%()×-]{1,119}$/u.test(termo) || /^\d{1,4}$/u.test(termo)) return;
  if (substantivoGenerico.test(termo) || marcadoresDeFrase.test(termo) || /^(?:do|da|com|sem|para|pra|que|sim|nao|certo|ok|tudo|agora|codigo|ean|sku|plu)\b/u.test(termo)) return;
  // Alguns nomes chegam separados pelo reconhecimento de fala. O catálogo decide se há correspondência.
  if (/^de\b/u.test(termo) && !/^de \p{L}{3,}(?: e \p{L}+)?$/u.test(termo)) return;
  if (/\b(?:pra|ou|para (?:dor|febre|tosse|mim|gripe|sentir|tratar|melhorar|dormir|uma pessoa))\b/u.test(termo)) return;
  return termo;
}

function lerItem(trecho: string, itemDeCompra: boolean, somar = false): ItemMencionado | undefined {
  const inicial = limparMarcadoresDeAcrescimo(trecho).replace(alternativa, "").trim();
  const comando = itemDeCompra ? pedido.exec(inicial) : undefined;
  const nomeQuantidade = inicial.slice(comando?.[0].length ?? 0).replace(artigo, "");
  const quantidade = quantidadeNoInicio.exec(nomeQuantidade)?.groups;
  const separouQuantidade = quantidade && !medidaNoInicio.test(quantidade.termo);
  const trechoDoNome = separouQuantidade ? quantidade.termo.replace(/ (?:so|apenas|somente)$/u, "") : nomeQuantidade;
  const termo = termoNominal(trechoDoNome);
  if (!termo) return;
  const unidades = separouQuantidade ? quantidadeCurtaDoPedido(quantidade.qtd)?.quantidade : undefined;
  const acumular = itemDeCompra && (somar || Boolean(comando?.groups?.verbo) || Boolean(quantidade?.mais));
  return { termo, ...(unidades !== undefined && { quantidade: unidades }), ...(acumular && { somar: true }) };
}

function lerProdutos(trecho: string, itemDeCompra = false, somar = false): PedidoDeProdutos | undefined {
  const original = limparMarcadoresDeAcrescimo(limparCortesia(trecho));
  const partes = original.split(/(\s+e\s+|\s*;\s*|,\s+(?=\p{L}))/u);
  const blocos = [partes[0]];
  for (let indice = 1; indice < partes.length; indice += 2) {
    const [delimitador, parte] = partes.slice(indice, indice + 2);
    const item = lerItem(parte, itemDeCompra);
    if (!item || (item.quantidade === undefined && inicioApresentacao.test(parte))) {
      blocos[blocos.length - 1] += delimitador + parte;
    } else blocos.push(parte);
  }
  const itens = blocos.map(bloco => lerItem(bloco, itemDeCompra, somar));
  if (!itens.length || itens.some(item => !item)) return;
  const nomes = itens.filter((item): item is ItemMencionado => Boolean(item));
  const termoComposto = nomes.length > 1 && /\se\s/u.test(original) && nomes.slice(1).every(item => item.quantidade === undefined)
    ? lerItem(original, itemDeCompra)?.termo : undefined;
  return { itens: nomes, ...(termoComposto && { termoComposto }) };
}

function interpretarPreco(fala: string): IntencaoComercial | undefined {
  const expressao = trechoDaPerguntaDePreco(fala);
  if (!expressao) return;
  if (pedidoDeTotal.test(expressao) && !/\b(?:valor|preco) (?:d[aoe]|dess[ea]) \p{L}/u.test(expressao)) return { tipo: "consultar_total" };
  const assuntoAntes = fala.endsWith(expressao) ? /^(.+),\s*$/u.exec(fala.slice(0, -expressao.length))?.[1] : undefined;
  const nome = /\b(?:preco|valor) (?:(?:unitario|de venda) )?(?:d[aoe]|dess[ea]) (.+)$/u.exec(expressao)?.[1]
    ?? /\b(?:quanto|qto)(?: (?:que|voces?))? (?:custam?|e|ficam?|sai|ta|esta|cobram?|vai (?:custar|ficar|sair|dar)) (?:(?:pelo|pela|por) )?(.+)$/u.exec(expressao)?.[1]
    ?? assuntoAntes;
  if (!nome) return pedidoDeTotal.test(expressao) ? { tipo: "consultar_total" } : { tipo: "preco_sem_alvo" };
  if (alvoTotal.test(nome) || (pedidoDeTotal.test(nome) && !/\d/u.test(nome))) return { tipo: "consultar_total" };
  const produtos = lerProdutos(nome);
  return produtos ? { tipo: "consultar_preco", ...produtos } : { tipo: "preco_sem_alvo" };
}

function pediuAtendimentoHumano(fala: string) {
  return fala.split(/[.!?,;]+/u).some(trecho => {
    const frase = trecho.trim().replace(/^(?:e|mas|agora) /u, "");
    const inicio = pedidoParaFalar.exec(frase) ?? pedidoParaTransferir.exec(frase) ?? pedidoDePessoa.exec(frase);
    return inicio ? pessoaDoAtendimento.test(frase.slice(inicio[0].length)) : /^(?:atendimento|atendente) humano$/u.test(frase);
  });
}

function interpretarFalaComercial(texto: string): IntencaoComercial | undefined {
  const fala = limparCortesia(normalizarFalaComercial(texto));
  if (pediuFecharCompra(fala)) return { tipo: "finalizar" };
  const preco = interpretarPreco(fala);
  if (preco) return preco;
  if (pediuAtendimentoHumano(fala)) return { tipo: "atendimento_humano" };

  const somente = manter.exec(fala);
  if (somente) {
    const produtos = lerProdutos(fala.slice(somente[0].length), true);
    return produtos && { tipo: "manter_itens", ...produtos };
  }

  const compra = pedido.exec(fala);
  if (compra && !separarPedidoComAcrescimo(fala)) {
    const parte = fala.slice(compra[0].length);
    const verificarDisponibilidade = perguntaFim.test(parte);
    const conteudo = limparDisponibilidade(parte.replace(perguntaFim, ""));
    const produtos = lerProdutos(conteudo, true, Boolean(compra.groups?.verbo));
    return produtos && { tipo: "adicionar", ...produtos, ...(verificarDisponibilidade && { verificarDisponibilidade: true }) };
  }

  const perguntouNoInicio = perguntaInicio.test(fala);
  const perguntouNoFim = perguntaFim.test(fala);
  if (perguntouNoInicio || perguntouNoFim) {
    const conteudo = limparDisponibilidade(perguntouNoInicio ? fala.replace(perguntaInicio, "") : fala.replace(perguntaFim, ""));
    const produtos = lerProdutos(conteudo);
    return produtos && { tipo: "consultar_disponibilidade", ...produtos };
  }
}

/** Leitura comercial sem inferir SKU, preço, estoque ou quantidade que o cliente não informou. */
export function interpretarIntencaoComercial(texto: string, fragmentos?: readonly string[]): IntencaoComercial | undefined {
  if (!fragmentos || fragmentos.length < 2) return interpretarFalaComercial(texto);

  const intencoes = fragmentos.filter(parte => limparCortesia(`${normalizarFalaComercial(parte)} `))
    .map(interpretarFalaComercial);
  const preco = intencoes.find(parte => parte?.tipo === "consultar_preco" || parte?.tipo === "consultar_total" || parte?.tipo === "preco_sem_alvo");
  const humano = intencoes.find(parte => parte?.tipo === "atendimento_humano");
  if (preco || humano) return preco ?? humano;

  if (intencoes.length && intencoes.every(parte => parte?.tipo === "consultar_disponibilidade")) {
    if (intencoes.length === 1) return intencoes[0];
    if (!intencoes.some(parte => parte.termoComposto)) {
      const itens = new Map(intencoes.flatMap(parte => parte.itens.map(item => [item.termo, item] as const)));
      return { tipo: "consultar_disponibilidade", itens: [...itens.values()] };
    }
  }
  return interpretarFalaComercial(texto);
}

/** O modelo pode reconhecer a operação, mas o termo precisa se apoiar na mensagem atual. */
export function termoDeProdutoDeclarado(texto: string, sugestao: string) {
  const termo = termoNominal(normalizarFalaComercial(sugestao));
  if (!termo) return;
  const intencao = interpretarIntencaoComercial(texto);
  if (intencao) return "itens" in intencao && intencao.itens.some(item => item.termo === termo) ? termo : undefined;

  const fala = limparCortesia(normalizarFalaComercial(texto));
  const nominal = termoNominal(fala.replace(/^e (?:tambem )?/u, ""));
  return nominal === termo && fala.split(" ").length <= 8 ? termo : undefined;
}

export const codigoNoFimDaPergunta = /(?:^|\s)(?:c[oó]digo(?:\s+de\s+barras)?|ean|sku|plu)(?:\s*:\s*|\s+)[\p{L}\p{N}_.-]{1,60}[?!.]*$/iu;

export function produtoDaConsultaCurta(normalizado: string, texto: string) {
  const operacao = /^e (?:tambem )?(?:atendimento|cancelamento|descontos?|devolucao|endereco|entrega|estoque|frete|garantia|horarios?|motoboy|pagamento|parcelamento|posologia|precos?|prescricao|receitas?|reembolso|retirada|trocas?|validade)$/u;
  if (operacao.test(normalizado)) return;
  const termo = /^e(?:\s+tamb[eé]m)?\s+(\p{L}{5,38})\s*\?+$/iu.exec(texto.trim())?.[1];
  return termo && termoDeProdutoDeclarado(texto, termo);
}
