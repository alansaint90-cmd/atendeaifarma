import assert from "node:assert/strict";
import test from "node:test";
import { decidirCompraAssistida, registrarConsultaAssistida } from "../src/lib/farmacia/compra-assistida/fluxo";
import type { CompraAssistida } from "../src/lib/farmacia/compra-assistida/repositorio";

const alfa250 = "Produto Alfa 250 mg, caixa com 20 comprimidos";
const alfa500 = "Produto Alfa 500 mg, envelope com 10 comprimidos";
const beta = "Produto Beta em gotas, 25 mL";
const endereco = "Rua do Exemplo, 123, Bairro de Teste";
const nome = "Ana Exemplo";

test("mantém somente os itens solicitados após resolver a apresentação, sem alterar as quantidades", () => {
  const tilemax = "Tilemaxy infantil susp 60 mL - paracetamol";
  const dipirona500 = "Dipirona 500 mg, caixa com 10 comprimidos";
  const dipirona50 = "Dipirona 50 mg/mL, líquida de 100 mL";
  const compra: CompraAssistida = { fase: "montando", confirmandoItens: true, itens: [
    { descricao: tilemax, quantidade: 2 }, { descricao: dipirona500, quantidade: 4 },
    { descricao: dipirona50, quantidade: 3 }, { descricao: beta, quantidade: 1 },
  ] };
  const escolha = decidirCompraAssistida(compra, "Só quero o tilemax e a dipirona", undefined, ["tilemax", "dipirona"]);
  assert.ok(escolha);
  assert.deepEqual(escolha.compra.itens, compra.itens);
  assert.match(escolha.resposta.mensagens.join(" "), /Qual apresentação de dipirona.*1\. Dipirona 500.*2\. Dipirona 50/su);
  assert.equal(escolha.compra.edicaoPendente?.length, 2);
  assert.deepEqual(decidirCompraAssistida(escolha.compra, "Quero finalizar a compra")?.compra.itens, compra.itens);

  const manteve = decidirCompraAssistida(escolha.compra, "a de 500 mg");
  assert.ok(manteve);
  assert.deepEqual(manteve.compra.itens, compra.itens.slice(0, 2));
  assert.equal(manteve.compra.confirmandoItens, true);
  assert.equal(manteve.compra.edicaoPendente, undefined);
  assert.match(manteve.resposta.mensagens.join(" "), /2 × Tilemaxy.*4 × Dipirona 500.*Confirma esses itens/su);
  assert.doesNotMatch(manteve.resposta.mensagens.join(" "), /Produto Beta|Dipirona 50 mg/u);
  assert.equal(decidirCompraAssistida(manteve.compra, "Quero finalizar a compra")?.compra.fase, "endereco");
});

test("edita apenas com referências válidas, deduplica menções e preserva o estado de confirmação", () => {
  const compra: CompraAssistida = { fase: "montando", confirmandoItens: true,
    itens: [{ descricao: alfa250, quantidade: 1 }, { descricao: beta, quantidade: 3 }] };
  const naoEncontrado = decidirCompraAssistida(compra, "Só quero Alfa e Gama", undefined, ["produto alfa", "gama"]);
  assert.deepEqual(naoEncontrado?.compra, compra);
  assert.match(naoEncontrado?.resposta.mensagens[0] ?? "", /nos itens anotados/u);
  const valido = decidirCompraAssistida(compra, "Só beta e beta", undefined, ["Produto Beta", "produto beta"]);
  assert.deepEqual(valido?.compra.itens, [compra.itens[1]]);
  assert.equal(valido?.compra.confirmandoItens, true);
});

