import test from "node:test";
import assert from "node:assert/strict";
import { perguntouPreco } from "../src/lib/farmacia/pergunta-preco";

test("reconhece a pergunta de preço separadamente de estoque, troca e pagamento", () => {
  for (const fala of ["qual o valor que fica tudo?", "quanto fica meu pedido?", "quanto custa dipirona?",
    "quanto e a dipirona?", "e o preco?", "total?", "ola, me passa o valor final", "voces podem me informar qual o valor?",
    "me informa quanto fica", "tem dipirona e qual o preco?"]) {
    assert.ok(perguntouPreco(fala), fala);
  }
  for (const fala of ["quanto tempo demora?", "quantas embalagens vem?", "tem dipirona?", "quero finalizar a compra",
    "paguei o valor total", "fiz o pix", "troco para 50", "qual o valor do troco?", "confere o comprovante?"]) {
    assert.equal(perguntouPreco(fala), false, fala);
  }
});
