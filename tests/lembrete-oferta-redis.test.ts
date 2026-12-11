import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { agentKeys, agentRedis } from "../src/lib/agent/redis";
import { digest, incomingMessage } from "../src/lib/agent/message";
import { aliasKey } from "../src/lib/agent/pausa";
import type { DeliveryState } from "../src/lib/agent/processor";
import type { RespostaGerada, Turn } from "../src/lib/agent/providers";
import { runAgentTick } from "../src/lib/agent/worker";
import { listarFilaFollowups, modificarFilaFollowup } from "../src/lib/agendamentos/fila-followups";
import { chatbotExample } from "../src/lib/chatbots/defaults";
import { enqueueEvolutionEventWithClient, streamKey } from "../src/lib/evolution/queue";
import type { EvolutionEvent } from "../src/lib/evolution/schema";
import { atrasoLembreteOfertaMs, mensagemLembreteOferta } from "../src/lib/farmacia/lembrete-oferta";
import type { FollowupJob } from "../src/lib/followups/processor";
import { followupQueue } from "../src/lib/followups/queue";

test("Redis real: retoma o texto reunido após falha e não responde aos fragmentos duplicados", { skip: !process.env.TEST_REDIS_URL }, async () => {
  const url = new URL(process.env.TEST_REDIS_URL!);
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && url.pathname === "/15");
  url.pathname = "/13";
  const client = agentRedis(url.toString());
  await client.connect();
  const instancia = `turno-${randomUUID()}`;
  const numero = "5511999990001";
  const timestamp = Math.floor(Date.now() / 1000);
  const evento = (texto: string): EvolutionEvent => ({ instance: instancia, event: "messages.upsert", data: {
    key: { id: randomUUID(), remoteJid: `${numero}@s.whatsapp.net`, fromMe: false },
    messageTimestamp: timestamp, message: { conversation: texto },
  } });
  const primeira = evento("Bom dia"), ultima = evento("Tem dipirona 500 mg?");
  const [mensagemInicial, mensagemFinal] = [primeira, ultima].map(item => incomingMessage(item, instancia)!);
  const chave = (tipo: string, id: string) => `atendeia:{evolution}:${tipo}:${id}`;
  const geracoes: string[] = [], envios: string[] = [], origens: string[] = [];
  const agoraInicial = Date.now();
  let agora = agoraInicial + 500;
  const tick = () => runAgentTick({ agoraFila: () => agora,
    settings: async () => ({ AI_ENABLED: "true", OPENAI_API_KEY: "sk-teste", OPENAI_MODEL: "teste", EVOLUTION_API_URL: "https://example.invalid",
      EVOLUTION_API_KEY: "teste", EVOLUTION_INSTANCE_NAME: instancia, REDIS_URL: url.toString() }),
    chatbot: async () => ({ ...chatbotExample, context: "Teste de agrupamento" }), avisoForaDoHorario: () => undefined,
    generate: async (_config, _historico, texto) => {
      geracoes.push(texto);
      if (geracoes.length === 1) throw new Error("Falha simulada de geração");
      return "Resposta única";
    },
    send: async (_config, _numero, texto) => { envios.push(texto); return randomUUID(); },
    registrarEnvio: async (_instancia, _id, mensagem) => { if (mensagem) origens.push(mensagem.origem.identidade); },
  });
  try {
    await client.xadd(streamKey, `${agoraInicial}-0`, "payload", JSON.stringify(primeira));
    await tick();
    assert.deepEqual(geracoes, []);
    await client.xadd(streamKey, `${agoraInicial + 1000}-0`, "payload", JSON.stringify(ultima));
    agora = agoraInicial + 8999;
    await tick();
    assert.deepEqual(geracoes, []);

    agora++;
    await tick();
    assert.deepEqual(geracoes, ["Bom dia\nTem dipirona 500 mg?"]);
    assert.equal(await client.xlen(streamKey), 1);
    await client.xadd(streamKey, `${agoraInicial + 2000}-0`, "payload", JSON.stringify({ ...primeira, date_time: "novo envelope" }));
    await tick();
    await tick();
    assert.deepEqual(geracoes, ["Bom dia\nTem dipirona 500 mg?", "Bom dia\nTem dipirona 500 mg?"]);
    assert.deepEqual(envios, ["Resposta única"]);
    assert.deepEqual(origens, [mensagemFinal.identity]);
    assert.equal(await client.xlen(streamKey), 0);
  } finally {
    await client.del(streamKey, agentKeys.lock, agentKeys.archive, agentKeys.heartbeat, chave("history", mensagemFinal.conversation),
      chave("text-turn", mensagemFinal.identity), chave("reply", mensagemFinal.identity), chave("reply", mensagemInicial.identity));
    client.disconnect();
  }
});

