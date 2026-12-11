import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { configuracaoConexaoTekFarma, consultarEstoqueTekFarma } from "../src/lib/farmacia/tekfarma/catalogo";
import { ErroDeTextoFirebird } from "../src/lib/farmacia/tekfarma/erro-texto";
import type { consultarFirebird } from "../src/lib/farmacia/tekfarma/firebird";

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

test("consulta detalhada distingue ausência, falta de saldo e falha, e exige a concentração pedida", async () => {
  const disponivel = { DESCRICAO: "DIPIRONA 500MG CX 20CP", SALDO: 2 };
  const outraDose = { DESCRICAO: "DIPIRONA 1500MG CX 20CP", SALDO: 5 };
  const consulta = (resultados: unknown[]) => consultarEstoqueTekFarma("Dipirona 500 mg", {
    ambiente, detalhada: true, consultar: async (_config, sql) => sql.includes("STARTING WITH") ? resultados : [],
  });
  assert.deepEqual(await consulta([disponivel, outraDose]), { produtos: [disponivel.DESCRICAO] });
  assert.equal(await consulta([{ ...disponivel, SALDO: 0 }, outraDose]), "sem_estoque");
  assert.equal(await consulta([outraDose]), "nao_localizado");
  assert.equal(await consulta([{ ...disponivel, SALDO: null }]), "sem_confirmacao");
  const comEmbalagem = await consultarEstoqueTekFarma("Dipirona 500 mg caixa com 20 comprimidos", {
    ambiente, detalhada: true, consultar: async (_config, sql) => sql.includes("STARTING WITH") ? [disponivel, outraDose] : [],
  });
  assert.deepEqual(comEmbalagem, { produtos: [disponivel.DESCRICAO] });
  const liquida = { DESCRICAO: "DIPIRONA 50MG/ML LIQ 100ML", SALDO: 3 };
  for (const [termo, esperado] of [
    ["Dipirona de 500", disponivel.DESCRICAO],
    ["Dipirona de 500 miligrama", disponivel.DESCRICAO],
    ["Dipirona de 50", liquida.DESCRICAO],
    ["Dipirona de 50 miligramas por mililitro", liquida.DESCRICAO],
  ]) {
    assert.deepEqual(await consultarEstoqueTekFarma(termo, { ambiente, detalhada: true,
      consultar: async (_config, sql) => sql.includes("STARTING WITH") ? [disponivel, outraDose, liquida] : [],
    }), { produtos: [esperado] }, termo);
  }
  assert.equal(await consultarEstoqueTekFarma("Dipirona", { ambiente, detalhada: true,
    consultar: async () => { throw new Error("timeout fictício"); } }), "sem_confirmacao");
});

test("consulta detalhada traz código autorizado como referência privada e ignora escolhas com o mesmo rótulo", async () => {
  const linhas = [{ DESCRICAO: "DIPIRONA 500MG CX 20CP 001247", SALDO: 1, CODIGO: "001247", EAN: null }];
  const consulta = () => consultarEstoqueTekFarma("Dipirona", { ambiente, detalhada: true,
    consultar: async (_config, comando) => {
      assert.match(comando, /CAST\("CODIGO" AS VARCHAR\(120\)\)\) AS "CODIGO"/u);
      return comando.includes("STARTING WITH") ? linhas : [];
    } });
  assert.deepEqual(await consulta(), { produtos: ["DIPIRONA 500MG CX 20CP"],
    referencias: [{ descricao: "DIPIRONA 500MG CX 20CP", idExterno: "codigo:001247" }] });
  linhas.push({ DESCRICAO: "DIPIRONA 500MG CX 20CP 001248", SALDO: 2, CODIGO: "001248", EAN: null });
  assert.deepEqual(await consulta(), { produtos: ["DIPIRONA 500MG CX 20CP"] });
});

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
    assert.match(sql, /^SELECT FIRST 2 TRIM\("DESCRICAO"\) AS "DESCRICAO", "ESTOQUE_ATUAL" AS "SALDO" FROM "PRODUTO_ONLINE" WHERE /);
    assert.match(sql, /UPPER\(TRIM\("DESCRICAO"\)\) = UPPER\(CAST\(\? AS VARCHAR\(120\)\)\)/);
    assert.match(sql, /TRIM\(CAST\("CODIGO" AS VARCHAR\(120\)\)\) = \?/);
    assert.match(sql, /TRIM\(CAST\("EAN" AS VARCHAR\(120\)\)\) = \?/);
    assert.doesNotMatch(sql, /\bLIKE\b/);
    assert.ok(!sql.includes(ean));
    assert.deepEqual(parametros, [ean, ean, ean]);
    return [{ DESCRICAO: "  DIAZEPAM 10MG CX 20CP - EAN: 0123456700012 - R$ 14,90  ", SALDO: "2.500" }];
  } });
  assert.deepEqual(resultado, { produtos: ["DIAZEPAM 10MG CX 20CP"] });
});

