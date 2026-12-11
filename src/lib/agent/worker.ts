import { randomUUID } from "node:crypto";
import { z } from "zod";
import { effectiveSettings } from "../settings/repository";
import { capacidadeFilaEvolution, streamKey } from "../evolution/queue";
import { agentBaseConfigSchema } from "./config";
import { configurarAgenteFarmacia as configurarAgente } from "../farmacia/configuracao-agente";
import { consultaEstoqueFarmacia, geradorFarmacia, responderComprovanteFarmacia } from "../farmacia/agente";
import { avisoFarmaciaFechada } from "../farmacia/horario-atendimento";
import { estadoPausaIa } from "../farmacia/atendimento";
import { digest } from "./message";
import { agentePermiteDestinatario } from "./destinatarios";
import { generateReply, sendReply, type ContinuidadeEstoque, type DetalhesConsultaEstoque, type MotivoTransferencia } from "./providers";
import { transcribeAudio } from "./audio";
import { processMessage } from "./processor";
import { agentRedis, agentKeys, owned } from "./redis";
import { chaveEntrega, finishEvent, messageStore } from "./store";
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
import { entradaDeTexto, lerEntradasFila, lerTurnoReservado, prepararTurno, reservarTurno } from "./turno-texto";
import { conversaApagadaAposMensagem } from "../operacao/apagar-conversa";
import { processarAvisoAtendimento } from "../farmacia/avisos-atendimento";

const streamResult = z.array(z.tuple([z.string(), z.array(z.tuple([z.string(), z.array(z.string())]))]));
let started = false;
let lastLog = "";
function report(status: string) {
  if (lastLog !== status) { console.info(`Atende AI agente: ${status}`); lastLog = status; }
}