test("uma apresentação escolhida reaproveita a quantidade pedida e o identificador do catálogo", () => {
  const produtoId = "a52fa287-0d21-4df1-95b7-d7be9895d31b";
  const compra: CompraAssistida = { fase: "montando", itens: [{ descricao: alfa500, quantidade: 3, produtoId }], oferta: {
    termo: "Produto Alfa", opcoes: [alfa250, alfa500], opcoesDetalhes: [
      { descricao: alfa250, quantidadeSolicitada: 1 },
      { descricao: alfa500, quantidadeSolicitada: 1, acrescentar: true, produtoId, precoUnitario: "19.90" },
    ],
  } };
  const escolha = decidirCompraAssistida(compra, "Quero a opção 2");
  assert.deepEqual(escolha?.compra.itens, [{ descricao: alfa500, quantidade: 4, produtoId, precoUnitario: "19.90" }]);
  assert.match(escolha?.resposta.mensagens[0] ?? "", /4 × Produto Alfa/u);
  assert.equal(compra.itens[0].quantidade, 3);
});

test("reúne opções pertinentes de consultas anteriores e mantém a quantidade até a escolha", () => {
  const compra: CompraAssistida = { fase: "montando", itens: [], consultasPendentes: [
    { termo: "produto alfa", opcoes: [alfa250, alfa500] },
    { termo: "lista", opcoes: [beta, alfa250] },
  ] };
  const escolha = decidirCompraAssistida(compra, "Quero duas unidades de Produto Alfa", { termo: "produto alfa", quantidade: 2, acrescentar: false });
  assert.ok(escolha);
  assert.deepEqual(escolha.compra.oferta?.opcoes, [alfa250, alfa500]);
  assert.doesNotMatch(escolha.resposta.mensagens[0], /Produto Beta/u);
  const escolhida = decidirCompraAssistida(escolha.compra, "Opção 2");
  assert.deepEqual(escolhida?.compra.itens, [{ descricao: alfa500, quantidade: 2 }]);
});

test("oferta com variantes pede escolha e quantidade, sem incluir item automaticamente", () => {
  const inicial: CompraAssistida = { fase: "montando", itens: [], oferta: { termo: "produto alfa", opcoes: [alfa250, alfa500] } };
  const confirmou = decidirCompraAssistida(inicial, "Sim!");
  assert.ok(confirmou);
  assert.deepEqual(confirmou.compra.itens, []);
  assert.match(confirmou.resposta.mensagens[0], /Qual dessas opções.*\n1\. .*250 mg.*\n2\. .*500 mg/u);
  assert.equal(confirmou.resposta.encaminharEntrega, undefined);

  const escolheu = decidirCompraAssistida(confirmou.compra, "Quero a opção 2!");
  assert.ok(escolheu);
  assert.deepEqual(escolheu.compra.selecao, { descricao: alfa500, acrescentar: false });
  assert.deepEqual(escolheu.compra.itens, []);
  assert.match(escolheu.resposta.mensagens[0], /Quantas embalagens/u);

  const informou = decidirCompraAssistida(escolheu.compra, "duas caixas");
  assert.ok(informou);
  assert.deepEqual(informou.compra.itens, [{ descricao: alfa500, quantidade: 2 }]);
  assert.equal(informou.compra.oferta, undefined);
  assert.match(informou.resposta.mensagens[1], /acrescentar mais algum produto/u);
  assert.deepEqual(inicial.itens, []);
});

test("respostas à nova pergunta pedem quantidade ou próximo produto sem anotar a oferta sozinha",()=>{
  const compra:CompraAssistida={fase:"montando",itens:[],oferta:{termo:"produto alfa",opcoes:[alfa250]}};
  const soEste=decidirCompraAssistida(compra,"É só isso mesmo.");
  assert.equal(soEste?.compra.selecao?.descricao,alfa250);
  assert.deepEqual(soEste?.compra.itens,[]);
  assert.match(soEste?.resposta.mensagens[0]??"",/Quantas embalagens/);

  const acrescentar=decidirCompraAssistida(compra,"Gostaria de algo mais");
  assert.deepEqual(acrescentar?.compra,compra);
  assert.deepEqual(acrescentar?.resposta.mensagens,["Qual produto você deseja acrescentar?"]);
});

