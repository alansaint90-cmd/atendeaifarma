import type Redis from "ioredis";
import { z } from "zod";
import type { EvolutionEvent } from "../evolution/schema";
import { streamKey } from "../evolution/queue";
import type { IncomingMessage } from "../agent/message";
import { digest } from "../agent/message";
import { agentKeys, owned, assertResult } from "../agent/redis";
import { aliasKey } from "../agent/pausa";
import type { FollowupConfig } from "./schema";
import type { FollowupJob } from "./processor";
import { nextDue } from "./schedule";
import { atrasoLembreteOfertaMs } from "../farmacia/lembrete-oferta";

export const followupQueue = "atendeia:{evolution}:followups";
const prefix = "atendeia:{evolution}:";
const ttl = 100 * 86400;
const telefoneWhatsApp = /^[1-9]\d{6,14}@s\.whatsapp\.net$/u;
const lidWhatsApp = /^\d{1,30}@lid$/u;
const activitySchema = z.object({ key: z.object({ id: z.string().min(1).max(200), fromMe: z.boolean(),
  remoteJid: z.string(), remoteJidAlt: z.string().optional() }), messageTimestamp: z.coerce.number().positive() });
function lerAtividade(event: EvolutionEvent, instance: string) {
  if (event.event !== "messages.upsert" || event.instance !== instance) return null;
  const parsed = activitySchema.safeParse(event.data);
  if (!parsed.success) return null;
  const { key, messageTimestamp } = parsed.data;
  if (messageTimestamp > Date.now() / 1000 + 60 || !(telefoneWhatsApp.test(key.remoteJid) || lidWhatsApp.test(key.remoteJid))) return null;
  const jid = [key.remoteJid, key.remoteJidAlt].find(value => value && telefoneWhatsApp.test(value));
  const dados = { identity: digest(`${instance}:${key.id}`), timestamp: messageTimestamp, fromMe: key.fromMe };
  return jid ? { ...dados, conversation: digest(`${instance}:${jid}`), lid: null }
    : { ...dados, conversation: null, lid: digest(`${instance}:${key.remoteJid}`) };
}
export function activity(event: EvolutionEvent, instance: string) {
  const atual = lerAtividade(event, instance);
  if (!atual?.conversation) return null;
  const { identity, conversation, timestamp, fromMe } = atual;
  return { identity, conversation, timestamp, fromMe };
}
export function followupStore(client: Redis, token: string) {
  async function guarded(script: string, keys: string[], args: (string | number)[]) {
    await assertResult(await client.eval(owned + script + "; return 1", keys.length + 1, agentKeys.lock, ...keys, token, ...args));
  }
  const jobKey = (conversation: string) => prefix + "followup:" + conversation;
  const atividadeKey = (conversation: string) => prefix + "followup-atividade:" + conversation;
  async function enfileirar(job: FollowupJob) {
    await guarded(`
      if redis.call('SET', KEYS[4], '1', 'EX', ARGV[4], 'NX') == false then return 1 end
      local anterior = redis.call('GET', KEYS[5])
      if anterior then
        local atividade = cjson.decode(anterior)
        if atividade.instante >= math.floor(tonumber(ARGV[7]) / 1000) and atividade.identidade ~= ARGV[6] then
          return 1
        end
      end
      local raw = redis.call('GET', KEYS[2])
      if raw then
        local atual = cjson.decode(raw)
        if atual.status == 'enviando' or (atual.started >= tonumber(ARGV[7]) and atual.identity ~= ARGV[6]) then return 1 end
      end
      redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[4])
      redis.call('ZADD', KEYS[3], ARGV[3], ARGV[5])`, [jobKey(job.conversation), followupQueue,
      prefix + "scheduled:" + job.identity, atividadeKey(job.conversation)],
    [JSON.stringify(job), job.due, ttl, job.conversation, job.identity, job.started]);
  }
  return {
    async observe(event: EvolutionEvent, instance: string) {
      if (event.event !== "messages.upsert" || event.instance !== instance) return;
      for (const data of Array.isArray(event.data) ? event.data : [event.data]) {
        const atual = lerAtividade({ ...event, data }, instance);
        if (!atual) continue;
        // Um LID sem alternativa só pode encerrar um follow-up a partir do vínculo explícito já recebido.
        const conversa = atual.conversation ?? await client.get(aliasKey(atual.lid));
        if (!conversa || !/^[a-f0-9]{64}$/.test(conversa)) continue;
        await guarded(`
          if redis.call('EXISTS', KEYS[4]) == 1 then return 1 end
          if redis.call('SET', KEYS[5], '1', 'EX', ARGV[4], 'NX') == false then return 1 end
          local anterior = redis.call('GET', KEYS[6])
          if not anterior or tonumber(ARGV[3]) >= cjson.decode(anterior).instante then
            redis.call('SET', KEYS[6], cjson.encode({instante=tonumber(ARGV[3]), identidade=ARGV[5]}), 'EX', ARGV[4])
          end
          local raw = redis.call('GET', KEYS[2])
          if raw then
            local job = cjson.decode(raw)
            if job.status ~= 'enviando' and job.identity ~= ARGV[5] and tonumber(ARGV[3]) >= math.floor(job.started / 1000) then
              redis.call('DEL', KEYS[2]); redis.call('ZREM', KEYS[3], ARGV[2])
            end
          end`, [jobKey(conversa), followupQueue, prefix + "outgoing:" + atual.identity,
          prefix + "activity:" + atual.identity, atividadeKey(conversa)],
        [conversa, atual.timestamp, ttl, atual.identity]);
      }
    },
    async outgoing(instance: string, id: string) {
      await guarded("redis.call('SET', KEYS[2], '1', 'EX', ARGV[2])", [prefix + "outgoing:" + digest(`${instance}:${id}`)], [ttl]);
    },
    async schedule(message: IncomingMessage, config: FollowupConfig) {
      if (!config.enabled || !config.revision) return;
      const index = config.steps.findIndex(step => step.enabled);
      if (index < 0) return;
      const now = Date.now();
      const job: FollowupJob = { instance: config.instance, conversation: message.conversation, identity: message.identity, number: message.number,
        started: message.timestamp * 1000, index, due: nextDue(config, now, index), revision: config.revision, status: "aguardando" };
      await enfileirar(job);
    },
    async scheduleOferta(message: IncomingMessage, instancia: string, revisaoAgente: string, ofertaConfirmadaEm: number) {
      const due = ofertaConfirmadaEm + atrasoLembreteOfertaMs;
      if (!Number.isSafeInteger(due) || ofertaConfirmadaEm <= 0 || !revisaoAgente) return;
      await enfileirar({ tipo: "oferta_estoque", instance: instancia, conversation: message.conversation,
        identity: message.identity, number: message.number, started: message.timestamp * 1000, index: 0, due,
        revision: revisaoAgente, status: "aguardando" });
    },
    async due(agora = Date.now()): Promise<FollowupJob | null> {
      const [conversation] = await client.zrangebyscore(followupQueue, "-inf", agora, "LIMIT", 0, 1);
      if (!conversation) return null;
      const raw = await client.get(jobKey(conversation));
      if (!raw) { await guarded("redis.call('ZREM', KEYS[2], ARGV[2])", [followupQueue], [conversation]); return null; }
      return JSON.parse(raw) as FollowupJob;
    },
    async save(job: FollowupJob) {
      if (job.tipo === "oferta_estoque" && job.status === "enviando") {
        const resultado = await client.eval(owned + `
          if redis.call('XLEN', KEYS[4]) > 0 then return 2 end
          local raw = redis.call('GET', KEYS[2])
          if not raw then return 2 end
          local atual = cjson.decode(raw)
          local proximo = cjson.decode(ARGV[2])
          if atual.tipo ~= 'oferta_estoque' or atual.status ~= 'aguardando' or atual.identity ~= proximo.identity
            or atual.revision ~= proximo.revision or atual.due ~= proximo.due then return 2 end
          redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3])
          redis.call('ZADD', KEYS[3], ARGV[4], ARGV[5])
          return 1`, 4, agentKeys.lock, jobKey(job.conversation), followupQueue, streamKey,
        token, JSON.stringify(job), ttl, job.due, job.conversation);
        if (resultado === 2) return false;
        await assertResult(resultado);
        return true;
      }
      await guarded("redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3]); redis.call('ZADD', KEYS[3], ARGV[4], ARGV[5])",
        [jobKey(job.conversation), followupQueue], [JSON.stringify(job), ttl, job.due, job.conversation]);
    },
    async finish(job: FollowupJob, result: string) {
      await guarded(`redis.call('DEL', KEYS[2]); redis.call('ZREM', KEYS[3], ARGV[2])
        redis.call('XADD', KEYS[4], 'MAXLEN', '=', 10000, '*', 'status', ARGV[3], 'conversation', ARGV[2])`,
      [jobKey(job.conversation), followupQueue, prefix + "followup-results"], [job.conversation, result]);
    },
    async history(job: FollowupJob, text: string, revisao?: string) {
      await guarded("redis.call('RPUSH', KEYS[2], ARGV[2]); redis.call('LTRIM', KEYS[2], -12, -1); redis.call('EXPIRE', KEYS[2], 86400)",
        [prefix + "history:" + job.conversation], [JSON.stringify({ role: "assistant", content: text, revisao })]);
    },
  };
}