test("Redis real: oferta aguarda cinco minutos, mantém a lista no histórico e envia um único lembrete", { skip: !process.env.TEST_REDIS_URL }, async t => {
  const url = new URL(process.env.TEST_REDIS_URL!);
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && url.pathname === "/15");
  url.pathname = "/13";
  const client = agentRedis(url.toString());
  await client.connect();
  const instancia = `lembrete-${randomUUID()}`;
  const numero = "5511999990001";
  const telefoneDoModoTeste = "5511999990002";
  const oferta = "Opa, temos estas opções disponíveis:\n1. Dipirona 50 mg/mL\n2. Dipirona sódica 500 mg";
  const envios: string[] = [];
  const origem = (texto: string, timestamp = Math.floor(Date.now() / 1000)): EvolutionEvent => ({
    instance: instancia, event: "messages.upsert", data: {
      key: { id: randomUUID(), remoteJid: `${numero}@s.whatsapp.net`, fromMe: false },
      messageTimestamp: timestamp, message: { conversation: texto },
    },
  });
  const conversa = incomingMessage(origem("Dipirona"), instancia)!.conversation;
  const prefixo = "atendeia:{evolution}:";
  const chaveJob = prefixo + "followup:" + conversa;
  const chaveHistorico = prefixo + "history:" + conversa;
  const lid = "84565730912@lid";
  const vinculoLid = aliasKey(digest(`${instancia}:${lid}`));
  const chavesDeResposta = new Set<string>();
  const lerJob = async (): Promise<FollowupJob | null> => {
    const raw = await client.get(chaveJob);
    return raw ? JSON.parse(raw) as FollowupJob : null;
  };
  const tornarDevido = async () => {
    const job = await lerJob();
    assert.ok(job);
    const due = Date.now() - 1;
    await client.set(chaveJob, JSON.stringify({ ...job, due }));
    await client.zadd(followupQueue, due, conversa);
  };
  let bloqueada = false, foraDoHorario = false, modoTeste = false, falharEnvio = false, respondeuNoBanco = false;
  const settings = async () => ({ AI_ENABLED: "true" as const, OPENAI_API_KEY: "sk-teste", OPENAI_MODEL: "teste",
    EVOLUTION_API_URL: "https://example.invalid", EVOLUTION_API_KEY: "teste", EVOLUTION_INSTANCE_NAME: instancia,
    REDIS_URL: url.toString(), AI_TEST_MODE: modoTeste ? "true" as const : "false" as const, AI_TEST_WHATSAPP_NUMBER: telefoneDoModoTeste });
  const tick = () => runAgentTick({ settings, agoraFila: () => Date.now() + 20000, avisoForaDoHorario: () => foraDoHorario ? "A farmácia está fechada." : undefined,
    pausaConversa: async () => ({ bloqueada, retomadaEm: 0 }),
    chatbot: async () => ({ ...chatbotExample, context: "Teste fictício de oferta", perguntarNome: false }),
    ofertaSemResposta: async () => !respondeuNoBanco,
    generate: async (_config, _history, texto): Promise<RespostaGerada> => texto.startsWith("Tem")
      ? { consultarEstoque: "Dipirona", ...(!texto.includes("consulta inicial") && { continuidade: { produtoIds: [], compraAssistida: true } }) }
      : "Quantas embalagens você deseja?",
    consultarEstoque: async () => ({ mensagens: [oferta], acompanharOferta: true }), registrarEnvio: async () => {},
    send: async (_config, destinatario, texto) => {
      assert.equal(destinatario, numero);
      envios.push(texto);
      if (falharEnvio && texto === mensagemLembreteOferta) throw new Error("Entrega fictícia incerta");
      return randomUUID();
    },
  });
  const receber = async (texto: string, timestamp?: number) => {
    const event = origem(texto, timestamp);
    const entrada = incomingMessage(event, instancia)!;
    const chave = prefixo + "reply:" + entrada.identity;
    chavesDeResposta.add(chave);
    await enqueueEvolutionEventWithClient(client, event);
    await tick();
    return { chave, entrada };
  };
  try {
    await t.test("agenda do aceite do último balão, exibe na central e mantém histórico de escolha", async () => {
      const { chave } = await receber("Tem dipirona?");
      const estado = JSON.parse((await client.get(chave))!) as DeliveryState;
      const job = await lerJob();
      assert.ok(job && estado.ofertaConfirmadaEm);
      assert.equal(job.tipo, "oferta_estoque");
      assert.equal(job.due, estado.ofertaConfirmadaEm + atrasoLembreteOfertaMs);
      assert.deepEqual(envios, ["Consultando…", oferta]);
      const item = (await listarFilaFollowups(client, await settings())).find(linha => linha.id === conversa);
      assert.equal(item?.mensagem, mensagemLembreteOferta);
      assert.equal(item?.origemNome, "Follow-up · oferta de estoque");
      await tick();
      assert.deepEqual(envios, ["Consultando…", oferta]);
      await tornarDevido(); await tick(); await tick();
      assert.deepEqual(envios, ["Consultando…", oferta, mensagemLembreteOferta]);
      assert.equal(await lerJob(), null);
      const historico = (await client.lrange(chaveHistorico, -2, -1)).map(linha => JSON.parse(linha) as Turn);
      assert.ok(historico[0]?.content.endsWith(oferta));
      assert.equal(historico[1]?.content, mensagemLembreteOferta);
    });

    await t.test("resposta no mesmo segundo e cancelamento da central encerram o lembrete", async () => {
      const timestamp = Math.floor(Date.now() / 1000);
      await receber("Tem dipirona?", timestamp);
      await tornarDevido();
      await receber("Quero a dipirona 2", timestamp); await tick();
      assert.equal(await lerJob(), null);
      assert.equal(envios.filter(texto => texto === mensagemLembreteOferta).length, 1);

      await receber("Tem dipirona?");
      const item = (await listarFilaFollowups(client, await settings())).find(linha => linha.id === conversa);
      assert.ok(item);
      await modificarFilaFollowup(client, item, "cancelar", item, "gestor-ficticio");
      assert.equal(await lerJob(), null);
    });

    await t.test("mensagem de um LID já vinculado cancela o lembrete mesmo sem telefone no evento", async () => {
      await receber("Tem dipirona?"); await tornarDevido();
      await client.set(vinculoLid, conversa);
      await enqueueEvolutionEventWithClient(client, { instance: instancia, event: "messages.upsert", data: {
        key: { id: randomUUID(), fromMe: false, remoteJid: lid }, messageTimestamp: Math.floor(Date.now() / 1000),
        message: { conversation: "Minha escolha" },
      } });
      await tick(); await tick();
      assert.equal(await lerJob(), null);
      assert.equal(envios.filter(texto => texto === mensagemLembreteOferta).length, 1);
    });

    await t.test("uma resposta durante a espera inicial impede recriar o lembrete da oferta antiga", async () => {
      const timestamp = Math.floor(Date.now() / 1000);
      const { chave } = await receber("Tem dipirona? consulta inicial", timestamp);
      await receber("2", timestamp);
      const estado = JSON.parse((await client.get(chave))!) as DeliveryState;
      assert.ok(estado.estoque);
      estado.estoque.prazo = Date.now() - 1;
      await client.set(chave, JSON.stringify(estado));
      await tick();
      assert.equal(await lerJob(), null);
    });

    await t.test("pausa, expediente, Modo teste, resposta no banco e entrega incerta são respeitados", async () => {
      const anteriores = envios.filter(texto => texto === mensagemLembreteOferta).length;
      for (const restringir of [() => { bloqueada = true; }, () => { foraDoHorario = true; },
        () => { modoTeste = true; }, () => { respondeuNoBanco = true; }]) {
        await receber("Tem dipirona?"); await tornarDevido(); restringir(); await tick();
        assert.equal(await lerJob(), null);
        bloqueada = false; foraDoHorario = false; modoTeste = false; respondeuNoBanco = false;
      }
      assert.equal(envios.filter(texto => texto === mensagemLembreteOferta).length, anteriores);
      await receber("Tem dipirona?"); await tornarDevido();
      falharEnvio = true; await tick(); falharEnvio = false; await tick();
      assert.equal(await lerJob(), null);
      assert.equal(envios.filter(texto => texto === mensagemLembreteOferta).length, anteriores + 1);
    });
  } finally {
    await client.del(streamKey, agentKeys.lock, agentKeys.archive, agentKeys.heartbeat, chaveJob, chaveHistorico, vinculoLid, followupQueue,
      ...chavesDeResposta);
    client.disconnect();
  }
});
