import { sql } from "drizzle-orm";
import { z } from "zod";
import { ErroDeNegocio } from "../acao";
import { jsonLimitado } from "../agent/audio";
import type { SessaoAtiva } from "../auth/permissoes";
import { linhas, type BancoSql } from "../db/porta";
import { effectiveSettings } from "../settings/repository";
import { configurarCanalManual } from "./canal-manual";
import { autorizar } from "./comum";

export const LIMITE_MIDIA_HISTORICA = 10 * 1024 * 1024;
export type TipoMidiaHistorica = "image" | "sticker" | "video" | "document";
const limiteBase64 = Math.ceil(LIMITE_MIDIA_HISTORICA / 3) * 4;
const respostaProvedor = z.object({
  base64: z.string().min(4).max(limiteBase64),
  mimetype: z.string().max(100).optional(),
  mediaType: z.string().max(60).optional(),
});
const tiposProvedor: Record<TipoMidiaHistorica, readonly string[]> = {
  image: ["image", "imageMessage"],
  sticker: ["sticker", "stickerMessage"],
  video: ["video", "videoMessage", "ptvMessage"],
  document: ["document", "documentMessage", "documentWithCaptionMessage"],
};

const formato = {
  "image/jpeg": { extensao: "jpg", assinatura: (b: Buffer) => prefixo(b, "ffd8ff") },
  "image/png": { extensao: "png", assinatura: (b: Buffer) => prefixo(b, "89504e470d0a1a0a") },
  "image/webp": { extensao: "webp", assinatura: (b: Buffer) => b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP" },
  "image/gif": { extensao: "gif", assinatura: (b: Buffer) => ["GIF87a", "GIF89a"].includes(b.toString("latin1", 0, 6)) },
  "video/mp4": { extensao: "mp4", assinatura: (b: Buffer) => b.length >= 12 && b.toString("latin1", 4, 8) === "ftyp" },
  "video/webm": { extensao: "webm", assinatura: (b: Buffer) => prefixo(b, "1a45dfa3") },
  "application/pdf": { extensao: "pdf", assinatura: (b: Buffer) => prefixo(b, "255044462d") },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { extensao: "docx", assinatura: (b: Buffer) => prefixo(b, "504b0304") },
};
type MimeHistorico = keyof typeof formato;
const formatosImagem = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
const formatosPorTipo: Record<TipoMidiaHistorica, readonly MimeHistorico[]> = {
  image: formatosImagem,
  sticker: ["image/webp"],
  video: ["video/mp4", "video/webm"],
  document: ["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ...formatosImagem],
};

function prefixo(bytes: Buffer, hex: string) {
  return bytes.subarray(0, hex.length / 2).toString("hex") === hex;
}

function indisponivel() {
  return new ErroDeNegocio("Mídia indisponível. O arquivo pode ter expirado no WhatsApp.");
}

export function decodificarMidiaHistorica(entrada: unknown, tipo: TipoMidiaHistorica) {
  const resposta = respostaProvedor.safeParse(entrada);
  if (!resposta.success) throw indisponivel();
  const { base64, mediaType, mimetype } = resposta.data;
  if (mediaType && !tiposProvedor[tipo].includes(mediaType)) throw indisponivel();
  const mimeDeclarado = mimetype?.split(";")[0].trim().toLowerCase();
  const mime = tipo === "sticker" && !mimeDeclarado ? "image/webp" : mimeDeclarado;
  const permitido = formatosPorTipo[tipo].find(candidato => candidato === mime);
  if (!permitido) throw indisponivel();
  const bytes = Buffer.from(base64, "base64");
  const { extensao, assinatura } = formato[permitido];
  if (!bytes.length || bytes.length > LIMITE_MIDIA_HISTORICA || bytes.toString("base64") !== base64 || !assinatura(bytes)) throw indisponivel();
  return { bytes: new Uint8Array(bytes), mime: permitido, extensao, tipo };
}

interface OrigemMidia {
  conversa: string;
  instancia: string;
  numero: string | null;
  provedor: string;
  direcao: "inbound" | "outbound";
  tipo: TipoMidiaHistorica;
  versao: number;
}

type OpcoesRecuperacao = {
  settings?: typeof effectiveSettings;
  request?: typeof fetch;
  tiposPermitidos?: readonly TipoMidiaHistorica[];
};

/** A identidade da mídia vem da linha viva da conversa, e nunca de uma URL ou rótulo do navegador. */
export async function recuperarMidiaHistorica(banco: BancoSql, ator: SessaoAtiva, entrada: unknown, opcoes: OpcoesRecuperacao = {}) {
  const id = z.uuid().parse(entrada);
  const consultar = () => banco.transaction(async tx => {
    await autorizar(tx, ator, "operador");
    return linhas<OrigemMidia>(await tx.execute(sql`
      SELECT c.id conversa,ch.instance_name instancia,p.phone numero,m.provider_message_id provedor,
        m.direction direcao,m.message_type tipo,m.version versao
      FROM atendeia_messages m JOIN atendeia_conversations c ON c.id=m.conversation_id
      JOIN atendeia_channels ch ON ch.id=c.channel_id JOIN atendeia_contacts p ON p.id=c.contact_id
      WHERE m.id=${id} AND m.message_type IN ('image','sticker','video','document')
        AND m.provider_message_id IS NOT NULL AND ch.provider='evolution' AND ch.instance_name IS NOT NULL
        AND m.is_deleted=false AND c.is_deleted=false AND ch.is_deleted=false AND p.is_deleted=false`))[0];
  });
  const mensagem = await consultar();
  if (!mensagem || (opcoes.tiposPermitidos && !opcoes.tiposPermitidos.includes(mensagem.tipo))) throw indisponivel();
  const { config } = configurarCanalManual(await (opcoes.settings ?? effectiveSettings)(), mensagem.instancia, mensagem.numero);
  let midia: ReturnType<typeof decodificarMidiaHistorica>;
  try {
    const url = `${config.EVOLUTION_API_URL.replace(/\/$/, "")}/chat/getBase64FromMediaMessage/${encodeURIComponent(config.EVOLUTION_INSTANCE_NAME)}`;
    const resposta = await (opcoes.request ?? fetch)(url, {
      method: "POST", headers: { apikey: config.EVOLUTION_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ message: { key: { id: mensagem.provedor, fromMe: mensagem.direcao === "outbound" } }, convertToMp4: false }),
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15000),
    });
    if (!resposta.ok) throw indisponivel();
    midia = decodificarMidiaHistorica(await jsonLimitado(resposta, limiteBase64 + 8192), mensagem.tipo);
  } catch { throw indisponivel(); }

  async function revalidar() {
    const atual = await consultar();
    if (!atual || atual.versao !== mensagem.versao || atual.conversa !== mensagem.conversa
      || atual.instancia !== mensagem.instancia || atual.numero !== mensagem.numero
      || atual.provedor !== mensagem.provedor || atual.direcao !== mensagem.direcao || atual.tipo !== mensagem.tipo) throw indisponivel();
  }
  await revalidar();
  return { ...midia, revalidar };
}
