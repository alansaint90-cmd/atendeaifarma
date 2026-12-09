import assert from "node:assert/strict";
import test from "node:test";
import { ErroDeNegocio } from "../src/lib/acao";
import type { ResultadoLeituraEstoqueTekFarma } from "../src/lib/farmacia/tekfarma/estoque";
import { abrirEstoqueTekFarma } from "../src/lib/farmacia/tekfarma/painel";

const produto = { descricao: "Produto exemplo", saldo: "0", codigo: "0042", ean: null };
const salva = { consultadoEm: "2026-01-01T12:00:00.000Z", produtos: [produto] };
const atual = { consultadoEm: "2026-01-02T12:00:00.000Z", produtos: [{ ...produto, saldo: "2" }] };
const sucesso = (copia = atual): ResultadoLeituraEstoqueTekFarma => ({ status: "ok", ...copia, truncado: false, linhasInvalidas: 0 });

test("consulta completa grava a cópia antes de exibir e aceita uma visão realmente vazia", async () => {
  for (const copia of [atual, { ...atual, produtos: [] }]) {
    const passos: string[] = [];
    const aberta = await abrirEstoqueTekFarma(true, {
      iniciar: async () => { passos.push("iniciar"); return "2"; },
      consultar: async () => { passos.push("consultar"); return sucesso(copia); },
      salvar: async entrada => {
        passos.push("salvar");
        assert.deepEqual(entrada, { ...copia, versao: "2" });
        return { gravada: true, copia };
      },
      ler: async () => assert.fail("A consulta publicada já retornou a cópia"),
    });
    assert.deepEqual(passos, ["iniciar", "consultar", "salvar"]);
    assert.deepEqual(aberta, { ...copia, origem: "atual" });
  }
});

test("consulta offline, desativada ou incompleta mantém a cópia e o horário originais", async () => {
  const resultados: ResultadoLeituraEstoqueTekFarma[] = [
    { status: "indisponivel" }, { status: "desativada" }, { status: "em_andamento" },
    { ...atual, status: "ok", truncado: true, linhasInvalidas: 0 },
    { ...atual, status: "ok", truncado: false, linhasInvalidas: 1 },
  ];
  for (const resultado of resultados) {
    const aberta = await abrirEstoqueTekFarma(true, {
      iniciar: async () => "2",
      consultar: async () => resultado,
      ler: async () => salva,
      salvar: async () => assert.fail("A leitura incompleta não substitui a cópia"),
    });
    assert.equal(aberta.origem, "copia");
    assert.equal(aberta.consultadoEm, salva.consultadoEm);
    assert.deepEqual(aberta.produtos, salva.produtos);
    assert.ok(aberta.aviso);
  }
});

test("abrir a última cópia dispensa a conexão com o TekFarma e indica quando ainda não existe cópia", async () => {
  const fontes = {
    iniciar: async () => assert.fail("Não precisa reservar uma versão"),
    consultar: async () => assert.fail("Não consulta o Firebird"),
    salvar: async () => assert.fail("Não grava cópia"),
  };
  assert.deepEqual(await abrirEstoqueTekFarma(false, { ...fontes, ler: async () => salva }), { ...salva, origem: "copia" });
  await assert.rejects(abrirEstoqueTekFarma(false, { ...fontes, ler: async () => null }), /Ainda não há uma cópia/);
});

test("falha ao persistir não apresenta leitura não gravada e revogação não entrega dados", async () => {
  const fontes = {
    iniciar: async () => "2",
    consultar: async () => sucesso(),
    ler: async () => salva,
  };
  const aberta = await abrirEstoqueTekFarma(true, { ...fontes, salvar: async () => { throw Error("erro privado"); } });
  assert.deepEqual(aberta, { ...salva, origem: "copia", aviso: "Não foi possível guardar uma nova cópia do estoque TekFarma." });
  await assert.rejects(abrirEstoqueTekFarma(true, {
    ...fontes,
    ler: async () => assert.fail("Permissão revogada não permite leitura"),
    salvar: async () => { throw new ErroDeNegocio("Sem permissão para esta operação."); },
  }), /Sem permissão/);
});
