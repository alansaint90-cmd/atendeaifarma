import assert from "node:assert/strict";
import test from "node:test";
import { decidirCompraAssistida } from "../src/lib/farmacia/compra-assistida/fluxo";
import { descricaoComercial } from "../src/lib/farmacia/continuidade";
import { indiceDaApresentacaoExibida } from "../src/lib/farmacia/escolha-apresentacao";
import type { ContextoFarmacia } from "../src/lib/farmacia/interpretar";
import { escolherDaOfertaLocal, perguntaQuantidade, selecaoDoCliente } from "../src/lib/farmacia/selecao-pedido";

const produtos: ContextoFarmacia["produtos"] = [
  { id: "dipirona-500", nome: "Dipirona", concentracao: "500 mg", apresentacao: "envelope com 10 comprimidos" },
  { id: "dipirona-50", nome: "Dipirona", concentracao: "50 mg/mL", apresentacao: "líquida de 100 mL" },
  { id: "dipirona-sodica-500", nome: "Dipirona sódica", concentracao: "500 mg", apresentacao: "24 × 10 comprimidos EMS" },
];
const opcoes = produtos.map(descricaoComercial);
const contexto: ContextoFarmacia = { conversaId: "conversa-teste", contatoId: "contato-teste", produtos, pedidos: [] };

test("também marca a inclusão de produto e preserva nome, dose e quantidade", () => {
  for (const fala of ["quero acetona tambem", "quero tambem acetona"]) {
    const pedido = selecaoDoCliente(fala, contexto, []);
    assert.ok(pedido, fala);
    assert.equal(pedido.termo, "acetona", fala);
    assert.equal(pedido.quantidade, undefined, fala);
    assert.equal(pedido.acrescentar, false, fala);
  }
  for (const fala of ["quero 2 caixas de dipirona sodica 500 mg tambem", "quero tambem 2 caixas de dipirona sodica 500 mg"]) {
    const pedido = selecaoDoCliente(fala, contexto, []);
    assert.ok(pedido, fala);
    assert.equal(pedido.termo, "dipirona sodica 500 mg", fala);
    assert.equal(pedido.quantidade, 2, fala);
    assert.equal(pedido.acrescentar, false, fala);
  }

  const adicional = selecaoDoCliente("quero mais 2 caixas de dipirona sodica 500 mg tambem", contexto, []);
  assert.ok(adicional);
  assert.equal(adicional.termo, "dipirona sodica 500 mg");
  assert.equal(adicional.quantidade, 2);
  assert.equal(adicional.acrescentar, true);
  assert.equal(selecaoDoCliente("quero tambem", contexto, []), undefined);
});

test("local e TekFarma escolhem apresentação por nome com número ou com dose", () => {
  const ofertaLocal = produtos.map((produto, indice) => ({ produto, texto: `${opcoes[indice]}, por R$ 5,00` }));
  const ofertaAssistida = { fase: "montando" as const, itens: [], oferta: { termo: "dipirona", opcoes } };
  for (const fala of ["eu quero a dipirona 3", "eu quero a dipirona sodica de 500", "quero a dipirona opcao 3", "quero a dipirona 3 tambem"]) {
    const pedido = selecaoDoCliente(fala, contexto, []);
    const local = escolherDaOfertaLocal(ofertaLocal, fala, pedido);
    assert.equal(typeof local === "object" ? local.produtoId : local, produtos[2].id);
    assert.equal(typeof local === "object" && local.quantidade, undefined);

    const assistida = decidirCompraAssistida(ofertaAssistida, fala, pedido);
    assert.ok(assistida);
    assert.equal(assistida.compra.selecao?.descricao, opcoes[2]);
    assert.deepEqual(assistida.compra.itens, []);
    assert.match(assistida.resposta.mensagens[0], /Quantas embalagens/);
  }
  const conflito = "eu quero a dipirona sodica 2";
  assert.match(String(escolherDaOfertaLocal(ofertaLocal, conflito, selecaoDoCliente(conflito, contexto, []))), /Qual dessas opções/);
  assert.match(decidirCompraAssistida(ofertaAssistida, conflito)?.resposta.mensagens[0] ?? "", /Qual dessas opções/);
});

test("número continua sendo quantidade depois da escolha e doses de um dígito não viram índices", () => {
  const quantidadeLocal = selecaoDoCliente("2", contexto, [{ role: "assistant",
    content: `Temos sim ${opcoes[2]}, por R$ 5,00. ${perguntaQuantidade}` }]);
  assert.equal(quantidadeLocal?.produtoId, produtos[2].id);
  assert.equal(quantidadeLocal?.quantidade, 2);
  const compra = { fase: "montando" as const, itens: [], oferta: { termo: "dipirona", opcoes },
    selecao: { descricao: opcoes[2], acrescentar: false } };
  assert.deepEqual(decidirCompraAssistida(compra, "2")?.compra.itens, [{ descricao: opcoes[2], quantidade: 2 }]);

  const doses = ["Produto Exemplo 3 mg", "Produto Exemplo 4 mg", "Produto Exemplo 5 mg"];
  assert.equal(indiceDaApresentacaoExibida("Eu quero o Produto Exemplo 3", true, doses), undefined);
  assert.equal(indiceDaApresentacaoExibida("Eu quero o Produto Exemplo de 2", true, doses), undefined);
  assert.equal(indiceDaApresentacaoExibida("Eu quero o Produto Exemplo opção 3", true, doses), 2);
});
