import { createHash } from "node:crypto";
import { z } from "zod";
import type { EvolutionEvent } from "../evolution/schema";

const midiaComLegenda = z.object({ caption: z.string().max(12000).optional() });
const mensagemSchema = z.object({
  key: z.object({ id: z.string().min(1).max(200), fromMe: z.boolean(),
    remoteJid: z.string().max(100), remoteJidAlt: z.string().max(100).optional() }),
  pushName: z.string().max(200).optional(),
  messageTimestamp: z.coerce.number().int().positive().max(253402300799),
  message: z.object({ conversation: z.string().max(12000).optional(),
    extendedTextMessage: z.object({ text: z.string().max(12000) }).optional(),
    imageMessage: midiaComLegenda.optional(), videoMessage: midiaComLegenda.optional(), ptvMessage: midiaComLegenda.optional(),
    audioMessage: z.object({}).optional(), documentMessage: midiaComLegenda.optional(),
    documentWithCaptionMessage: z.object({ message: z.object({ documentMessage: midiaComLegenda }) }).optional(),
    stickerMessage: z.object({}).optional() }),
});

export function mensagensOperacionais(evento: EvolutionEvent, agora = Date.now()) {
  if (evento.event !== "messages.upsert") return [];
  return (Array.isArray(evento.data) ? evento.data : [evento.data]).flatMap(item => {
    const resultado = mensagemSchema.safeParse(item);
    if (!resultado.success) return [];
    const dado = resultado.data;
    if (!/@(s\.whatsapp\.net|lid)$/.test(dado.key.remoteJid) || dado.messageTimestamp * 1000 > agora + 60000) return [];
    const jid = [dado.key.remoteJid, dado.key.remoteJidAlt].find(valor => valor && /^[1-9]\d{6,14}@s\.whatsapp\.net$/.test(valor));
    if (!jid) return [];
    const mensagem = dado.message;
    const texto = mensagem.conversation ?? mensagem.extendedTextMessage?.text;
    const video = mensagem.videoMessage ?? mensagem.ptvMessage;
    const documento = mensagem.documentMessage ?? mensagem.documentWithCaptionMessage?.message.documentMessage;
    const tipo = texto !== undefined ? "text" : mensagem.imageMessage ? "image" : video ? "video"
      : mensagem.audioMessage ? "audio" : documento ? "document" : mensagem.stickerMessage ? "sticker" : null;
    if (!tipo) return [];
    const conteudo = texto ?? mensagem.imageMessage?.caption ?? video?.caption ?? documento?.caption ?? `[${tipo}]`;
    return [{ identidade: createHash("sha256").update(JSON.stringify([evento.instance, dado.key.id])).digest("hex"),
      instancia: evento.instance, provedorId: dado.key.id, jid, telefone: `+${jid.split("@")[0]}`,
      nome: dado.key.fromMe ? undefined : dado.pushName?.trim(), saida: dado.key.fromMe,
      conteudo, tipo, instante: new Date(dado.messageTimestamp * 1000).toISOString() }];
  });
}
