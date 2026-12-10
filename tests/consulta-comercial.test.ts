import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { systemUserId } from "../src/lib/db/bootstrap";
import { applyMigrations } from "../src/lib/db/migrate";
import { salvarProduto } from "../src/lib/farmacia/catalogo";
import { buscarProdutoComercial, responderPrecoProduto, responderTotalAssistido } from "../src/lib/farmacia/consulta-comercial";
import { referenciasCompativeis } from "../src/lib/farmacia/referencia-produto";

test("referências recuperam nomes conhecidos sem escolher uma dose ou grafia ambígua", () => {
  const descricoes = ["Tilemaxy infantil susp 60 mL - paracetamol", "Dipirona 500 mg — comprimidos", "Dipirona 50 mg/mL — gotas"];
  assert.deepEqual(referenciasCompativeis(descricoes, "Tílemax!"), [0]);
  assert.deepEqual(referenciasCompativeis(descricoes, "De pirona"), [1, 2]);
  assert.deepEqual(referenciasCompativeis(descricoes, "de pirona 500 mg"), [1]);
  assert.deepEqual(referenciasCompativeis(descricoes, "de pirona 450 mg"), []);
  assert.deepEqual(referenciasCompativeis(["TILEMAXY 20 mL", "TILEMAXE 20 mL"], "Tilemax"), []);
});

test("consulta comercial resolve itens, verifica saldo e calcula o total com valores confiáveis", async () => {
  const comBanco = new PGlite();
  const banco = drizzle(comBanco);
  const autor = { userId: randomUUID(), papel: "admin" as const };
  const externoDesativado = async () => "desativada" as const;
  const salvar = (nome: string, concentracao: string, quantidade: number, promocional: string | null = null) => salvarProduto(banco, autor,
    { id: null, atualizadoEm: null, produto: { nome, sku: randomUUID(), apresentacao: "caixa com 20 comprimidos", preco: "8.90",
      promocional, receita: false, ativo: true, principio: "", generico: "", fabricante: "", categoria: "Medicamentos", concentracao,
      embalagem: 1, ean: null, minimo: 0, controle: "", medicamento: true, observacoes: "", aliases: "" }, estoqueInicial: quantidade ?
      { codigo: "LOTE-TESTE", validade: "2099-12-31", quantidade, chave: randomUUID() } : null });

  try {
    await applyMigrations(banco);
    await comBanco.query("INSERT INTO atendeia_users(id,name,role,enabled,modified_by) VALUES ($1,'Gestor fictício','admin',true,$2)",
      [autor.userId, systemUserId]);
    const dipirona = await salvar("Dipirona", "500 mg", 5, "7.45");
    await salvar("Dipirona", "1500 mg", 5);
    await salvar("Tilemaxy", "", 1);
    await salvar("Medicamento esgotado", "", 0);

    const consulta = await buscarProdutoComercial(banco, "DIPÍRONA, 500mg!", externoDesativado);
    assert.equal(consulta.estado, "disponivel");
    assert.ok(consulta.estado === "disponivel" && consulta.fonte === "local");
    assert.deepEqual(consulta.ofertados.map(p => p.id), [dipirona]);
    assert.match(responderPrecoProduto(consulta, "dipirona 500 mg"), /Dipirona — 500 mg.*R\$ 7,45 por embalagem/u);
    assert.equal((await buscarProdutoComercial(banco, "de pirona", externoDesativado)).estado, "disponivel");
    assert.match(responderPrecoProduto(await buscarProdutoComercial(banco, "Tilemax", externoDesativado), "Tilemax"), /Tilemaxy/u);
    assert.deepEqual(await buscarProdutoComercial(banco, "medicamento esgotado", externoDesativado), { estado: "sem_estoque" });
    assert.deepEqual(await buscarProdutoComercial(banco, "nome inexistente", externoDesativado), { estado: "nao_localizado" });
    assert.deepEqual(await buscarProdutoComercial(banco, "nome inexistente", async () => { throw new Error("segredo de teste"); }),
      { estado: "falha" });

    const itens = [
      { descricao: "Descrição registrada", quantidade: 3, precoUnitario: "1.25", produtoId: dipirona },
      { descricao: "Dipirona 500 mg", quantidade: 2, produtoId: dipirona },
      { descricao: "Dipirona 500 mg, caixa com 20 comprimidos", quantidade: 1 },
    ];
    assert.equal(await responderTotalAssistido(banco, itens), "O total dos itens anotados fica em R$ 26,10.");
    assert.match(await responderTotalAssistido(banco, [...itens, { descricao: "Produto externo", quantidade: 1 }]),
      /confirmado somam R\$ 26,10.*falta .*preço de Produto externo/u);
  } finally {
    await comBanco.close();
  }
});