test("aceita o número da lista e aguarda a quantidade depois da escolha", () => {
  const compra: CompraAssistida = { fase: "montando", itens: [], oferta: { termo: "produto alfa", opcoes: [alfa250, alfa500] } };
  const numero = decidirCompraAssistida(compra, "2");
  assert.equal(numero?.compra.selecao?.descricao, alfa500);
  assert.deepEqual(numero?.compra.itens, []);
  assert.ok(numero);
  assert.deepEqual(decidirCompraAssistida(numero.compra, "2")?.compra.itens, [{ descricao: alfa500, quantidade: 2 }]);
  assert.equal(decidirCompraAssistida(compra, "1 só")?.compra.selecao?.descricao, alfa250);
  assert.match(decidirCompraAssistida(compra, "3")?.resposta.mensagens[0] ?? "", /Qual dessas opções/);
  assert.equal(decidirCompraAssistida(compra, "Quero Produto Alfa 1 g", { termo: "produto alfa 1 g", acrescentar: false }), null);
  const peloNome = decidirCompraAssistida(compra, "Produto Alfa 500mg");
  assert.equal(peloNome?.compra.selecao?.descricao, alfa500);
  const comAssociacao: CompraAssistida = { ...compra, oferta: { termo: "produto alfa", opcoes: ["Produto Alfa + Gama 250 mg"] } };
  assert.equal(decidirCompraAssistida(comAssociacao, "Quero 1 Produto Alfa", { termo: "produto alfa", quantidade: 1, acrescentar: false }), null);
  const recusou = decidirCompraAssistida(compra, "Não quero 1 Produto Alfa 500mg", { termo: "produto alfa 500mg", quantidade: 1, acrescentar: false });
  assert.deepEqual(recusou?.compra.itens, []);
});

test("nome falado preserva a concentração e pede escolha se houver duas apresentações da mesma dose",()=>{
  const comum = "Dipirona 500 mg, envelope com 10 comprimidos";
  const liquida = "Dipirona 50 mg/mL, líquida de 100 mL";
  const sodica = "Dipirona sódica 500 mg 24 × 10 comprimidos EMS";
  const compra: CompraAssistida = { fase:"montando", itens:[], oferta:{termo:"dipirona",opcoes:[comum,liquida,sodica]} };
  const escolhaLiquida = decidirCompraAssistida(compra, "dipirona de 50");
  assert.equal(escolhaLiquida?.compra.selecao?.descricao, liquida);
  assert.equal(decidirCompraAssistida(compra,"dipirona sódica de 500")?.compra.selecao?.descricao,sodica);
  assert.equal(decidirCompraAssistida(compra,"Quero a opção 2")?.compra.selecao?.descricao,liquida);
  assert.ok(escolhaLiquida);
  for (const fala of ["dipirona de 500", "dipirona de 500 mg", "dipirona de 500 miligrama", "dipirona de 500 miligramas"]) {
    const duas = decidirCompraAssistida(escolhaLiquida.compra, fala);
    assert.ok(duas, fala);
    assert.equal(duas.compra.selecao, undefined, fala);
    assert.deepEqual(duas.compra.itens, [], fala);
    assert.match(duas.resposta.mensagens[0], /1\. Dipirona 500.*\n3\. Dipirona sódica/s, fala);
    assert.doesNotMatch(duas.resposta.mensagens[0], /2\. Dipirona 50 mg/, fala);
    assert.deepEqual(decidirCompraAssistida(duas.compra, "2")?.resposta, duas.resposta);
    assert.equal(decidirCompraAssistida(duas.compra, "3")?.compra.selecao?.descricao, sodica);
    assert.equal(decidirCompraAssistida(duas.compra, "dipirona de 50")?.compra.selecao?.descricao, liquida);
  }
  assert.equal(decidirCompraAssistida(compra,"dipirona 50 mg"),null,"mg e mg/mL precisam permanecer distintos.");
  assert.equal(decidirCompraAssistida(compra,"dipirona 50 miligramas"),null,"A unidade escrita por extenso continua distinta.");
  assert.equal(decidirCompraAssistida(compra,"dipirona de 50 miligramas por mililitro")?.compra.selecao?.descricao,liquida);
  assert.equal(decidirCompraAssistida(compra,"dipirona sódica de 50"),null,"A concentração de outro item não autoriza escolher a variante.");

  const comQuantidade = decidirCompraAssistida(compra, "Quero duas dipironas de 500", {
    termo: "dipirona de 500", quantidade: 2, acrescentar: false,
  });
  assert.ok(comQuantidade);
  assert.deepEqual(decidirCompraAssistida(comQuantidade.compra, "opção 3")?.compra.itens, [
    { descricao: sodica, quantidade: 2 },
  ]);
});

