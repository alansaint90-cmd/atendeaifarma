import assert from "node:assert/strict";
import test from "node:test";
import { decidirCompraAssistida } from "../src/lib/farmacia/compra-assistida/fluxo";
import type { CompraAssistida } from "../src/lib/farmacia/compra-assistida/repositorio";

const alfa250 = "Produto Alfa 250 mg, caixa com 20 comprimidos";
const alfa500 = "Produto Alfa 500 mg, envelope com 10 comprimidos";
const beta = "Produto Beta em gotas, 25 mL";
const endereco = "Rua do Exemplo, 123, Bairro de Teste";
const nome = "Ana Exemplo";

test("oferta com variantes pede escolha e quantidade, sem incluir item automaticamente", () => {
  const inicial: CompraAssistida = { fase: "montando", itens: [], oferta: { termo: "produto alfa", opcoes: [alfa250, alfa500] } };
  const confirmou = decidirCompraAssistida(inicial, "Sim!");
  assert.ok(confirmou);
  assert.deepEqual(confirmou.compra.itens, []);
  assert.match(confirmou.resposta.mensagens[0], /Qual apresentação.*\n1\. .*250 mg.*\n2\. .*500 mg/u);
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

test("seleção ambiguamente numérica ou por prefixo de outra apresentação não escolhe", () => {
  const compra: CompraAssistida = { fase: "montando", itens: [], oferta: { termo: "produto alfa", opcoes: [alfa250, alfa500] } };
  assert.equal(decidirCompraAssistida(compra, "2"), null);
  assert.equal(decidirCompraAssistida(compra, "Quero Produto Alfa 1 g", { termo: "produto alfa 1 g", acrescentar: false }), null);
  const peloNome = decidirCompraAssistida(compra, "Produto Alfa 500mg");
  assert.equal(peloNome?.compra.selecao?.descricao, alfa500);
  const comAssociacao: CompraAssistida = { ...compra, oferta: { termo: "produto alfa", opcoes: ["Produto Alfa + Gama 250 mg"] } };
  assert.equal(decidirCompraAssistida(comAssociacao, "Quero 1 Produto Alfa", { termo: "produto alfa", quantidade: 1, acrescentar: false }), null);
  const recusou = decidirCompraAssistida(compra, "Não quero 1 Produto Alfa 500mg", { termo: "produto alfa 500mg", quantidade: 1, acrescentar: false });
  assert.deepEqual(recusou?.compra.itens, []);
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
  assert.equal(fecharSemQuantidade?.compra.selecao?.descricao, beta);
  assert.match(fecharSemQuantidade?.resposta.mensagens[0] ?? "", /Quantas embalagens/u);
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
  const escolherEndereco = decidirCompraAssistida(compra, "Não, não preciso de mais nada");
  assert.ok(escolherEndereco);
  assert.equal(escolherEndereco.compra.fase, "endereco");
  assert.match(escolherEndereco.resposta.mensagens[0], /1 × Produto Alfa.*\n2 × Produto Beta/u);
  assert.equal(escolherEndereco.resposta.encaminharEntrega, undefined);
  assert.equal(decidirCompraAssistida(escolherEndereco.compra, "sim")?.compra.fase, "endereco");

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

test("endereço e destinatário já registrados são preservados após acrescentar", () => {
  const compra: CompraAssistida = { fase: "pagamento", itens: [{ descricao: alfa250, quantidade: 1 }], endereco, destinatario: nome };
  const reabrir = decidirCompraAssistida(compra, "Sim, quero adicionar outro produto");
  assert.ok(reabrir);
  assert.equal(reabrir.compra.fase, "montando");
  assert.equal(reabrir.compra.endereco, endereco);
  assert.equal(reabrir.compra.destinatario, nome);
  const fechar = decidirCompraAssistida(reabrir.compra, "Pode finalizar");
  assert.ok(fechar);
  assert.equal(fechar.compra.fase, "pagamento");
  assert.doesNotMatch(fechar.resposta.mensagens.join(" "), /endereço|nome/u);
  assert.equal(decidirCompraAssistida(fechar.compra, "Cartão")?.compra.pagamento, "cartao");
  assert.equal(decidirCompraAssistida(fechar.compra, "Dinheiro")?.compra.pagamento, "dinheiro");
});
