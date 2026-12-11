import assert from "node:assert/strict";
import test from "node:test";
import { interpretarIntencaoComercial, termoDeProdutoDeclarado } from "../src/lib/farmacia/intencao-comercial";

test("interpreta compra, consulta nominal, preço e fechamento sem misturar termo e quantidade", () => {
  assert.deepEqual(interpretarIntencaoComercial("Quero Tilemax e dipirona"), {
    tipo: "adicionar", itens: [{ termo: "tilemax" }, { termo: "dipirona" }], termoComposto: "tilemax e dipirona",
  });
  assert.deepEqual(interpretarIntencaoComercial("Dipirona, vocês têm?"), {
    tipo: "consultar_disponibilidade", itens: [{ termo: "dipirona" }],
  });
  assert.deepEqual(interpretarIntencaoComercial("Queria saber se vocês têm dipirona em estoque, por favor?"), {
    tipo: "consultar_disponibilidade", itens: [{ termo: "dipirona" }],
  });
  assert.deepEqual(interpretarIntencaoComercial("Quero adicionar uma dipirona, vocês têm?"), {
    tipo: "adicionar", itens: [{ termo: "dipirona", quantidade: 1, somar: true }], verificarDisponibilidade: true,
  });
  assert.deepEqual(interpretarIntencaoComercial("Qual o valor da dipirona 500 mg?"), {
    tipo: "consultar_preco", itens: [{ termo: "dipirona 500 mg" }],
  });
  assert.deepEqual(interpretarIntencaoComercial("Quanto custa Dipirona gotas 500 mg/mL?"), {
    tipo: "consultar_preco", itens: [{ termo: "dipirona gotas 500 mg/ml" }],
  });
  assert.deepEqual(interpretarIntencaoComercial("Qual o valor que fica tudo?"), { tipo: "consultar_total" });
  assert.deepEqual(interpretarIntencaoComercial("Qual o valor do carrinho?"), { tipo: "consultar_total" });
  assert.deepEqual(interpretarIntencaoComercial("Qual o valor do pedido?"), { tipo: "consultar_total" });
  assert.deepEqual(interpretarIntencaoComercial("Qual o valor?"), { tipo: "preco_sem_alvo" });
  assert.deepEqual(interpretarIntencaoComercial("Tem dipirona? Qual é o valor?"), { tipo: "preco_sem_alvo" });
  assert.deepEqual(interpretarIntencaoComercial("Tem dipirona? E quanto vai dar tudo?"), { tipo: "consultar_total" });
  assert.deepEqual(interpretarIntencaoComercial("Dipirona 500 mg, quanto custa?"), {
    tipo: "consultar_preco", itens: [{ termo: "dipirona 500 mg" }],
  });
  assert.deepEqual(interpretarIntencaoComercial("Quero finalizar a compra"), { tipo: "finalizar" });
  assert.deepEqual(interpretarIntencaoComercial("Só quero o tilemax e a dipirona"), {
    tipo: "manter_itens", itens: [{ termo: "tilemax" }, { termo: "dipirona" }], termoComposto: "tilemax e a dipirona",
  });
});

test("preserva apresentação, variantes verbais, nomes compostos e código informado", () => {
  assert.deepEqual(interpretarIntencaoComercial("Olá, têm de pirona no estoque?"), {
    tipo: "consultar_disponibilidade", itens: [{ termo: "de pirona" }],
  });
  assert.deepEqual(interpretarIntencaoComercial("Quero duas caixas de Dipirona 500 mg, comprimidos 20 un. e 1 Tilemax 60 mL"), {
    tipo: "adicionar", itens: [{ termo: "dipirona 500 mg, comprimidos 20 un.", quantidade: 2 }, { termo: "tilemax 60 ml", quantidade: 1 }],
  });
  assert.equal(interpretarIntencaoComercial("Quero tirar?"), undefined);
  assert.deepEqual(interpretarIntencaoComercial("Quero vitamina C e D"), {
    tipo: "adicionar", itens: [{ termo: "vitamina c e d" }],
  });
  assert.deepEqual(interpretarIntencaoComercial("Tem produto com código de barras 7891122334455?"), {
    tipo: "consultar_disponibilidade", itens: [{ termo: "7891122334455" }],
  });
  assert.deepEqual(interpretarIntencaoComercial("Quero dipirona e quero adicionar Tilemax também"), {
    tipo: "adicionar", itens: [{ termo: "dipirona" }, { termo: "tilemax", somar: true }],
  });
});