test("1 só usa a apresentação oferecida e exibe o resumo antes de pedir o endereço", () => {
  const inicial: CompraAssistida = { fase: "montando", itens: [], oferta: { termo: "produto alfa", opcoes: [alfa250] } };
  const oferta = decidirCompraAssistida(inicial, "Sim");
  assert.ok(oferta);
  const fechamento = decidirCompraAssistida(oferta.compra, "1 só");
  assert.ok(fechamento);
  assert.equal(fechamento.compra.fase, "montando");
  assert.equal(fechamento.compra.confirmandoItens, true);
  assert.deepEqual(fechamento?.compra.itens, [{ descricao: alfa250, quantidade: 1 }]);
  assert.deepEqual(fechamento.resposta.mensagens, ["Um momento.", `Itens anotados:\n1 × ${alfa250}`, "Confirma esses itens para finalizar o pedido?"]);
  assert.deepEqual(decidirCompraAssistida(fechamento.compra, "Sim")?.resposta.mensagens, [
    "Para o endereço de entrega, envie:\n- Rua\n- Número\n- Bairro\n- Complemento, se houver\n\nObservação: envie nessa ordem."]);
  assert.equal(fechamento?.resposta.encaminharEntrega, undefined);

  const ambigua: CompraAssistida = { ...inicial, oferta: { termo: "produto alfa", opcoes: [alfa250, alfa500] } };
  const esclarecer = decidirCompraAssistida(ambigua, "uma unidade só");
  assert.deepEqual(esclarecer?.compra.itens, []);
  assert.match(esclarecer?.resposta.mensagens[0] ?? "", /Qual dessas opções/);
  assert.equal(decidirCompraAssistida({ fase: "montando", itens: [] }, "1 só"), null);
});

test("escolha com intenção de acrescentar outro produto mantém o pedido aberto após a quantidade", () => {
  const inicial: CompraAssistida = { fase: "montando", itens: [], oferta: { termo: "produto alfa", opcoes: [alfa250] } };
  const escolha = decidirCompraAssistida(inicial, "Pronto, eu vou querer Produto Alfa e vou querer outra coisa.");
  assert.equal(escolha?.compra.selecao?.descricao, alfa250);
  assert.match(escolha?.resposta.mensagens[0] ?? "", /Quantas embalagens/);
  assert.ok(escolha);
  const primeiraQuantidade = decidirCompraAssistida(escolha.compra, "1 só");
  assert.equal(primeiraQuantidade?.compra.fase, "montando");
  assert.deepEqual(primeiraQuantidade?.compra.itens, [{ descricao: alfa250, quantidade: 1 }]);
  assert.match(primeiraQuantidade?.resposta.mensagens[1] ?? "", /Qual produto você deseja acrescentar/);
  assert.ok(primeiraQuantidade);
  assert.equal(decidirCompraAssistida(primeiraQuantidade.compra, "Tem Produto Beta?"), null);
  const novaOferta: CompraAssistida = { ...primeiraQuantidade.compra, oferta: { termo: "produto beta", opcoes: [beta] } };
  assert.deepEqual(decidirCompraAssistida(novaOferta, "Quero duas unidades de Produto Beta e vou querer outra coisa", {
    termo: "produto beta", quantidade: 2, acrescentar: false,
  })?.compra.itens, [{ descricao: alfa250, quantidade: 1 }, { descricao: beta, quantidade: 2 }]);
  const ambigua: CompraAssistida = { ...inicial, oferta: { termo: "produto alfa", opcoes: [alfa250, alfa500] } };
  const esclarecer = decidirCompraAssistida(ambigua, "Quero Produto Alfa e vou querer outra coisa");
  assert.ok(esclarecer);
  const variante = decidirCompraAssistida(esclarecer.compra, "Opção 2");
  assert.ok(variante);
  assert.equal(decidirCompraAssistida(variante.compra, "1 só")?.compra.fase, "montando");
});

