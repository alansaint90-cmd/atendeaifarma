import { randomUUID } from "node:crypto";
import { z } from "zod";
import { effectiveSettings } from "../settings/repository";
import { evolutionEventSchema } from "../evolution/schema";
import { streamKey } from "../evolution/queue";
import { agentBaseConfigSchema } from "./config";
import { configurarAgenteFarmacia as configurarAgente } from "../farmacia/configuracao-agente";
import { consultaEstoqueFarmacia, geradorFarmacia, responderComprovanteFarmacia } from "../farmacia/agente";
import { avisoFarmaciaFechada } from "../farmacia/horario-atendimento";
import { estadoPausaIa } from "../farmacia/atendimento";
import { incomingMessage, digest } from "./message";
import { agentePermiteDestinatario } from "./destinatarios";
import { generateReply, sendReply, type ContinuidadeEstoque, type MotivoTransferencia } from "./providers";
import { transcribeAudio } from "./audio";
import { processMessage } from "./processor";
import { agentRedis, agentKeys, owned } from "./redis";
import { finishEvent, messageStore } from "./store";
import { followupDaInstancia, settingsDaInstancia } from "../evolution/instancias";
import { followupStore } from "../followups/queue";
import { configuracaoPermiteFollowup, processFollowup } from "../followups/processor";
import { executarAgendamentos } from "../agendamentos/worker";
import { executarCampanhas } from "../farmacia/campanhas/worker";
import { chatbotDaInstancia } from "../chatbots/server-repository";
import { db } from "../db/client";
import { ofertaAindaSemResposta, registrarEnvioIa, type MensagemConfirmadaIa } from "../operacao/atribuir-ia";
import { pausaManualAtiva, pausarTransferencia } from "./pausa";
import { transferirAtendimento } from "../operacao/transferir";
import { deveAguardarResposta } from "./espera";
import { conversaApagadaAposMensagem } from "../operacao/apagar-conversa";
import { notificarSolicitacaoDePreco, processarAvisoAtendimento } from "../farmacia/avisos-atendimento";

const streamResult = z.array(z.tuple([z.string(), z.array(z.tuple([z.string(), z.array(z.string())]))]));
let started = false;
let lastLog = "";
function report(status: string) {
  if (lastLog !== status) { console.info(`Atende AI agente: ${status}`); lastLog = status; }
}

const dependenciasPadrao = { settings: effectiveSettings, generate: generateReply, send: sendReply,
  avisoForaDoHorario: () => avisoFarmaciaFechada(new Date()),
  apagada: (instancia: string, numero: string, instante: number, identidade: string) => conversaApagadaAposMensagem(db(), instancia, numero, instante, identidade),
  pausaConversa: (instancia: string, numero: string) => estadoPausaIa(db(), instancia, numero),
  transferir: (instancia: string, numero: string, destino: string, motivo?: MotivoTransferencia, origem?: MensagemConfirmadaIa["origem"]) =>
    transferirAtendimento(db(), instancia, numero, destino, motivo, origem),
  consultarEstoque: (instancia: string, mensagem: Parameters<typeof consultaEstoqueFarmacia>[2], termo: string, continuidade?: ContinuidadeEstoque, termosAdicionais?: string[]) => consultaEstoqueFarmacia(db(), instancia, mensagem)(termo, continuidade, termosAdicionais),
  notificarPreco: (instancia: string, numero: string, origem: MensagemConfirmadaIa["origem"]) => notificarSolicitacaoDePreco(db(), instancia, numero, origem),
  ofertaSemResposta: (instancia: string, numero: string, origem: MensagemConfirmadaIa["origem"]) => ofertaAindaSemResposta(db(), instancia, numero, origem),
  registrarEnvio: (instancia: string, id: string, mensagem?: MensagemConfirmadaIa) => registrarEnvioIa(db(), instancia, id, mensagem),
  chatbot: (instancia: string) => chatbotDaInstancia(db(), instancia) };
