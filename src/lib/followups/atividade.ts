import { z } from "zod";
import { digest } from "../agent/message";
import type { EvolutionEvent } from "../evolution/schema";

const telefoneWhatsApp = /^[1-9]\d{6,14}@s\.whatsapp\.net$/u;
const lidWhatsApp = /^\d{1,30}@lid$/u;
const activitySchema = z.object({ key: z.object({ id: z.string().min(1).max(200), fromMe: z.boolean(),
  remoteJid: z.string(), remoteJidAlt: z.string().optional() }), messageTimestamp: z.coerce.number().positive() });

export function lerAtividade(event: EvolutionEvent, instance: string) {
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