test("consulta adicional deixa a compra aberta e mantém os itens de duas ofertas", () => {
  const inicial: CompraAssistida = { fase: "montando", itens: [], oferta: { termo: "produto alfa", opcoes: [alfa250] } };
  const confirmou = decidirCompraAssistida(inicial, "Quero fechar");
  assert.ok(confirmou);
  assert.equal(confirmou.compra.selecao?.descricao, alfa250);
  assert.deepEqual(confirmou.compra.itens, []);
  const primeiro = decidirCompraAssistida(confirmou.compra, "1");
  assert.ok(primeiro);
  assert.equal(decidirCompraAssistida(primeiro.compra, "Tem Produto Beta?"), null);
  const adicionar = decidirCompraAssistida(primeiro.compra, "Quero acrescentar algo");
  assert.ok(adicionar);
  assert.deepEqual(adicionar.compra.itens, [{ descricao: alfa250, quantidade: 1 }]);
  assert.equal(adicionar.resposta.encaminharEntrega, undefined);

  const novaOferta: CompraAssistida = { ...adicionar.compra, oferta: { termo: "produto beta", opcoes: [beta] } };
  const fecharSemQuantidade = decidirCompraAssistida(novaOferta, "Quero fechar");
  assert.ok(fecharSemQuantidade);
  assert.equal(fecharSemQuantidade.compra.conferindoConsultas, true);
  assert.match(fecharSemQuantidade.resposta.mensagens[0], /consultou estes produtos.*Produto Beta/su);
  const incluir = decidirCompraAssistida(fecharSemQuantidade.compra, "Inclua produto beta");
  assert.equal(incluir?.compra.selecao?.descricao, beta);
  assert.match(incluir?.resposta.mensagens[0] ?? "", /Quantas embalagens/u);
  const segundo = decidirCompraAssistida(novaOferta, "Quero 2 Produto Beta", { termo: "produto beta", quantidade: 2, acrescentar: false });
  assert.deepEqual(segundo?.compra.itens, [{ descricao: alfa250, quantidade: 1 }, { descricao: beta, quantidade: 2 }]);
  assert.equal(segundo?.resposta.encaminharEntrega, undefined);
});

test("repetir uma quantidade ajusta o item e só acréscimo explícito soma", () => {
  const compra: CompraAssistida = { fase: "montando", itens: [{ descricao: alfa250, quantidade: 2 }] };
  const repetir = decidirCompraAssistida(compra, "Quero 2 Produto Alfa", { termo: "produto alfa", quantidade: 2, acrescentar: false });
  assert.ok(repetir);
  assert.deepEqual(repetir.compra.itens, compra.itens);
  const somar = decidirCompraAssistida(repetir.compra, "Adicione mais 1 Produto Alfa", { termo: "produto alfa", quantidade: 1, acrescentar: true });
  assert.deepEqual(somar?.compra.itens, [{ descricao: alfa250, quantidade: 3 }]);
  const excessiva = decidirCompraAssistida(compra, "Quero 10000 Produto Alfa", { termo: "produto alfa", quantidade: 10_000, acrescentar: false });
  assert.deepEqual(excessiva?.compra.itens, compra.itens);
  assert.match(excessiva?.resposta.mensagens[0] ?? "", /quantidade válida/u);
});

