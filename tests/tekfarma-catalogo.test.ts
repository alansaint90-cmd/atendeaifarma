import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { configuracaoConexaoTekFarma, consultarEstoqueTekFarma } from "../src/lib/farmacia/tekfarma/catalogo";

const ambiente = {
  TEKFARMA_ATIVO: "true",
  TEKFARMA_HOST: "firebird.exemplo.invalid",
  TEKFARMA_BANCO: "catalogo_exemplo",
  TEKFARMA_USUARIO: "leitura_catalogo",
  TEKFARMA_SENHA: randomBytes(16).toString("hex"),
  TEKFARMA_COLUNA_DESCRICAO: "descricao",
  TEKFARMA_COLUNA_SALDO: "estoque_atual",
  TEKFARMA_COLUNA_CODIGO: "codigo",
  TEKFARMA_COLUNA_EAN: "ean",
};

test("TekFarma só consulta se estiver explicitamente ativo", async () => {
  let chamadas = 0;
  const consultar = async () => { chamadas++; return []; };
  for (const valor of [undefined, "false", "1"]) {
    const resultado = await consultarEstoqueTekFarma("Dipirona", {
      ambiente: { ...ambiente, TEKFARMA_ATIVO: valor }, consultar,
    });
    assert.equal(resultado, "desativada");
  }
  assert.equal(chamadas, 0);
});

test("TekFarma usa a view fixa, comparação exata e parâmetros com zeros à esquerda", async () => {
  const ean = "0123456700012";
  const resultado = await consultarEstoqueTekFarma(ean, { ambiente, consultar: async (config, sql, parametros) => {
    assert.equal(config.host, ambiente.TEKFARMA_HOST);
    assert.equal(config.port, 3050);
    assert.equal(config.database, ambiente.TEKFARMA_BANCO);
    assert.equal(config.user, ambiente.TEKFARMA_USUARIO);
    assert.equal(config.role, undefined);
    assert.match(sql, /^SELECT FIRST 2 "ESTOQUE_ATUAL" AS "SALDO" FROM "PRODUTO_ONLINE" WHERE /);
    assert.match(sql, /UPPER\(TRIM\("DESCRICAO"\)\) = UPPER\(CAST\(\? AS VARCHAR\(120\)\)\)/);
    assert.match(sql, /TRIM\(CAST\("CODIGO" AS VARCHAR\(120\)\)\) = \?/);
    assert.match(sql, /TRIM\(CAST\("EAN" AS VARCHAR\(120\)\)\) = \?/);
    assert.doesNotMatch(sql, /\bLIKE\b/);
    assert.ok(!sql.includes(ean));
    assert.deepEqual(parametros, [ean, ean, ean]);
    return [{ SALDO: "2.500" }];
  } });
  assert.equal(resultado, "saldo_positivo");
});

test("diagnóstico de conexão TekFarma funciona com a consulta comercial desativada", () => {
  const conexao = configuracaoConexaoTekFarma({
    ...ambiente, TEKFARMA_ATIVO: "false", TEKFARMA_COLUNA_DESCRICAO: undefined, TEKFARMA_COLUNA_SALDO: undefined,
  });
  assert.equal(conexao?.host, ambiente.TEKFARMA_HOST);
  assert.equal(conexao?.user, ambiente.TEKFARMA_USUARIO);
  assert.equal(configuracaoConexaoTekFarma({ ...ambiente, TEKFARMA_USUARIO: "sysdba" }), null);
});