export async function runAgentTick(substituicoes: Partial<typeof dependenciasPadrao> = {}) {
  const dependencies = { ...dependenciasPadrao, ...substituicoes,
    apagada: substituicoes.apagada ?? (Object.keys(substituicoes).length ? async () => false : dependenciasPadrao.apagada),
    ofertaSemResposta: substituicoes.ofertaSemResposta ?? (Object.keys(substituicoes).length ? async () => true : dependenciasPadrao.ofertaSemResposta),
    pausaConversa: substituicoes.pausaConversa ?? (Object.keys(substituicoes).length ? async () => undefined : dependenciasPadrao.pausaConversa),
    chatbot: substituicoes.chatbot ?? (Object.keys(substituicoes).length ? async () => null : dependenciasPadrao.chatbot) };
  const settings = await dependencies.settings();
  if (!settings.REDIS_URL) { report("Redis não configurado"); return; }
  const client = agentRedis(settings.REDIS_URL);
  const token = randomUUID();
  try {
    await client.connect();
    if (!await client.set(agentKeys.lock, token, "PX", 120000, "NX")) return;
    const iaPausada = async (instancia: string, numero: string, conversa: string) => {
      const estado = await dependencies.pausaConversa(instancia, numero);
      return Boolean(estado?.bloqueada) || await pausaManualAtiva(client, conversa, Date.now(), estado?.retomadaEm);
    };
    const config = agentBaseConfigSchema.safeParse(settings);
    const status = settings.AI_ENABLED !== "true" ? "desativado" : config.success ? "ativo" : "configuracao_incompleta";
    const previous = await client.get(agentKeys.heartbeat);
    const last = previous ? JSON.parse(previous) as { lastResult?: string; lastCode?: string; lastAt?: string } : {};
    await client.set(agentKeys.heartbeat, JSON.stringify({ status, at: new Date().toISOString(),
      lastResult: last.lastResult, lastCode: last.lastCode, lastAt: last.lastAt }), "EX", 180);
    report(status);
    if (!config.success) return;
    const followups = followupStore(client, token);
    try { await client.xgroup("CREATE", streamKey, agentKeys.group, "0", "MKSTREAM"); }
    catch (error) { if (!(error instanceof Error) || !error.message.includes("BUSYGROUP")) throw error; }
    // Retoma pendentes sem impedir que outros contatos entrem durante a espera de estoque.
    let raw = await client.xreadgroup("GROUP", agentKeys.group, agentKeys.consumer, "COUNT", 20, "STREAMS", streamKey, "0");
    const pendentes = streamResult.parse(raw ?? [])[0]?.[1] ?? [];
    raw = await client.xreadgroup("GROUP", agentKeys.group, agentKeys.consumer, "COUNT", 1, "STREAMS", streamKey, ">");
    const entries = [...pendentes, ...(streamResult.parse(raw ?? [])[0]?.[1] ?? [])];
    for (const [id, fields] of entries) {
      const payload = fields[fields.indexOf("payload") + 1] ?? "{}";
      let value: unknown;
      try { value = JSON.parse(payload); } catch { value = null; }
      const parsed = evolutionEventSchema.safeParse(value);
      const instancia = parsed.success ? parsed.data.instance : "";
      const ajustes = settingsDaInstancia(settings, instancia);
      const chatbot = ajustes ? await dependencies.chatbot(instancia) : null;
      const config = configurarAgente(ajustes, chatbot);
      const followupConfig = followupDaInstancia(settings, instancia);
      if (parsed.success && ajustes) await followups.observe(parsed.data, instancia);
      const message = parsed.success && config.success ? incomingMessage(parsed.data, instancia, Date.now(), true) : null;
      const store = message ? messageStore(client, token, message) : null;
      const permitido = message !== null && agentePermiteDestinatario(settings, message.number);
      // Preserve o registro de uma saída já reservada ou aceita antes da mudança de configuração.
      const envioAnterior = store && !permitido ? await store.read() : null;
      let result = "ignorada";
      if (message && store && config.success && (permitido || envioAnterior?.confirmarEncaminhamento || envioAnterior?.status === "enviando")) {
        const pausada = permitido && await iaPausada(instancia, message.number, message.conversation);
        if (permitido && !pausada
          && deveAguardarResposta(config.data.agendaConsultas, message.timestamp)) return false;
        const atendimentoAtivo = async () => {
          const vigentes = await dependencies.settings();
          if (!agentePermiteDestinatario(vigentes, message.number)) return false;
          const atual = configurarAgente(settingsDaInstancia(vigentes, instancia), await dependencies.chatbot(instancia));
          return atual.success && JSON.stringify(atual.data) === JSON.stringify(config.data)
            && !await dependencies.apagada(instancia, message.number, message.timestamp, message.identity)
            && !await iaPausada(instancia, message.number, message.conversation) && await client.get(agentKeys.lock) === token;
        };
        result = await dependencies.apagada(instancia, message.number, message.timestamp, message.identity) ? "conversa_apagada"
          : pausada && !(await store.read())?.confirmarEncaminhamento ? "pausa_manual" : await processMessage(message, config.data, {
          ...store, generate: substituicoes.generate ?? geradorFarmacia(db(), instancia, message), send: dependencies.send, transcribe: transcribeAudio,
          avisoForaDoHorario: dependencies.avisoForaDoHorario,
          receberMidia: () => responderComprovanteFarmacia(db(), instancia, message),
          consultarEstoque: (termo, continuidade, termosAdicionais) => dependencies.consultarEstoque(instancia, message, termo, continuidade, termosAdicionais),
          notificarPreco: async () => await atendimentoAtivo() && dependencies.notificarPreco(instancia, message.number,
            { identidade: message.identity, instante: message.timestamp }),
          registrarParte: async (id, texto, encaminharEntrega) => {
            await followups.outgoing(instancia, id);
            await dependencies.registrarEnvio(instancia, id, texto ? { numero: message.number, texto,
              origem: { identidade: message.identity, instante: message.timestamp }, ...(encaminharEntrega && { encaminharEntrega }) } : undefined);
            if(encaminharEntrega)await pausarTransferencia(client, token, message.conversation, Date.now(), false);
          },
          transferir: async (destino, motivo) => {
            const foraEscopo = motivo === "fora_escopo";
            if (foraEscopo && !agentePermiteDestinatario(await dependencies.settings(), message.number)) return false;
            const origem = motivo === "estoque_tekfarma" || foraEscopo ? { identidade: message.identity, instante: message.timestamp } : undefined;
            if (await dependencies.transferir(instancia, message.number, destino, motivo, origem) === false) return false;
            // O encaminhamento com motivo mantém a pausa no PostgreSQL até a equipe devolver à IA.
            await pausarTransferencia(client, token, message.conversation, Date.now(), !motivo);
          },
          enabled: atendimentoAtivo,
        });
        if (result === "pausada" && await iaPausada(instancia, message.number, message.conversation)) result = "pausa_manual";
        if (result === "pausada" && await dependencies.apagada(instancia, message.number, message.timestamp, message.identity)) result = "conversa_apagada";
        const state = await store.read();
        if (state?.status === "enviada" && state.providerId && !await dependencies.apagada(instancia, message.number, message.timestamp, message.identity)) {
          // Estados antigos não registravam cada parte antes da confirmação.
          if (!state.providerIds?.includes(state.providerId)) {
            await dependencies.registrarEnvio(config.data.EVOLUTION_INSTANCE_NAME, state.providerId);
            await followups.outgoing(config.data.EVOLUTION_INSTANCE_NAME, state.providerId);
          }
          if (permitido && !state.transferencia && !state.consulta && !state.encaminharEntrega && !state.foraDoHorario && state.configHash === digest(JSON.stringify(config.data))) {
            if (state.ofertaConfirmadaEm !== undefined) {
              if (await atendimentoAtivo()) await followups.scheduleOferta(message, instancia, state.configHash, state.ofertaConfirmadaEm);
            } else if (!state.estoque && followupConfig.instance === config.data.EVOLUTION_INSTANCE_NAME) {
              await followups.schedule(message, followupConfig);
            }
          }
        }
        await client.set(agentKeys.heartbeat, JSON.stringify({ status: "ativo", at: new Date().toISOString(),
          lastResult: result, lastCode: state?.code ?? null, lastAt: new Date().toISOString() }), "EX", 180);
      }
      if (result === "aguardando_estoque") continue;
      if (result !== "repetir" && result !== "pausada") {
        const archive = JSON.stringify({ event: parsed.success ? parsed.data.event : "invalido", message });
        await finishEvent(client, token, id, archive, result);
      }
      report(result);
      return result !== "repetir" && result !== "pausada";
    }
    const job = await followups.due();
    if (job) {
      if (!agentePermiteDestinatario(settings, job.number)) {
        await followups.finish(job, job.status === "enviando" ? "incerto" : "cancelado");
        return true;
      }
      const instancia = job.instance ?? settings.EVOLUTION_INSTANCE_NAME ?? "";
      const oferta = job.tipo === "oferta_estoque";
      if (oferta && job.status === "enviando") { await followups.finish(job, "incerto"); return true; }
      if (await dependencies.apagada(instancia, job.number, job.started / 1000, job.identity)) { await followups.finish(job, "cancelado"); return; }
      const chatbot = settingsDaInstancia(settings, instancia) ? await dependencies.chatbot(instancia) : null;
      const config = configurarAgente(settingsDaInstancia(settings, instancia), chatbot);
      if (!config.success) { await followups.finish(job, "cancelado"); return; }
      const followupConfig = followupDaInstancia(settings, instancia);
      const revisaoAgente = digest(JSON.stringify(config.data));
      const origem = { identidade: job.identity, instante: job.started / 1000 };
      if (oferta && (dependencies.avisoForaDoHorario() || await iaPausada(instancia, job.number, job.conversation)
        || !await dependencies.ofertaSemResposta(instancia, job.number, origem))) {
        await followups.finish(job, "cancelado"); return true;
      }
      await processFollowup(job, followupConfig, {
        save: followups.save, finish: result => followups.finish(job, result),
        enabled: async () => {
          const currentSettings = await dependencies.settings();
          if (!agentePermiteDestinatario(currentSettings, job.number)) return false;
          const currentFollowup = followupDaInstancia(currentSettings, instancia);
          const currentBot = await dependencies.chatbot(instancia);
          const current = configurarAgente(settingsDaInstancia(currentSettings, instancia), currentBot);
          return current.success && JSON.stringify(current.data) === JSON.stringify(config.data)
            && !await dependencies.apagada(instancia, job.number, job.started / 1000, job.identity)
            && configuracaoPermiteFollowup(job, currentFollowup, revisaoAgente)
            && (oferta ? !dependencies.avisoForaDoHorario() : currentFollowup.instance === config.data.EVOLUTION_INSTANCE_NAME)
            && !await iaPausada(instancia, job.number, job.conversation)
            && await client.get(agentKeys.lock) === token && await client.xlen(streamKey) === 0;
        },
        confirmarSilencio: () => dependencies.ofertaSemResposta(instancia, job.number, origem),
        send: (number, text) => dependencies.send(config.data, number, text),
        delivered: async (id, text) => {
          await followups.outgoing(config.data.EVOLUTION_INSTANCE_NAME, id);
          await dependencies.registrarEnvio(instancia, id, { numero: job.number, texto: text, origem });
          await followups.history(job, text, digest(config.data.AI_SYSTEM_PROMPT));
        },
      }, Date.now(), revisaoAgente);
    }
  } finally {
    if (client.status === "ready") await client.eval(owned + "redis.call('DEL', KEYS[1]); return 1", 1, agentKeys.lock, token).catch(() => {});
    client.disconnect();
  }
}

export function startAgentWorker() {
  if (started) return;
  started = true;
  let processandoAviso = false;
  const avisarEquipe = async () => {
    processandoAviso = true;
    try { await processarAvisoAtendimento(db()); }
    catch { console.error("Atende AI: falha ao processar aviso de atendimento; confira a fila."); }
    finally { processandoAviso = false; }
  };
  const loop = async () => {
    let processed = false;
    try { await executarAgendamentos(); }
    catch { console.error("Atende AI: falha ao processar agendamentos; confira banco e configuração."); }
    try { await executarCampanhas(); } catch { console.error("Atende AI: falha ao processar campanhas; confira a fila."); }
    try { processed = Boolean(await runAgentTick()); }
    catch { report("falha de configuração, Redis ou processamento; nova tentativa em 5 segundos"); }
    if (!processandoAviso) void avisarEquipe();
    const timer = setTimeout(() => void loop(), processed ? 100 : 5000);
    timer.unref();
  };
  void loop();
}