const dependenciasPadrao = { settings: effectiveSettings, generate: generateReply, send: sendReply, agoraFila: Date.now,
  avisoForaDoHorario: () => avisoFarmaciaFechada(new Date()),
  apagada: (instancia: string, numero: string, instante: number, identidade: string) => conversaApagadaAposMensagem(db(), instancia, numero, instante, identidade),
  pausaConversa: (instancia: string, numero: string, instante?: number) => estadoPausaIa(db(), instancia, numero, instante),
  transferir: (instancia: string, numero: string, destino: string, motivo?: MotivoTransferencia, origem?: MensagemConfirmadaIa["origem"]) =>
    transferirAtendimento(db(), instancia, numero, destino, motivo, origem),
  consultarEstoque: (instancia: string, mensagem: Parameters<typeof consultaEstoqueFarmacia>[2], termo: string, continuidade?: ContinuidadeEstoque, termosAdicionais?: string[], detalhes?: DetalhesConsultaEstoque) => consultaEstoqueFarmacia(db(), instancia, mensagem)(termo, continuidade, termosAdicionais, detalhes),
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
    const iaPausada = async (instancia: string, numero: string, conversa: string, instante: number) => {
      const estado = await dependencies.pausaConversa(instancia, numero, instante);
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
    // O prazo é comparado com o início da leitura, para que uma chegada concorrente não fique fora da janela.
    const agora = dependencies.agoraFila();
    let raw = await client.xreadgroup("GROUP", agentKeys.group, agentKeys.consumer, "COUNT", capacidadeFilaEvolution, "STREAMS", streamKey, "0");
    const pendentes = streamResult.parse(raw ?? [])[0]?.[1] ?? [];
    raw = await client.xreadgroup("GROUP", agentKeys.group, agentKeys.consumer, "COUNT", capacidadeFilaEvolution, "STREAMS", streamKey, ">");
    const entradas = lerEntradasFila([...pendentes, ...(streamResult.parse(raw ?? [])[0]?.[1] ?? [])], Date.now());
    const aguardando = new Set<string>();
    const reunidas = new Set<string>();
    let prazoMaisProximo = Infinity;
    for (const entrada of entradas) {
      if (reunidas.has(entrada.id)) continue;
      let id = entrada.id;
      const evento = entrada.evento;
      const instancia = evento?.instance ?? "";
      if (entrada.mensagem && aguardando.has(entrada.mensagem.conversation)) continue;
      const ajustes = settingsDaInstancia(settings, instancia);
      const chatbot = ajustes ? await dependencies.chatbot(instancia) : null;
      const config = configurarAgente(ajustes, chatbot);
      const followupConfig = followupDaInstancia(settings, instancia);
      if (evento && ajustes) await followups.observe(evento, instancia);
      let message = config.success ? entrada.mensagem : null;
      let store = message ? messageStore(client, token, message) : null;
      const permitido = message !== null && agentePermiteDestinatario(settings, message.number);
      // Preserve o registro de uma saída já reservada ou aceita antes da mudança de configuração.
      const envioAnterior = store && !permitido ? await store.read() : null;
      let result = "ignorada";
      if (message && store && config.success && (permitido || envioAnterior?.confirmarEncaminhamento || envioAnterior?.status === "enviando")) {
        let pausada = permitido && await iaPausada(instancia, message.number, message.conversation, message.timestamp);
        let apagada = await dependencies.apagada(instancia, message.number, message.timestamp, message.identity);
        const reservado = entradaDeTexto(entrada) ? await lerTurnoReservado(client, message.identity) : null;
        if (reservado) message = reservado;
        if (permitido && !pausada && !apagada) {
          if (!reservado && entradaDeTexto(entrada) && !await store.read()) {
            const turno = await prepararTurno(entrada, async ({ mensagem: candidata }) =>
              !await client.get(chaveEntrega(candidata.identity)) && !await lerTurnoReservado(client, candidata.identity)
              && !await iaPausada(instancia, candidata.number, candidata.conversation, candidata.timestamp)
              && !await dependencies.apagada(instancia, candidata.number, candidata.timestamp, candidata.identity));
            if (agora < turno.prazo) {
              aguardando.add(message.conversation);
              prazoMaisProximo = Math.min(prazoMaisProximo, turno.prazo);
              continue;
            }
            if (turno.entradas.length > 1) {
              // Uma exclusão ou retomada durante a montagem não pode unir dois atendimentos do mesmo telefone.
              apagada = await dependencies.apagada(instancia, message.number, message.timestamp, message.identity);
              pausada = await iaPausada(instancia, message.number, message.conversation, message.timestamp);
              if (!apagada && !pausada) {
                const partes = turno.entradas.slice(1);
                for (const parte of partes) await followups.observe(parte.evento, instancia);
                await reservarTurno(client, token, turno);
                for (const parte of partes) reunidas.add(parte.id);
                message = turno.mensagem;
                id = turno.ancora.id;
                store = messageStore(client, token, message);
              }
            }
          }
          if (deveAguardarResposta(config.data.agendaConsultas, message.timestamp)) {
            aguardando.add(message.conversation);
            prazoMaisProximo = Math.min(prazoMaisProximo, agora + 1000);
            continue;
          }
        }
        const mensagem = message;
        const atendimentoAtivo = async () => {
          const vigentes = await dependencies.settings();
          if (!agentePermiteDestinatario(vigentes, mensagem.number)) return false;
          const atual = configurarAgente(settingsDaInstancia(vigentes, instancia), await dependencies.chatbot(instancia));
          return atual.success && JSON.stringify(atual.data) === JSON.stringify(config.data)
            && !await dependencies.apagada(instancia, mensagem.number, mensagem.timestamp, mensagem.identity)
            && !await iaPausada(instancia, mensagem.number, mensagem.conversation, mensagem.timestamp) && await client.get(agentKeys.lock) === token;
        };
        result = apagada ? "conversa_apagada"
          : pausada && !(await store.read())?.confirmarEncaminhamento ? "pausa_manual" : await processMessage(mensagem, config.data, {
          ...store, generate: substituicoes.generate ?? geradorFarmacia(db(), instancia, mensagem), send: dependencies.send, transcribe: transcribeAudio,
          avisoForaDoHorario: dependencies.avisoForaDoHorario,
          receberMidia: () => responderComprovanteFarmacia(db(), instancia, mensagem),
          consultarEstoque: (termo, continuidade, termosAdicionais, detalhes) => dependencies.consultarEstoque(instancia, mensagem, termo, continuidade, termosAdicionais, detalhes),
          registrarParte: async (id, texto, encaminharEntrega) => {
            await followups.outgoing(instancia, id);
            await dependencies.registrarEnvio(instancia, id, texto ? { numero: mensagem.number, texto,
              origem: { identidade: mensagem.identity, instante: mensagem.timestamp }, ...(encaminharEntrega && { encaminharEntrega }) } : undefined);
            if(encaminharEntrega)await pausarTransferencia(client, token, mensagem.conversation, Date.now(), false);
          },
          transferir: async (destino, motivo) => {
            if (!agentePermiteDestinatario(await dependencies.settings(), mensagem.number)) return false;
            const origem = { identidade: mensagem.identity, instante: mensagem.timestamp };
            if (await dependencies.transferir(instancia, mensagem.number, destino, motivo, origem) === false) return false;
            // O encaminhamento mantém a pausa no PostgreSQL até a equipe devolver à IA.
            await pausarTransferencia(client, token, mensagem.conversation, Date.now(), false);
          },
          enabled: atendimentoAtivo,
        });
        if (result === "pausada" && await iaPausada(instancia, message.number, message.conversation, message.timestamp)) result = "pausa_manual";
        if (result === "pausada" && await dependencies.apagada(instancia, message.number, message.timestamp, message.identity)) result = "conversa_apagada";
        const state = await store.read();
        if (state?.status === "enviada" && state.providerId && !await dependencies.apagada(instancia, message.number, message.timestamp, message.identity)) {
          // Estados antigos não registravam cada parte antes da confirmação.
          if (!state.providerIds?.includes(state.providerId)) {
            await dependencies.registrarEnvio(config.data.EVOLUTION_INSTANCE_NAME, state.providerId);
            await followups.outgoing(config.data.EVOLUTION_INSTANCE_NAME, state.providerId);
          }
          if (permitido && !state.transferencia && !state.consulta && !state.encaminharEntrega && !state.foraDoHorario && !state.cotacao && state.configHash === digest(JSON.stringify(config.data))) {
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
        const archive = JSON.stringify({ event: evento?.event ?? "invalido", message });
        await finishEvent(client, token, id, archive, result);
      }
      report(result);
      return result !== "repetir" && result !== "pausada";
    }
    if (Number.isFinite(prazoMaisProximo)) return Math.max(100, prazoMaisProximo - dependencies.agoraFila());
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
      if (oferta && (dependencies.avisoForaDoHorario() || await iaPausada(instancia, job.number, job.conversation, origem.instante)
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
            && !await iaPausada(instancia, job.number, job.conversation, origem.instante)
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
    let espera = 5000;
    try { await executarAgendamentos(); }
    catch { console.error("Atende AI: falha ao processar agendamentos; confira banco e configuração."); }
    try { await executarCampanhas(); } catch { console.error("Atende AI: falha ao processar campanhas; confira a fila."); }
    try {
      const resultado = await runAgentTick();
      if (resultado === true) espera = 100;
      else if (typeof resultado === "number") espera = Math.min(espera, resultado);
    }
    catch { report("falha de configuração, Redis ou processamento; nova tentativa em 5 segundos"); }
    if (!processandoAviso) void avisarEquipe();
    const timer = setTimeout(() => void loop(), espera);
    timer.unref();
  };
  void loop();
}