test("TekFarma devolve somente a descrição ao encontrar um PLU exato", async () => {
  const plu = "004216";
  const resultado = await consultarEstoqueTekFarma(plu, { ambiente, somenteExata: true, consultar: async (_config, sql, parametros) => {
    assert.match(sql, /TRIM\(CAST\("CODIGO" AS VARCHAR\(120\)\)\) = \?/);
    assert.doesNotMatch(sql, /STARTING WITH|\bLIKE\b|WHERE UPPER/);
    assert.deepEqual(parametros, [plu]);
    return [{ DESCRICAO: "  DIPIRONA 500MG ENV 10CP (004216) ", SALDO: 4 }];
  } });
  assert.deepEqual(resultado, { produtos: ["DIPIRONA 500MG ENV 10CP"] });
});

test("TekFarma não devolve o EAN consultado quando ele está sem rótulo no fim da descrição", async () => {
  const ean = "0123456700012";
  const resultado = await consultarEstoqueTekFarma(ean, { ambiente, consultar: async () => [
    { DESCRICAO: `DIPIRONA 500MG ENV 10CP ${ean}`, SALDO: 4 },
  ] });
  assert.deepEqual(resultado, { produtos: ["DIPIRONA 500MG ENV 10CP"] });
});

test("TekFarma não interpreta código explícito quando nenhuma coluna de código está configurada", async () => {
  let consultas = 0;
  const resultado = await consultarEstoqueTekFarma("004216", {
    ambiente: { ...ambiente, TEKFARMA_COLUNA_CODIGO: "", TEKFARMA_COLUNA_EAN: "" },
    somenteExata: true,
    consultar: async () => { consultas++; return []; },
  });
  assert.equal(resultado, "sem_confirmacao");
  assert.equal(consultas, 0);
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
  const resultado = await consultarEstoqueTekFarma("  Kit D'Água 20ml  ", {
    ambiente: { ...ambiente, TEKFARMA_PORTA: "3051", TEKFARMA_PAPEL: "consultar_catalogo",
      TEKFARMA_COLUNA_CODIGO: "", TEKFARMA_COLUNA_EAN: "" },
    consultar: async (config, sql, parametros) => {
      assert.equal(config.port, 3051);
      assert.equal(config.role, "consultar_catalogo");
      assert.doesNotMatch(sql, /\b(?:OR|CODIGO|EAN|LIKE)\b|D'Água/);
      assert.deepEqual(parametros, ["Kit D'Água 20ml"]);
      return [{ DESCRICAO: " Kit D'Água 20ml ", SALDO: 3n }];
    },
  });
  assert.deepEqual(resultado, { produtos: ["Kit D'Água 20ml"] });
});

test("TekFarma devolve as descrições distintas com saldo pelo nome", async () => {
  let consultas = 0;
  const resultado = await consultarEstoqueTekFarma("diazepam", { ambiente, consultar: async (_config, sql, parametros) => {
    consultas++;
    if (!sql.includes("STARTING WITH")) return [];
    assert.match(sql, /^SELECT FIRST 51 [\s\S]+ FROM "PRODUTO_ONLINE" WHERE /);
    assert.doesNotMatch(sql, /CONTAINING|\bLIKE\b|diazepam/i);
    assert.deepEqual(parametros, ["DIAZEPAM", "DIAZEPAM"]);
    return [
      { DESCRICAO: "DIAZEPAM 5MG CX 20CP", SALDO: 0 },
      { DESCRICAO: " DIAZEPAM 10MG CX 20CP ", SALDO: "3" },
      { DESCRICAO: "Diazepam 10mg  cx 20cp", SALDO: 2 },
      { DESCRICAO: "DIAZEPAM 5MG CX 30CP", SALDO: 1 },
    ];
  } });
  assert.equal(consultas, 2);
  assert.deepEqual(resultado, { produtos: ["DIAZEPAM 10MG CX 20CP", "DIAZEPAM 5MG CX 30CP"] });
});

test("TekFarma encontra Paracetamol pelo nome em descrições com marcador de catálogo", async () => {
  const cadastrados = [
    { DESCRICAO: "- PARACETAMOL 500MG 20 CPS / OUT PARACETAMOL / ( ND )", SALDO: 5 },
    { DESCRICAO: "- PARACETAMOL 750MG 20 CPS REV", SALDO: 3 },
    { DESCRICAO: "- PARACETAMOL 200MG/ML GOTAS 15ML", SALDO: 0 },
    { DESCRICAO: "- PARACETAMOL 500MG 12 CPS / CAFEÍNA", SALDO: 4 },
    { DESCRICAO: "- PARACETAMOL 500MG 12 CPS / OUT CAFEÍNA / ( ND )", SALDO: 4 },
    { DESCRICAO: "- PARACETAMOL 500MG + CAFEÍNA / OUT PARACETAMOL / ( ND )", SALDO: 4 },
    { DESCRICAO: "- PARACETAMOLINA 500MG", SALDO: 7 },
  ];
  const consultar = async (_config: unknown, sql: string, [termo]: readonly unknown[]) => {
    if (!sql.includes("STARTING WITH")) return [];
    assert.equal(termo, "PARACETAMOL");
    const ignoraMarcador = sql.includes(`TRIM(LEADING '-' FROM TRIM("DESCRICAO"))`);
    return cadastrados.filter(({ DESCRICAO }) => {
      const descricao = ignoraMarcador ? DESCRICAO.replace(/^-+ */, "") : DESCRICAO;
      return descricao.startsWith(String(termo).toUpperCase());
    });
  };
  assert.deepEqual(await consultarEstoqueTekFarma("paracetamol", { ambiente, consultar }), {
    produtos: ["PARACETAMOL 500MG 20 CPS", "PARACETAMOL 750MG 20 CPS REV"],
  });
});

test("TekFarma lista as dosagens de um nome simples que também tenha descrição exata", async () => {
  const resultado = await consultarEstoqueTekFarma("Diazepam", { ambiente, consultar: async (_config, sql) =>
    sql.includes("STARTING WITH") ? [
      { DESCRICAO: "DIAZEPAM 5MG CX 20CP", SALDO: 2 },
      { DESCRICAO: "DIAZEPAM 10MG CX 20CP", SALDO: 3 },
    ] : [{ DESCRICAO: "DIAZEPAM", SALDO: 0 }],
  });
  assert.deepEqual(resultado, { produtos: ["DIAZEPAM 5MG CX 20CP", "DIAZEPAM 10MG CX 20CP"] });
});

test("TekFarma não combina um código alfabético com produtos de nome parecido", async () => {
  let consultas = 0;
  const resultado = await consultarEstoqueTekFarma("ABC", { ambiente, consultar: async () => {
    consultas++;
    return [{ DESCRICAO: "DIPIRONA 500MG ENV 10CP", SALDO: 4 }];
  } });
  assert.deepEqual(resultado, { produtos: ["DIPIRONA 500MG ENV 10CP"] });
  assert.equal(consultas, 1);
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
      { DESCRICAO: "DIPIRONA SOD 500MG C/OUTRO", SALDO: 2 },
      { DESCRICAO: "DIPIRONA 500MG ENV 10CP", SALDO: 0 },
    ] : [],
  });
  assert.equal(resultado, "sem_confirmacao");
});