test("fechamento coleta entrega e preferência antes do encaminhamento, sem cobrar Pix", () => {
  const compra: CompraAssistida = { fase: "montando", itens: [{ descricao: alfa250, quantidade: 1 }, { descricao: beta, quantidade: 2 }] };
  const pediuChaveCedo = decidirCompraAssistida(compra, "Kd a chave Pix?");
  assert.ok(pediuChaveCedo);
  assert.equal(pediuChaveCedo.compra.fase, "montando");
  assert.doesNotMatch(pediuChaveCedo.resposta.mensagens.join(" "), /chave|R\$/u);
  const fechar = decidirCompraAssistida(compra, "Não, preciso de mais uma coisa");
  assert.equal(fechar?.compra.fase, "montando");
  const confirmar = decidirCompraAssistida(compra, "Não, não preciso de mais nada");
  assert.ok(confirmar);
  assert.equal(confirmar.compra.confirmandoItens, true);
  assert.match(confirmar.resposta.mensagens[0], /1 × Produto Alfa.*\n2 × Produto Beta/u);
  assert.equal(decidirCompraAssistida(confirmar.compra, endereco)?.compra.fase, "montando");
  const escolherEndereco = decidirCompraAssistida(confirmar.compra, "Está certo");
  assert.ok(escolherEndereco);
  assert.equal(escolherEndereco.compra.fase, "endereco");
  assert.equal(escolherEndereco.resposta.encaminharEntrega, undefined);
  assert.equal(decidirCompraAssistida(escolherEndereco.compra, "sim")?.compra.fase, "endereco");
  assert.equal(decidirCompraAssistida(escolherEndereco.compra, "Centro, bloco 7, perto do mercado")?.compra.fase, "endereco");
  const emLista = decidirCompraAssistida(escolherEndereco.compra, "Das Flores\r\n12A\r\nCentro\r\nBloco 7");
  assert.equal(emLista?.compra.endereco, "Das Flores 12A Centro Bloco 7");
  assert.equal(emLista?.compra.fase, "destinatario");

  const escolherNome = decidirCompraAssistida(escolherEndereco.compra, endereco.replace(", 123", ",\n123"));
  assert.ok(escolherNome);
  assert.equal(escolherNome.compra.endereco, endereco);
  assert.equal(escolherNome.compra.fase, "destinatario");
  assert.equal(decidirCompraAssistida(escolherNome.compra, endereco)?.compra.fase, "destinatario");
  assert.equal(decidirCompraAssistida(escolherNome.compra, "Kd a chave Pix?")?.compra.destinatario, undefined);

  const escolherPreferencia = decidirCompraAssistida(escolherNome.compra, nome);
  assert.ok(escolherPreferencia);
  assert.equal(escolherPreferencia.compra.destinatario, nome);
  assert.equal(escolherPreferencia.compra.fase, "pagamento");
  assert.equal(decidirCompraAssistida(escolherPreferencia.compra, "Cadê a chave Pix?")?.compra.fase, "pagamento");

  const concluida = decidirCompraAssistida(escolherPreferencia.compra, "Pode ser via Pix");
  assert.ok(concluida);
  assert.equal(concluida.compra.fase, "encaminhada");
  assert.equal(concluida.compra.pagamento, "pix");
  assert.equal(concluida.resposta.encaminharEntrega, true);
  assert.doesNotMatch(concluida.resposta.mensagens.join(" "), /chave|R\$|comprovante|pago|reserva/u);
  assert.equal(decidirCompraAssistida(concluida.compra, "Ok"), null);
});

