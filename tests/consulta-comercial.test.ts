import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { systemUserId } from "../src/lib/db/bootstrap";
import { applyMigrations } from "../src/lib/db/migrate";
import { salvarProduto } from "../src/lib/farmacia/catalogo";
import { buscarProdutoComercial } from "../src/lib/farmacia/consulta-comercial";
import { referenciasCompativeis } from "../src/lib/farmacia/referencia-produto";

test("referências recuperam nomes conhecidos sem escolher uma dose ou grafia ambígua", () => {
  const descricoes = ["Tilemaxy infantil susp 60 mL - paracetamol", "Dipirona 500 mg — comprimidos", "Dipirona 50 mg/mL — gotas"];
  assert.deepEqual(referenciasCompativeis(descricoes, "Tílemax!"), [0]);
  assert.deepEqual(referenciasCompativeis(descricoes, "De pirona"), [1, 2]);
  assert.deepEqual(referenciasCompativeis(descricoes, "de pirona 500 mg"), [1]);
  assert.deepEqual(referenciasCompativeis(descricoes, "de pirona 450 mg"), []);
  assert.deepEqual(referenciasCompativeis(["TILEMAXY 20 mL", "TILEMAXE 20 mL"], "Tilemax"), []);
});

test("consulta comercial resolve itens e verifica saldo no catálogo", async () => {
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
    assert.equal(consulta.ofertados[0].promocional, "7.45");
    assert.equal((await buscarProdutoComercial(banco, "de pirona", externoDesativado)).estado, "disponivel");
    const tilemax = await buscarProdutoComercial(banco, "Tilemax", externoDesativado);
    assert.ok(tilemax.estado === "disponivel" && tilemax.fonte === "local");
    assert.equal(tilemax.ofertados[0].nome, "Tilemaxy");
    assert.deepEqual(await buscarProdutoComercial(banco, "medicamento esgotado", externoDesativado), { estado: "sem_estoque" });
    assert.deepEqual(await buscarProdutoComercial(banco, "nome inexistente", externoDesativado), { estado: "nao_localizado" });
    assert.deepEqual(await buscarProdutoComercial(banco, "nome inexistente", async () => { throw new Error("segredo de teste"); }),
      { estado: "falha" });
  } finally {
    await comBanco.close();
  }
});
