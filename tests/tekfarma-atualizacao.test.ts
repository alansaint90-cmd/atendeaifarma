import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { agentRedis } from "../src/lib/agent/redis";
import { executarAtualizacaoTekFarma } from "../src/lib/farmacia/tekfarma/atualizacao";

test("tentativa automática do TekFarma ocupa a janela mesmo quando o ERP está indisponível", async () => {
  const urlRedis = "redis://tekfarma.exemplo.invalid";
  let agora = 0, reservadaAte = 0, consultas = 0, desconexoes = 0;
  const dependencias: NonNullable<Parameters<typeof executarAtualizacaoTekFarma>[0]> = {
    configuracoes: async () => ({ REDIS_URL: urlRedis }),
    criarRedis: url => {
      assert.equal(url, urlRedis);
      return {
        connect: async () => {},
        set: async (chave, _valor, unidade, validade, condicao) => {
          assert.equal(chave, "atendeia:{tekfarma}:atualizacao-automatica");
          assert.equal(unidade, "PX");
          assert.equal(condicao, "NX");
          assert.equal(validade, 1_800_000);
          if (agora < reservadaAte) return null;
          reservadaAte = agora + validade;
          return "OK";
        },
        disconnect: () => { desconexoes++; },
      };
    },
    atualizar: async () => {
      consultas++;
      return consultas === 1 ? "indisponivel" : "atualizado";
    },
  };

  const replicas = await Promise.all([
    executarAtualizacaoTekFarma(dependencias), executarAtualizacaoTekFarma(dependencias),
  ]);
  assert.equal(replicas.filter(resultado => resultado === "indisponivel").length, 1);
  assert.equal(consultas, 1);
  agora = 1_799_999;
  assert.equal(await executarAtualizacaoTekFarma(dependencias), undefined);
  assert.equal(consultas, 1);
  agora++;
  assert.equal(await executarAtualizacaoTekFarma(dependencias), "atualizado");
  assert.equal(consultas, 2);
  assert.equal(desconexoes, 4);
});

test("tentativa automática do TekFarma só consulta após obter a janela no Redis efetivo", async () => {
  const atualizar = async () => assert.fail("Não deveria consultar o Firebird sem a janela.");
  await executarAtualizacaoTekFarma({
    configuracoes: async () => ({}),
    criarRedis: () => assert.fail("Não deveria conectar sem URL configurada."),
    atualizar,
  });

  let desconectou = false;
  await assert.rejects(executarAtualizacaoTekFarma({
    configuracoes: async () => ({ REDIS_URL: "redis://tekfarma.exemplo.invalid" }),
    criarRedis: () => ({
      connect: async () => { throw new Error("Redis de teste indisponível."); },
      set: async () => assert.fail("Não deveria reservar sem conexão."),
      disconnect: () => { desconectou = true; },
    }),
    atualizar,
  }), /Redis de teste indisponível/);
  assert.equal(desconectou, true);
});

test("Redis real: duas réplicas compartilham uma única tentativa de atualizar o TekFarma", { skip: !process.env.TEST_REDIS_URL }, async () => {
  const url = new URL(process.env.TEST_REDIS_URL!);
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/15");
  const chaveDeTeste = `atendeia:{tekfarma}:teste:${randomUUID()}`;
  let consultas = 0;
  const dependencias: NonNullable<Parameters<typeof executarAtualizacaoTekFarma>[0]> = {
    configuracoes: async () => ({ REDIS_URL: url.toString() }),
    criarRedis: endereco => {
      const redis = agentRedis(endereco);
      return {
        connect: () => redis.connect(),
        set: (_chave, valor, unidade, validade, condicao) => redis.set(chaveDeTeste, valor, unidade, validade, condicao),
        disconnect: () => redis.disconnect(),
      };
    },
    atualizar: async () => { consultas++; return "atualizado"; },
  };
  const resultados = await Promise.all([
    executarAtualizacaoTekFarma(dependencias), executarAtualizacaoTekFarma(dependencias),
  ]);
  assert.equal(resultados.filter(resultado => resultado === "atualizado").length, 1);
  assert.equal(consultas, 1);
  const redis = agentRedis(url.toString());
  try {
    await redis.connect();
    const validade = await redis.pttl(chaveDeTeste);
    assert.ok(validade > 0 && validade <= 1_800_000);
  } finally {
    redis.disconnect();
  }
});