test("TekFarma reconhece apresentações de dipirona com a variante antes da concentração", async () => {
  const resultado = await consultarEstoqueTekFarma("dipirona", { ambiente, consultar: async (_config, sql) =>
    sql.includes("STARTING WITH") ? [
      { DESCRICAO: "DIPIRONA 50MG/ML LIQ 100ML", SALDO: 2 },
      { DESCRICAO: "DIPIRONA SOD 500 MG 24X10 CPR EMS", SALDO: 2 },
      { DESCRICAO: "DIPIRONA MONOIDRATADA 500MG CX 10CP", SALDO: 1 },
    ] : [],
  });
  assert.deepEqual(resultado, { produtos: [
    "DIPIRONA 50MG/ML LIQ 100ML", "DIPIRONA SOD 500 MG 24X10 CPR EMS", "DIPIRONA MONOIDRATADA 500MG CX 10CP",
  ] });
});

test("TekFarma encontra as apresentações nasais registradas para o nome Neosoro", async () => {
  const produtos = [
    "NEOSORO ADULTO 30ML",
    "NEOSORO INFANTIL SOL NASAL 30ML",
    "NEOSORO GOTAS 15ML",
    "NEOSORO SPRAY 30 ML",
    "NEOSORO SOL. NASAL 30ML",
  ];
  const resultado = await consultarEstoqueTekFarma("Neosoro", { ambiente, consultar: async (_config, sql, parametros) => {
    if (!sql.includes("STARTING WITH")) return [];
    assert.deepEqual(parametros, ["NEOSORO", "NEOSORO"]);
    return produtos.map(DESCRICAO => ({ DESCRICAO, SALDO: 2 }));
  } });
  assert.deepEqual(resultado, { produtos });
});

