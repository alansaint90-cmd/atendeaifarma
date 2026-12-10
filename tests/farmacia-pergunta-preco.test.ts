import test from "node:test";
import assert from "node:assert/strict";
import { trechoDaPerguntaDePreco } from "../src/lib/farmacia/pergunta-preco";

test("reconhece a pergunta de preço separadamente de estoque, troca e pagamento", () => {
  for (const fala of ["qual o valor que fica tudo?", "quanto fica meu pedido?", "quanto custa dipirona?",
    "quanto e a dipirona?", "e o preco?", "total?", "ola, me passa o valor final", "voces podem me informar qual o valor?",
    "me informa quanto fica", "tem dipirona e qual o preco?", "qual o valor?", "tem dipirona? qual o valor?",
    "dipirona, quanto custa?", "dipirona ta quanto?", "por quanto sai?", "da pra me passar o valor?",
    "qual seria o valor?", "quanto voces cobram pela dipirona?", "tem dipirona? e quanto vai dar tudo?"]) {
    assert.ok(trechoDaPerguntaDePreco(fala), fala);
  }
  for (const fala of ["quanto tempo demora?", "quantas embalagens vem?", "tem dipirona?", "quero finalizar a compra",
    "paguei o valor total", "fiz o pix", "troco para 50", "qual o valor do troco?", "confere o comprovante?",
    "tem dipirona? qual o valor do troco?", "quanto esta em estoque?", "voces fazem desconto?", "qual o valor do comprovante?"]) {
    assert.equal(trechoDaPerguntaDePreco(fala), undefined, fala);
  }
});