test("TekFarma prioriza a descrição exata mesmo sem colunas opcionais", async () => {
  const resultado = await consultarEstoqueTekFarma("  Kit D'Água  ", {
    ambiente: { ...ambiente, TEKFARMA_PORTA: "3051", TEKFARMA_PAPEL: "consultar_catalogo",
      TEKFARMA_COLUNA_CODIGO: "", TEKFARMA_COLUNA_EAN: "" },
    consultar: async (config, sql, parametros) => {
      assert.equal(config.port, 3051);
      assert.equal(config.role, "consultar_catalogo");
      assert.doesNotMatch(sql, /\b(?:OR|CODIGO|EAN|LIKE)\b|D'Água/);
      assert.deepEqual(parametros, ["Kit D'Água"]);
      return [{ SALDO: 3n }];
    },
  });
  assert.equal(resultado, "saldo_positivo");
});

test("TekFarma encontra saldo pelo nome sem escolher uma apresentação", async () => {
  let consultas = 0;
  const resultado = await consultarEstoqueTekFarma("diazepam", { ambiente, consultar: async (_config, sql, parametros) => {
    consultas++;
    if (!sql.includes("STARTING WITH")) return [];
    assert.match(sql, /^SELECT FIRST 51 [\s\S]+ FROM "PRODUTO_ONLINE" WHERE /);
    assert.doesNotMatch(sql, /CONTAINING|\bLIKE\b|diazepam/i);
    assert.deepEqual(parametros, ["diazepam"]);
    return [
      { DESCRICAO: "DIAZEPAM 5MG CX 20CP", SALDO: 0 },
      { DESCRICAO: "DIAZEPAM 10MG CX 20CP", SALDO: "3" },
    ];
  } });
  assert.equal(consultas, 2);
  assert.equal(resultado, "saldo_positivo_nominal");
});

test("TekFarma rejeita nomes parecidos, associações e estoque sem saldo", async () => {
  const resultado = await consultarEstoqueTekFarma("dipirona", { ambiente, consultar: async (_config, sql) =>
    sql.includes("STARTING WITH") ? [
      { DESCRICAO: "DIPIRONAS 500MG", SALDO: 2 },
      { DESCRICAO: "OUTRA MARCA DIPIRONA 500MG", SALDO: 2 },
      { DESCRICAO: "DIPIRONA + OUTRO 500MG", SALDO: 2 },
      { DESCRICAO: "DIPIRONA 500MG + OUTRO", SALDO: 2 },
      { DESCRICAO: "DIPIRONA 500MG E OUTRO", SALDO: 2 },
      { DESCRICAO: "DIPIRONA 500MG OUTRO 65MG", SALDO: 2 },
      { DESCRICAO: "DIPIRONA 500MG/65MG", SALDO: 2 },
      { DESCRICAO: "DIPIRONA 500MG/OUTRO", SALDO: 2 },
      { DESCRICAO: "DIPIRONA 500MG / OUTRO", SALDO: 2 },
      { DESCRICAO: "DIPIRONA 500MG ENV 10CP", SALDO: 0 },
    ] : [],
  });
  assert.equal(resultado, "sem_confirmacao");
});

test("TekFarma distingue o denominador da concentração de uma associação", async () => {
  const resultado = await consultarEstoqueTekFarma("dipirona", { ambiente, consultar: async (_config, sql) =>
    sql.includes("STARTING WITH") ? [{ DESCRICAO: "DIPIRONA 50MG/ML LIQ 100ML", SALDO: 2 }] : [],
  });
  assert.equal(resultado, "saldo_positivo_nominal");
});

test("TekFarma nunca amplia apresentação, concentração ou código informados", async () => {
  for (const termo of ["0123456700012", "SKU-01", "Diazepam 10 mg", "Dipirona gotas", "Diazepam 10 mg, caixa com 20 comprimidos"]) {
    let chamadas = 0;
    assert.equal(await consultarEstoqueTekFarma(termo, { ambiente, consultar: async () => {
      chamadas++;
      return [];
    } }), "sem_confirmacao");
    assert.equal(chamadas, 1);
  }
});

test("TekFarma não anuncia saldo quando a busca nominal atinge o limite de candidatos", async () => {
  assert.equal(await consultarEstoqueTekFarma("Dipirona", { ambiente, consultar: async (_config, sql) =>
    sql.includes("STARTING WITH") ? Array.from({ length: 51 }, () => ({ DESCRICAO: "DIPIRONA 500MG", SALDO: 10 })) : [],
  }), "sem_confirmacao");
});

test("TekFarma não interpreta um SKU alfabético explícito como nome", async () => {
  let chamadas = 0;
  assert.equal(await consultarEstoqueTekFarma("ABC", { ambiente, somenteExata: true, consultar: async () => {
    chamadas++;
    return [];
  } }), "sem_confirmacao");
  assert.equal(chamadas, 1);
});

test("TekFarma recusa configuração inválida ou privilegiada sem chamar o ERP", async () => {
  let chamadas = 0;
  const consultar = async () => { chamadas++; return []; };
  const alteracoes = [
    { TEKFARMA_COLUNA_DESCRICAO: undefined },
    { TEKFARMA_COLUNA_SALDO: "DESCRICAO" },
    { TEKFARMA_COLUNA_SALDO: 'ESTOQUE" OUTRA' },
    { TEKFARMA_SENHA: "" },
    { TEKFARMA_PORTA: "65536" },
    { TEKFARMA_USUARIO: "sysdba" },
    { TEKFARMA_USUARIO: "admin" },
    { TEKFARMA_PAPEL: "rdb$admin" },
  ];
  for (const ajuste of alteracoes) {
    const resultado = await consultarEstoqueTekFarma("Dipirona", { ambiente: { ...ambiente, ...ajuste }, consultar });
    assert.equal(resultado, "sem_confirmacao");
  }
  assert.equal(await consultarEstoqueTekFarma("   ", { ambiente, consultar }), "sem_confirmacao");
  assert.equal(chamadas, 0);
});

test("TekFarma exige uma única linha com saldo numérico positivo", async () => {
  const invalidos: unknown[][] = [
    [],
    [{ SALDO: 1 }, { SALDO: 1 }],
    [{ SALDO: 0 }, { SALDO: 1 }],
    [{ SALDO: null }],
    [{ SALDO: false }],
    [{ SALDO: 0 }],
    [{ SALDO: -2 }],
    [{ SALDO: Number.NaN }],
    [{ SALDO: Number.POSITIVE_INFINITY }],
    [{ SALDO: "0.000" }],
    [{ SALDO: "2,50" }],
    [{ SALDO: "12 embalagens" }],
    [{ saldo: 2 }],
  ];
  for (const linhas of invalidos) {
    const resultado = await consultarEstoqueTekFarma("Dipirona", { ambiente, consultar: async () => linhas });
    assert.equal(resultado, "sem_confirmacao");
  }

  assert.equal(await consultarEstoqueTekFarma("Dipirona", {
    ambiente, consultar: async () => [{ SALDO: 2 }],
  }), "saldo_positivo");
});

test("TekFarma permite que erro do ERP vire ausência de confirmação sem expor o motivo", async () => {
  const resultado = await consultarEstoqueTekFarma("Dipirona", {
    ambiente, consultar: async () => { throw new Error("Erro privado simulado do ERP"); },
  });
  assert.equal(resultado, "sem_confirmacao");
});