test("TekFarma não amplia nome, associação ou público descrito ao ler qualificadores nasais", async () => {
  const resultado = await consultarEstoqueTekFarma("Neosoro", { ambiente, consultar: async (_config, sql) =>
    sql.includes("STARTING WITH") ? [
      { DESCRICAO: "NEOSOROFORTE ADULTO 30ML", SALDO: 3 },
      { DESCRICAO: "OUTRA MARCA NEOSORO ADULTO 30ML", SALDO: 2 },
      { DESCRICAO: "NEOSORO OUTRO SOL NASAL 30ML", SALDO: 2 },
      { DESCRICAO: "NEOSORO ADULTO SOL NASAL 30ML + OUTRO", SALDO: 2 },
      { DESCRICAO: "NEOSORO SPRAY 30ML C/OUTRO", SALDO: 2 },
      { DESCRICAO: "NEOSORO SPRAY 30ML COM OUTRO", SALDO: 2 },
      { DESCRICAO: "NEOSORO GOTAS 15ML E OUTRO", SALDO: 2 },
      { DESCRICAO: "NEOSORO INFANTIL ADULTO 30ML", SALDO: 2 },
      { DESCRICAO: "NEOSORO INFANTIL SOL NASAL 30ML", SALDO: 0 },
    ] : [],
  });
  assert.equal(resultado, "sem_confirmacao");

  const adulto = await consultarEstoqueTekFarma("Neosoro adulto", { ambiente, consultar: async (_config, sql) =>
    sql.includes("STARTING WITH") ? [
      { DESCRICAO: "NEOSORO ADULTO 30ML", SALDO: 2 },
      { DESCRICAO: "NEOSORO ADULTO INFANTIL 15ML", SALDO: 2 },
    ] : [],
  });
  assert.deepEqual(adulto, { produtos: ["NEOSORO ADULTO 30ML"] });
});

type LinhaDoCatalogo = { DESCRICAO: string; SALDO: number | string };

