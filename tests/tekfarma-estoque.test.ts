import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { consultarEstoqueCompletoTekFarma, LIMITE_ESTOQUE_TEKFARMA } from "../src/lib/farmacia/tekfarma/estoque";

const ambiente = {
  TEKFARMA_ATIVO: "true",
  TEKFARMA_HOST: "firebird.exemplo.invalid",
  TEKFARMA_BANCO: "catalogo_exemplo",
  TEKFARMA_USUARIO: "leitura_catalogo",
  TEKFARMA_SENHA: randomBytes(16).toString("hex"),
  TEKFARMA_COLUNA_DESCRICAO: "nome_externo",
  TEKFARMA_COLUNA_SALDO: "saldo_externo",
  TEKFARMA_COLUNA_CODIGO: "codigo_externo",
  TEKFARMA_COLUNA_EAN: "ean_externo",
};

const linha = { DESCRICAO: "Produto demonstrativo", SALDO: 0, CODIGO: "00042", EAN: "0123456700012" };

test("leitura de estoque não abre conexão quando inativa ou mal configurada", async () => {
  let chamadas = 0;
  const consultar = async () => { chamadas++; return []; };
  assert.deepEqual(await consultarEstoqueCompletoTekFarma({
    ambiente: { ...ambiente, TEKFARMA_ATIVO: "false" }, consultar,
  }), { status: "desativada" });
  assert.deepEqual(await consultarEstoqueCompletoTekFarma({
    ambiente: { ...ambiente, TEKFARMA_COLUNA_SALDO: 'SALDO" INVALIDO' }, consultar,
  }), { status: "indisponivel" });
  assert.equal(chamadas, 0);
});

test("estoque lê a visão de uma vez sem filtro e mantém saldo zero, negativo e nulo", async () => {
  let chamadas = 0;
  const resultado = await consultarEstoqueCompletoTekFarma({ ambiente, consultar: async (conexao, sql, parametros, perfil) => {
    chamadas++;
    assert.equal(conexao.host, ambiente.TEKFARMA_HOST);
    assert.equal(perfil, "estoque");
    assert.deepEqual(parametros, []);
    assert.match(sql, new RegExp(`^SELECT FIRST ${LIMITE_ESTOQUE_TEKFARMA + 1}\\s`));
    assert.match(sql, /TRIM\("NOME_EXTERNO"\)[\s\S]+AS "DESCRICAO"/);
    assert.match(sql, /CAST\("SALDO_EXTERNO" AS VARCHAR\(65\) CHARACTER SET UTF8\) AS "SALDO"/);
    assert.match(sql, /CAST\("CODIGO_EXTERNO" AS VARCHAR/);
    assert.match(sql, /CAST\("EAN_EXTERNO" AS VARCHAR/);
    assert.match(sql, /FROM "PRODUTO_ONLINE"$/);
    assert.doesNotMatch(sql, /\b(?:WHERE|SKIP|ORDER BY|INSERT|UPDATE|DELETE)\b/);
    return [
      { ...linha, DESCRICAO: "  Produto demonstrativo  " },
      { DESCRICAO: "Ajuste pendente", SALDO: "-3.250", CODIGO: "", EAN: " " },
      { DESCRICAO: "Em conferência", SALDO: null, CODIGO: null, EAN: null },
      { DESCRICAO: "Em saldo", SALDO: 2n, CODIGO: null, EAN: null },
    ];
  } });
  assert.equal(chamadas, 1);
  assert.equal(resultado.status, "ok");
  assert.equal(resultado.consultadoEm, new Date(resultado.consultadoEm).toISOString());
  assert.equal(resultado.truncado, false);
  assert.equal(resultado.linhasInvalidas, 0);
  assert.deepEqual(resultado.produtos, [
    { descricao: "Produto demonstrativo", saldo: "0", codigo: "00042", ean: "0123456700012" },
    { descricao: "Ajuste pendente", saldo: "-3.250", codigo: null, ean: null },
    { descricao: "Em conferência", saldo: null, codigo: null, ean: null },
    { descricao: "Em saldo", saldo: "2", codigo: null, ean: null },
  ]);
});

test("estoque admite visão vazia e mapeamento sem código ou EAN", async () => {
  const resultado = await consultarEstoqueCompletoTekFarma({
    ambiente: { ...ambiente, TEKFARMA_COLUNA_CODIGO: "", TEKFARMA_COLUNA_EAN: undefined },
    consultar: async (_conexao, sql) => {
      assert.match(sql, /CAST\(NULL AS VARCHAR\(121\) CHARACTER SET UTF8\) AS "CODIGO"/);
      assert.match(sql, /CAST\(NULL AS VARCHAR\(121\) CHARACTER SET UTF8\) AS "EAN"/);
      return [];
    },
  });
  assert.equal(resultado.status, "ok");
  assert.deepEqual(resultado.produtos, []);
  assert.equal(resultado.truncado, false);
  assert.equal(resultado.linhasInvalidas, 0);
});

test("estoque conta linhas inválidas e mantém todas as linhas válidas, inclusive as duplicadas na origem", async () => {
  const resultado = await consultarEstoqueCompletoTekFarma({ ambiente, consultar: async () => [
    linha,
    linha,
    { ...linha, DESCRICAO: "x".repeat(256) },
    { ...linha, DESCRICAO: "Produto\nindefinido" },
    { ...linha, CODIGO: "9".repeat(121) },
    { ...linha, SALDO: "não informado" },
    { ...linha, CAMPO_ALHEIO: "demonstração" },
  ] });
  assert.equal(resultado.status, "ok");
  assert.equal(resultado.linhasInvalidas, 5);
  assert.equal(resultado.truncado, false);
  assert.equal(resultado.produtos.length, 2);
  assert.deepEqual(resultado.produtos[0], resultado.produtos[1]);
});

test("estoque distingue o limite exato e o excesso e nunca devolve a linha sentinela", async () => {
  const semExcesso = Array<unknown>(LIMITE_ESTOQUE_TEKFARMA).fill(linha);
  const resultados = [
    await consultarEstoqueCompletoTekFarma({ ambiente, consultar: async () => semExcesso }),
    await consultarEstoqueCompletoTekFarma({ ambiente, consultar: async () => [...semExcesso, null] }),
  ];
  for (const [indice, resultado] of resultados.entries()) {
    assert.equal(resultado.status, "ok");
    assert.equal(resultado.truncado, indice === 1);
    assert.equal(resultado.linhasInvalidas, 0);
    assert.equal(resultado.produtos.length, LIMITE_ESTOQUE_TEKFARMA);
  }
});

test("estoque limita consultas simultâneas sem reutilizar uma leitura iniciada por outra versão", async () => {
  const leitura = Promise.withResolvers<unknown[]>();
  const primeira = consultarEstoqueCompletoTekFarma({ ambiente, consultar: async () => leitura.promise });
  try {
    assert.deepEqual(await consultarEstoqueCompletoTekFarma({
      ambiente, consultar: async () => assert.fail("O Firebird já está sendo consultado"),
    }), { status: "em_andamento" });
  } finally {
    leitura.resolve([linha]);
  }
  assert.equal((await primeira).status, "ok");
  assert.equal((await consultarEstoqueCompletoTekFarma({ ambiente, consultar: async () => [] })).status, "ok");
});

test("falha de Firebird não vira estoque vazio nem expõe detalhes", async () => {
  const resultado = await consultarEstoqueCompletoTekFarma({ ambiente, consultar: async () => {
    throw new Error(`Falha simulada com ${ambiente.TEKFARMA_SENHA}`);
  } });
  assert.deepEqual(resultado, { status: "indisponivel" });
});