test("finalizar a compra retoma a lista assistida e pede só a informação que falta", () => {
  const compra: CompraAssistida = { fase: "montando", itens: [{ descricao: alfa250, quantidade: 1 }, { descricao: beta, quantidade: 2 }] };
  const resumo = decidirCompraAssistida(compra, "Quero finalizar a compra");
  assert.ok(resumo);
  assert.equal(resumo.compra.confirmandoItens, true);
  assert.deepEqual(resumo.resposta.mensagens, [
    `Itens anotados:\n1 × ${alfa250}\n2 × ${beta}`, "Confirma esses itens para finalizar o pedido?",
  ]);
  assert.deepEqual(decidirCompraAssistida(resumo.compra, "Certo")?.compra, resumo.compra);
  assert.deepEqual(decidirCompraAssistida(resumo.compra, "Ok")?.resposta.mensagens, ["Confirma esses itens para finalizar o pedido?"]);

  const entregar = decidirCompraAssistida(resumo.compra, "Quero finalizar a compra");
  assert.ok(entregar);
  assert.deepEqual(entregar.compra.itens, compra.itens);
  assert.equal(entregar.compra.fase, "endereco");
  assert.match(decidirCompraAssistida(entregar.compra, "Certo")?.resposta.mensagens[0] ?? "", /endereço de entrega/u);
  assert.deepEqual(decidirCompraAssistida(entregar.compra, "Ok")?.compra, entregar.compra);

  const destinatario = decidirCompraAssistida(entregar.compra, endereco);
  assert.equal(destinatario?.compra.fase, "destinatario");
  assert.ok(destinatario);
  for (const fala of ["Ok", "Certo", "Finalizar a compra", "Confirmo os itens", "Só isso"]) {
    const repetiu = decidirCompraAssistida(destinatario.compra, fala);
    assert.equal(repetiu?.compra.destinatario, undefined);
    assert.equal(repetiu?.compra.fase, "destinatario");
    assert.match(repetiu?.resposta.mensagens[0] ?? "", /nome.*receber/u);
  }
  const pagamento = decidirCompraAssistida(destinatario.compra, nome);
  assert.equal(pagamento?.compra.fase, "pagamento");
  assert.ok(pagamento);
  assert.deepEqual(decidirCompraAssistida(pagamento.compra, "Certo")?.compra, pagamento.compra);
  assert.match(decidirCompraAssistida(pagamento.compra, "Ok")?.resposta.mensagens[0] ?? "", /forma de pagamento/u);
});

test("pedido de finalizar sem itens orienta a escolha de produto", () => {
  const compra: CompraAssistida = { fase: "montando", itens: [] };
  const resposta = decidirCompraAssistida(compra, "Quero finalizar a compra");
  assert.deepEqual(resposta?.compra, compra);
  assert.match(resposta?.resposta.mensagens[0] ?? "", /Qual produto/u);
});

test("endereço e destinatário já registrados são preservados após acrescentar", () => {
  const compra: CompraAssistida = { fase: "pagamento", itens: [{ descricao: alfa250, quantidade: 1 }], endereco, destinatario: nome };
  const reabrir = decidirCompraAssistida(compra, "Sim, quero adicionar outro produto");
  assert.ok(reabrir);
  assert.equal(reabrir.compra.fase, "montando");
  assert.equal(reabrir.compra.endereco, endereco);
  assert.equal(reabrir.compra.destinatario, nome);
  const fechar = decidirCompraAssistida(reabrir.compra, "Pode finalizar");
  assert.ok(fechar);
  assert.equal(fechar.compra.confirmandoItens, true);
  const confirmar = decidirCompraAssistida(fechar.compra, "Confirmo");
  assert.ok(confirmar);
  assert.equal(confirmar.compra.fase, "pagamento");
  assert.doesNotMatch(confirmar.resposta.mensagens.join(" "), /endereço|nome/u);
  assert.equal(decidirCompraAssistida(confirmar.compra, "Cartão")?.compra.pagamento, "cartao");
  assert.equal(decidirCompraAssistida(confirmar.compra, "Dinheiro")?.compra.pagamento, "dinheiro");
});