function consultarCatalogoFicticio(catalogo: readonly LinhaDoCatalogo[]) {
  const normalizar = (texto: string) => texto.replace(/^-+\s*/u, "").normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();
  return async (_config: unknown, sql: string, parametros: readonly string[]) => {
    const [termo, secundario] = parametros;
    if (sql.includes("STARTING WITH")) {
      assert.equal(termo, secundario);
      assert.match(sql, /POSITION\(' - ' IN .*COLLATE UNICODE_CI_AI/);
      assert.ok(!sql.includes(termo));
      return catalogo.filter(({ DESCRICAO }) => normalizar(DESCRICAO).startsWith(termo)
        || normalizar(DESCRICAO).split(" - ")[1]?.startsWith(secundario));
    }
    if (sql.includes("CONTAINING")) {
      const janela = Number(/FROM 1 FOR (\d+)\) COLLATE UNICODE_CI_AI/.exec(sql)?.[1]);
      assert.ok(janela >= 8 && janela <= 39);
      assert.equal(parametros.length, 3);
      assert.equal((sql.match(/CONTAINING CAST\(\?/g) ?? []).length, parametros.length);
      return catalogo.filter(({ DESCRICAO }) => parametros.some(trecho => normalizar(DESCRICAO).slice(0, janela).includes(trecho)));
    }
    return catalogo.filter(({ DESCRICAO }) => DESCRICAO.toUpperCase() === termo.toUpperCase());
  };
}

test("TekFarma encontra apresentações de marca pelo nome e pelo componente descrito", async () => {
  const produtos = ["ACALENTUS - MELATONINA GOTAS 20 ML -MARACUJA", "ACALENTUS - MELATONINA ORODISPERSIVEL C/120 CAPS"];
  const consultar = consultarCatalogoFicticio([
    ...produtos.map(DESCRICAO => ({ DESCRICAO, SALDO: 1 })),
    { DESCRICAO: "ACALENTUS - MELATONINA GOTAS 15 ML", SALDO: 0 },
    { DESCRICAO: "ACALENTUS - MELATONINA 2MG + OUTRO 5MG", SALDO: 3 },
    { DESCRICAO: "ASSOCIACAO + OUTRO - MELATONINA GOTAS 5 ML", SALDO: 3 },
    { DESCRICAO: "MELATONINAX 20 CAPS", SALDO: 8 },
    { DESCRICAO: "PROTÉX BARRA 85G", SALDO: 3 },
    { DESCRICAO: "MARCA HIGIENE 10UN", SALDO: 3 },
    { DESCRICAO: "DROPLET - SOLUCAO NASAL 100ML", SALDO: "0.25" },
  ]);
  for (const nome of ["Acalentus", "melatonina"]) {
    assert.deepEqual(await consultarEstoqueTekFarma(nome, { ambiente, consultar }), { produtos });
  }
  for (const nome of ["acalentos", "acalentu", "acallentus", "acalentsu"]) {
    assert.deepEqual(await consultarEstoqueTekFarma(nome, { ambiente, consultar }), { produtos, nomeEncontrado: "ACALENTUS" });
  }
  for (const [nome, produto] of [["protex", "PROTÉX BARRA 85G"], ["Marca Higiene", "MARCA HIGIENE 10UN"],
    ["droplet", "DROPLET - SOLUCAO NASAL 100ML"]]) {
    assert.deepEqual(await consultarEstoqueTekFarma(nome, { ambiente, consultar }), { produtos: [produto] });
  }
});

test("TekFarma pede conferência quando a grafia pode indicar mais de um cadastro", async () => {
  const descricoes = [
    { DESCRICAO: "ACALENTUS 20ML", SALDO: 3 },
    { DESCRICAO: "ACALENTAS 20ML", SALDO: 0 },
    { DESCRICAO: "NEOSORO SOL NASAL 30ML", SALDO: 3 },
  ];
  const consultar = consultarCatalogoFicticio(descricoes);
  assert.equal(await consultarEstoqueTekFarma("Acalentos", { ambiente, consultar }), "sem_confirmacao");
  assert.equal(await consultarEstoqueTekFarma("Pedinalsol", { ambiente, consultar }), "indisponivel");
  assert.equal(await consultarEstoqueTekFarma("ACALENTAS", { ambiente, consultar }), "indisponivel");
  assert.equal(await consultarEstoqueTekFarma("Acalentos 20 mL", { ambiente, consultar }), "sem_confirmacao");
  assert.equal(await consultarEstoqueTekFarma("Acalentos", { ambiente, consultar: async (_config, sql) =>
    sql.includes("CONTAINING") ? Array.from({ length: 501 }, () => descricoes[0]) : [],
  }), "sem_confirmacao");
});

test("TekFarma limita as descrições distintas retornadas para consulta nominal", async () => {
  const descricao = (indice: number) => `DIPIRONA 500MG CX ${indice + 1}CP`;
  const resultado = await consultarEstoqueTekFarma("Dipirona", { ambiente, consultar: async (_config, sql) =>
    sql.includes("STARTING WITH") ? Array.from({ length: 10 }, (_, indice) => ({ DESCRICAO: descricao(indice), SALDO: 2 })) : [],
  });
  assert.deepEqual(resultado, { produtos: Array.from({ length: 8 }, (_, indice) => descricao(indice)), temMais: true });
});

test("TekFarma nunca amplia apresentação, concentração ou código informados", async () => {
  for (const termo of ["0123456700012", "SKU-01", "Diazepam 10 mg", "Dipirona gotas", "Diazepam 10 mg, caixa com 20 comprimidos",
    "Neosoro gotas", "Neosoro spray", "Neosoro sol nasal", "Neosoro sol. nasal", "Neosoro 30ml"]) {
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
  const DESCRICAO = "Dipirona 500mg";
  const invalidos: unknown[][] = [
    [{ DESCRICAO, SALDO: 1 }, { DESCRICAO, SALDO: 1 }],
    [{ DESCRICAO, SALDO: 0 }, { DESCRICAO, SALDO: 1 }],
    [{ DESCRICAO, SALDO: null }],
    [{ DESCRICAO, SALDO: false }],
    [{ DESCRICAO, SALDO: 0 }],
    [{ DESCRICAO, SALDO: -2 }],
    [{ DESCRICAO, SALDO: Number.NaN }],
    [{ DESCRICAO, SALDO: Number.POSITIVE_INFINITY }],
    [{ DESCRICAO, SALDO: "0.000" }],
    [{ DESCRICAO, SALDO: "2,50" }],
    [{ DESCRICAO, SALDO: "12 embalagens" }],
    [{ DESCRICAO, saldo: 2 }],
    [{ DESCRICAO: " ", SALDO: 2 }],
    [{ DESCRICAO: "0123456700012", SALDO: 2 }],
    [{ DESCRICAO: "Dipirona\n500mg", SALDO: 2 }],
    [{ DESCRICAO: "x".repeat(181), SALDO: 2 }],
    [{ DESCRICAO, SALDO: 2, SKU: "IDENTIFICADOR-INTERNO" }],
    [{ SALDO: 2 }],
  ];
  for (const linhas of invalidos) {
    const resultado = await consultarEstoqueTekFarma("Dipirona", { ambiente, consultar: async () => linhas });
    assert.equal(resultado, "sem_confirmacao");
  }

  assert.deepEqual(await consultarEstoqueTekFarma("Dipirona", {
    ambiente, consultar: async () => [{ DESCRICAO, SALDO: 2 }],
  }), { produtos: [DESCRICAO] });
});

test("TekFarma permite que erro do ERP vire ausência de confirmação sem expor o motivo", async () => {
  let chamadas = 0;
  const resultado = await consultarEstoqueTekFarma("Dipirona", {
    ambiente, consultar: async () => { chamadas++; throw new Error("Erro privado simulado do ERP"); },
  });
  assert.equal(resultado, "sem_confirmacao");
  assert.equal(chamadas, 1);
});

test("uma descrição antiga não impede buscar outros produtos pelo saldo atual do TekFarma", async () => {
  const linha = (DESCRICAO: string, SALDO: string | null) => ({ DESCRICAO, SALDO, CODIGO: null, EAN: null });
  const antigo = "CÁFERO 500MG 20 CAPS";
  const utf8 = "ÁGUIAECO SPRAY 30ML";
  const paracetamol = "PARACETAMOL 500MG 20 CPS";
  const acalentus = "ACALENTUS - MELATONINA ORODISPERSIVEL C/120 CAPS";
  const tylenol = "TYLENOL 500MG 20CP";
  const perfis: string[] = [];
  let saldoParacetamol = "+4";
  const consultar: typeof consultarFirebird = async (_config, sql, parametros, perfil) => {
    perfis.push(perfil ?? "pontual");
    if (sql.includes("COLLATE UNICODE_CI_AI")) throw new ErroDeTextoFirebird();
    if (perfil !== "estoque") return [];
    assert.match(sql, /FROM "PRODUTO_ONLINE"/);
    assert.deepEqual(parametros, []);
    const original = [linha(`- ${paracetamol}`, saldoParacetamol), linha(utf8, "2"), linha("C\uFFFD FERO 500MG 20 CAPS", "1"),
      linha(acalentus, "1"), linha(tylenol, "1"), linha("NISTATINA 100000UI/ML GOTAS 50ML", null)];
    if (!sql.includes("WIN1252")) return original;
    const alternativo = [paracetamol, "OUTRA DECODIFICAÇÃO", antigo, acalentus, tylenol, "NISTATINA 100000UI/ML GOTAS 50ML"];
    return original.map((produto, indice) => ({ ...produto, LEGADO: alternativo[indice] }));
  };
  for (const [nome, descricao] of [["paracetamol", paracetamol], ["aguiaeco", utf8], ["cafero", antigo]]) {
    assert.deepEqual(await consultarEstoqueTekFarma(nome, { ambiente, consultar }), { produtos: [descricao] });
  }
  assert.deepEqual(perfis.slice(0, 4), ["pontual", "pontual", "estoque", "estoque"]);
  assert.deepEqual(await consultarEstoqueTekFarma("acalentos", { ambiente, consultar }), {
    produtos: [acalentus], nomeEncontrado: "ACALENTUS",
  });
  assert.deepEqual(await consultarEstoqueTekFarma("tilenol", { ambiente, consultar }), {
    produtos: [tylenol], nomeEncontrado: "TYLENOL",
  });
  saldoParacetamol = "0";
  assert.equal(await consultarEstoqueTekFarma("paracetamol", { ambiente, consultar }), "indisponivel");
  assert.equal(await consultarEstoqueTekFarma("nistatina", { ambiente, consultar }), "sem_confirmacao");
});

test("leitura de recuperação incompleta preserva saldo confirmado e não anuncia falta ou aproximação", async () => {
  const consultar: typeof consultarFirebird = async (_config, sql, _parametros, perfil) => {
    if (sql.includes("COLLATE UNICODE_CI_AI")) throw new ErroDeTextoFirebird();
    return perfil === "estoque" ? [
      { DESCRICAO: "ACALENTUS 20ML", SALDO: "3", CODIGO: null, EAN: null },
      { DESCRICAO: null, SALDO: "1", CODIGO: null, EAN: null },
    ] : [];
  };
  assert.deepEqual(await consultarEstoqueTekFarma("acalENTUS", { ambiente, consultar }), { produtos: ["ACALENTUS 20ML"] });
  assert.equal(await consultarEstoqueTekFarma("acalentos", { ambiente, consultar }), "sem_confirmacao");
  assert.equal(await consultarEstoqueTekFarma("Nistatina", { ambiente, consultar }), "sem_confirmacao");
});

test("TekFarma confirma ausência em busca nominal completa e distingue saldo ilegível", async () => {
  const consulta = (linhas: unknown[]) => consultarEstoqueTekFarma("Nezaldina", {
    ambiente, consultar: async (_config, sql) => sql.includes("STARTING WITH") ? linhas : [],
  });
  assert.equal(await consulta([]), "indisponivel");
  assert.equal(await consulta([
    { DESCRICAO: "NEZALDINA 300MG", SALDO: 0 }, { DESCRICAO: "NEZALDINA 500MG", SALDO: "-0.250" },
  ]), "indisponivel");
  assert.equal(await consulta([{ DESCRICAO: "NEZALDINA 300MG", SALDO: null }]), "sem_confirmacao");
  assert.equal(await consulta([{ DESCRICAO: "NEZALDINA OUTRO 300MG", SALDO: 1 }]), "sem_confirmacao");
});