test("consulta os produtos das perguntas completas enviadas na mesma sequência", () => {
  const partes = ["Oi, bom dia!", "Tem Dipirona 500 mg?", "Paracetamol gotas, vocês têm?", "Tem dipirona 500 mg?"];
  assert.deepEqual(interpretarIntencaoComercial(partes.join("\n"), partes), {
    tipo: "consultar_disponibilidade", itens: [{ termo: "dipirona 500 mg" }, { termo: "paracetamol gotas" }],
  });
});

test("mantém frases preenchidas em partes e prioriza encaminhamentos explícitos", () => {
  const dosagem = ["Tem dipirona", "500 mg?"];
  assert.deepEqual(interpretarIntencaoComercial(dosagem.join("\n"), dosagem), {
    tipo: "consultar_disponibilidade", itens: [{ termo: "dipirona 500 mg" }],
  });
  const compra = ["Quero duas caixas de", "dipirona 500 mg"];
  assert.deepEqual(interpretarIntencaoComercial(compra.join("\n"), compra), {
    tipo: "adicionar", itens: [{ termo: "dipirona 500 mg", quantidade: 2 }],
  });
  const endereco = ["Rua das Flores", "10", "Centro"];
  assert.equal(interpretarIntencaoComercial(endereco.join("\n"), endereco), undefined);
  const humano = ["Tem dipirona", "Quero falar com a farmacêutica"];
  assert.deepEqual(interpretarIntencaoComercial(humano.join("\n"), humano), { tipo: "atendimento_humano" });
  const preco = ["Tem dipirona", "Qual o valor do pedido?"];
  assert.deepEqual(interpretarIntencaoComercial(preco.join("\n"), preco), { tipo: "consultar_total" });
});

test("não autoriza perguntas operacionais, instruções ou frases inteiras na busca de fallback", () => {
  for (const fala of ["Qual o valor que fica tudo?", "Certo, pode finalizar então?", "Tem como me ajudar com o pagamento?", "Qual o horário de atendimento?", "Você pode confirmar meu endereço?", "Quanto tempo demora?", "Qual o valor do troco?"]) {
    assert.equal(termoDeProdutoDeclarado(fala, fala), undefined, fala);
    assert.equal(termoDeProdutoDeclarado(fala, "dipirona"), undefined, fala);
  }
  assert.equal(termoDeProdutoDeclarado("Tem dipirona 500 mg?", "dipirona 750 mg"), undefined);
  assert.equal(termoDeProdutoDeclarado("Tem dipirona 500 mg?", "dipirona"), undefined);
  assert.equal(termoDeProdutoDeclarado("Tem DIPIRONA 500   mg?", "Dipirona 500 mg"), "dipirona 500 mg");
  assert.equal(termoDeProdutoDeclarado("E Tilemaxy?", "tilemaxy"), "tilemaxy");
});

test("pedidos de falar com uma pessoa viram transferência antes de consultar produtos", () => {
  for (const fala of [
    "quero falr com a farmaceutica",
    "Olá, gostaria de falar com a farmacêutica, por favor!",
    "Quero falar com o responsável.",
    "Quero falar com alguém da farmácia",
    "Quero falar com o hóspede",
    "Quero falar com o vendedor",
    "Pode me transferir para um atendente?",
    "Vocês têm alguém para me atender?",
    "Atendimento humano",
    "Tem dipirona? E quero falar com a farmacêutica também.",
  ]) {
    assert.deepEqual(interpretarIntencaoComercial(fala), { tipo: "atendimento_humano" }, fala);
    assert.equal(termoDeProdutoDeclarado(fala, "farmacêutica"), undefined, fala);
  }
  assert.notEqual(interpretarIntencaoComercial("Não quero falar com a farmacêutica")?.tipo, "atendimento_humano");
  assert.notEqual(interpretarIntencaoComercial("Preciso falar com cuidado sobre dipirona")?.tipo, "atendimento_humano");
  assert.deepEqual(interpretarIntencaoComercial("Quero falar com o vendedor. Quanto custa?"), { tipo: "preco_sem_alvo" });
});
