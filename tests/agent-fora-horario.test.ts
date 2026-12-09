import assert from "node:assert/strict";
import test from "node:test";
import type { AgentConfig } from "../src/lib/agent/config";
import type { IncomingMessage } from "../src/lib/agent/message";
import { processMessage, type DeliveryState, type ProcessingPort } from "../src/lib/agent/processor";

const config: AgentConfig = {
  AI_ENABLED: "true",
  AI_SYSTEM_PROMPT: "Você é a Débora da farmácia.",
  OPENAI_API_KEY: "teste-ficticio",
  OPENAI_MODEL: "modelo-teste",
  EVOLUTION_API_URL: "https://example.invalid",
  EVOLUTION_API_KEY: "teste-ficticio",
  EVOLUTION_INSTANCE_NAME: "farmacia-teste",
  REDIS_URL: "redis://127.0.0.1:6379/15",
  atendimento: { transferHuman: true, transferMedia: true, destination: "Equipe", transferNotice: "Encaminhando." },
};
const mensagem: IncomingMessage = { identity: "entrada-teste", conversation: "conversa", number: "5511999990001", timestamp: 1800000000, text: "Tem o produto?" };
const aviso = "Olá! Aqui é a Débora. A farmácia está fechada no momento. Abrimos amanhã às 7h.";

function cenario(ajustes: Partial<ProcessingPort> = {}) {
  let estado: DeliveryState | null = null;
  const envios: string[] = [], registros: [id: string, texto?: string][] = [];
  const porta: ProcessingPort = {
    read: async () => structuredClone(estado),
    write: async valor => { estado = structuredClone(valor); },
    enabled: async () => true,
    avisoForaDoHorario: () => aviso,
    history: async () => assert.fail("O aviso preserva o histórico comercial."),
    complete: async () => assert.fail("O aviso deve ser registrado somente no painel e no checkpoint."),
    transcribe: async () => assert.fail("Áudio recebido fora do horário não exige transcrição."),
    receberMidia: async () => assert.fail("Mídia não deve iniciar resposta comercial fora do horário."),
    generate: async () => assert.fail("A IA não gera resposta comercial fora do horário."),
    send: async (_config, _numero, texto) => {
      assert.equal(estado?.status, "enviando");
      envios.push(texto);
      return "envio-ficticio";
    },
    registrarParte: async (id, texto) => { registros.push([id, texto]); },
    transferir: async () => assert.fail("Fora do horário, não deve encaminhar."),
    ...ajustes,
  };
  return { porta, envios, registros };
}

test("aviso fora do horário cobre texto, áudio e mídia sem iniciar atendimento comercial", async () => {
  for (const entrada of [mensagem, { ...mensagem, text: "", audio: { id: "voz" } }, { ...mensagem, text: "[Imagem ou documento recebido]", midia: true }]) {
    const { porta, envios, registros } = cenario();
    assert.equal(await processMessage(entrada, config, porta), "enviada");
    assert.deepEqual(envios, [aviso]);
    assert.deepEqual(registros, [["envio-ficticio", aviso]]);
    assert.equal((await porta.read())?.foraDoHorario, true);
    assert.equal(await processMessage(entrada, config, porta), "enviada");
    assert.equal(envios.length, 1);
  }
});

test("aviso fora do horário respeita a pausa e não reenvia saída incerta", async () => {
  const bloqueada = cenario({ enabled: async () => false });
  assert.equal(await processMessage(mensagem, config, bloqueada.porta), "pausada");
  assert.deepEqual(bloqueada.envios, []);
  assert.equal(await bloqueada.porta.read(), null);

  let tentativas = 0;
  const incerta = cenario({ send: async () => { tentativas++; throw new Error("Falha de entrega simulada."); } });
  assert.equal(await processMessage(mensagem, config, incerta.porta), "incerta");
  assert.equal((await incerta.porta.read())?.foraDoHorario, true);
  assert.equal(await processMessage(mensagem, config, incerta.porta), "incerta");
  assert.equal(tentativas, 1);
});

test("retomada após a abertura substitui somente o aviso que ainda não foi enviado", async () => {
  let fechada = true;
  let verificacoes = 0;
  const respostaComercial = "Qual produto você procura?";
  const { porta, envios } = cenario({
    enabled: async () => ++verificacoes !== 2,
    avisoForaDoHorario: () => fechada ? aviso : undefined,
    history: async () => [],
    generate: async () => respostaComercial,
    complete: async () => {},
  });
  const semPerguntaDeNome = { ...config, perguntarNome: false };
  assert.equal(await processMessage(mensagem, semPerguntaDeNome, porta), "pausada");
  assert.equal((await porta.read())?.foraDoHorario, true);
  assert.deepEqual(envios, []);

  fechada = false;
  assert.equal(await processMessage(mensagem, semPerguntaDeNome, porta), "enviada");
  assert.deepEqual(envios, [respostaComercial]);
});