test("lembra consultas anteriores sem expor códigos e permite seguir só com os itens anotados", () => {
  const codigo = "0123456700012";
  const consultaAlfa = registrarConsultaAssistida({ fase: "montando", itens: [] }, { termo: codigo, opcoes: [alfa250, alfa500] });
  const mesmaConsulta = registrarConsultaAssistida(consultaAlfa, { termo: "Produto Alfa", opcoes: [alfa500, alfa250] });
  assert.equal(mesmaConsulta.consultasPendentes?.length, 1);
  const consultaBeta = registrarConsultaAssistida(consultaAlfa, { termo: "Produto Beta", opcoes: [beta] });
  const escolheuBeta = decidirCompraAssistida(consultaBeta, "Produto Beta");
  assert.ok(escolheuBeta);
  const semEstoque = registrarConsultaAssistida(escolheuBeta.compra, undefined, "produto beta");
  assert.deepEqual(semEstoque.consultasPendentes?.map(({ termo }) => termo), [codigo]);
  assert.equal(semEstoque.selecao, undefined);
  const fechando = decidirCompraAssistida(consultaBeta, "Uma só");
  assert.ok(fechando);
  assert.deepEqual(fechando.compra.itens, [{ descricao: beta, quantidade: 1 }]);
  assert.equal(fechando.compra.conferindoConsultas, true);
  assert.match(fechando.resposta.mensagens.join("\n"), /Produto Alfa.*outras apresentações/u);
  assert.doesNotMatch(fechando.resposta.mensagens.join("\n"), new RegExp(`Produto Beta|${codigo}|endereço|R\\$`, "iu"));
  const mantendo = decidirCompraAssistida(fechando.compra, "Só os itens anotados");
  assert.ok(mantendo);
  assert.equal(mantendo.compra.confirmandoItens, true);
  assert.deepEqual(mantendo.compra.itens, fechando.compra.itens);
  assert.equal(mantendo.compra.consultasPendentes, undefined);
  assert.equal(decidirCompraAssistida(mantendo.compra, "Confirmo os itens")?.compra.fase, "endereco");
});

test("recusar o resumo permite retirar e corrigir itens sem duplicar ou pular a confirmação", () => {
  const inicial: CompraAssistida = { fase: "montando", itens: [{ descricao: alfa250, quantidade: 2 }, { descricao: beta, quantidade: 1 }] };
  const resumo = decidirCompraAssistida(inicial, "Pode finalizar");
  assert.ok(resumo);
  assert.equal(decidirCompraAssistida(resumo.compra, "Não, só isso")?.compra.fase, "montando");
  const revisao = decidirCompraAssistida(resumo.compra, "Não");
  assert.ok(revisao);
  assert.equal(revisao.compra.confirmandoItens, undefined);
  assert.deepEqual(revisao.compra.itens, inicial.itens);
  assert.match(revisao.resposta.mensagens[0], /acrescentar, retirar ou ajustar/u);
  const removeu = decidirCompraAssistida(revisao.compra, "Retire Produto Beta");
  assert.ok(removeu);
  const corrigiu = decidirCompraAssistida(removeu.compra, "Quero uma embalagem de Produto Alfa", {
    termo: "Produto Alfa", quantidade: 1, acrescentar: false,
  });
  assert.ok(corrigiu);
  assert.deepEqual(corrigiu.compra.itens, [{ descricao: alfa250, quantidade: 1 }]);
  const novoResumo = decidirCompraAssistida(corrigiu.compra, "Quero fechar");
  assert.ok(novoResumo);
  assert.equal(novoResumo.compra.confirmandoItens, true);
  assert.match(novoResumo.resposta.mensagens[0], /1 × Produto Alfa/u);
  assert.equal(decidirCompraAssistida(novoResumo.compra, "Pode confirmar")?.compra.fase, "endereco");
});
