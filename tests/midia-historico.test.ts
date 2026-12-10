import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { systemUserId } from "../src/lib/db/bootstrap";
import { applyMigrations } from "../src/lib/db/migrate";
import { decodificarMidiaHistorica, LIMITE_MIDIA_HISTORICA, recuperarMidiaHistorica } from "../src/lib/farmacia/midia-historico";
import { mensagensOperacionais } from "../src/lib/operacao/evento";
import { receberOperacao } from "../src/lib/operacao/receber";

const png = Buffer.from("89504e470d0a1a0a", "hex");
const webp = Buffer.from("RIFF\x04\0\0\0WEBP");
const gif = Buffer.from("GIF89a");
const mp4 = Buffer.from("\0\0\0\x14ftypisom");
const pdf = Buffer.from("%PDF-1.7");
const settings = {
  EVOLUTION_API_URL: "https://evolution.example.invalid", EVOLUTION_API_KEY: "chave-ficticia", EVOLUTION_INSTANCE_NAME: "chip-teste",
};

function dadosMidia(bytes: Buffer, mimetype?: string, mediaType?: string) {
  return { base64: bytes.toString("base64"), mimetype, mediaType };
}

test("mídias históricas respeitam tipo persistido, MIME, assinatura, tamanho e base64 canônico", () => {
  assert.equal(decodificarMidiaHistorica(dadosMidia(png, "IMAGE/PNG"), "image").mime, "image/png");
  assert.equal(decodificarMidiaHistorica(dadosMidia(webp, undefined, "stickerMessage"), "sticker").mime, "image/webp");
  assert.equal(decodificarMidiaHistorica(dadosMidia(gif, "image/gif"), "image").extensao, "gif");
  assert.equal(decodificarMidiaHistorica(dadosMidia(mp4, "video/mp4; codecs=avc1", "ptvMessage"), "video").extensao, "mp4");
  assert.equal(decodificarMidiaHistorica(dadosMidia(pdf, "application/pdf"), "document").extensao, "pdf");
  assert.equal(decodificarMidiaHistorica(dadosMidia(png, "image/png", "documentMessage"), "document").tipo, "document");

  const grande = Buffer.alloc(LIMITE_MIDIA_HISTORICA + 1);
  png.copy(grande);
  for (const entrada of [
    dadosMidia(png, "image/png", "stickerMessage"), dadosMidia(webp, "image/png"), dadosMidia(png, "image/svg+xml"),
    dadosMidia(png, "text/html"), dadosMidia(grande, "image/png"), { mimetype: "image/png", base64: `${png.toString("base64")}\n` },
    { mimetype: "image/png", url: "https://example.invalid/foto" },
  ]) assert.throws(() => decodificarMidiaHistorica(entrada, "image"), /Mídia indisponível/);
  assert.throws(() => decodificarMidiaHistorica(dadosMidia(gif, "image/gif"), "sticker"), /Mídia indisponível/);
});

function evento(id: string, message: Record<string, unknown>, fromMe = false) {
  return { event: "messages.upsert" as const, instance: settings.EVOLUTION_INSTANCE_NAME, data: {
    key: { id, fromMe, remoteJid: "5511999990101@s.whatsapp.net" }, messageTimestamp: Math.floor(Date.now() / 1000), message,
  } };
}

test("reconhece figurinha, vídeo circular e documento com legenda sem capturar URLs ou anexos citados", () => {
  const [sticker] = mensagensOperacionais(evento("figurinha", { stickerMessage: { url: "URL privada", mediaKey: "chave privada" } }));
  assert.equal(sticker.tipo, "sticker");
  assert.equal(sticker.conteudo, "[sticker]");
  assert.doesNotMatch(JSON.stringify(sticker), /privada/);
  assert.equal(mensagensOperacionais(evento("video", { ptvMessage: {} }))[0].tipo, "video");
  const [documento] = mensagensOperacionais(evento("documento", { documentWithCaptionMessage: { message: { documentMessage: { caption: "PDF de teste" } } } }));
  assert.equal(documento.tipo, "document");
  assert.equal(documento.conteudo, "PDF de teste");
  const [citacao] = mensagensOperacionais(evento("citação", { extendedTextMessage: { text: "Recebi", contextInfo: { quotedMessage: { stickerMessage: {} } } } }));
  assert.equal(citacao.tipo, "text");
});

test("recupera mídias da entrada e da saída pelo chip e bloqueia versão alterada ou operador revogado", async () => {
  const cliente = new PGlite();
  const banco = drizzle(cliente);
  const ator = { userId: randomUUID(), papel: "operador" as const };
  try {
    await applyMigrations(banco);
    await cliente.query("INSERT INTO atendeia_users(id,name,role,enabled,modified_by) VALUES ($1,'Operadora de teste','operador',true,$2)", [ator.userId, systemUserId]);
    await receberOperacao(banco, evento("foto-recebida", { imageMessage: { caption: "Legível", url: "https://example.invalid/privada" } }));
    await receberOperacao(banco, evento("figurinha-enviada", { stickerMessage: {} }, true));

    const { rows } = await cliente.query<{ id: string; provedor: string; media_url: string | null }>(`SELECT id,provider_message_id provedor,media_url
      FROM atendeia_messages WHERE is_deleted=false ORDER BY provider_message_id`);
    assert.equal(rows.length, 2);
    assert.ok(rows.every(mensagem => mensagem.media_url === null));
    const [sticker, foto] = rows;
    let chamadas = 0;
    const request: typeof fetch = async (url, init) => {
      chamadas++;
      assert.equal(String(url), `${settings.EVOLUTION_API_URL}/chat/getBase64FromMediaMessage/${settings.EVOLUTION_INSTANCE_NAME}`);
      assert.equal(init?.redirect, "error");
      assert.equal(init?.cache, "no-store");
      const envio = chamadas === 1;
      assert.deepEqual(JSON.parse(String(init?.body)), {
        message: { key: { id: envio ? sticker.provedor : foto.provedor, fromMe: envio } }, convertToMp4: false,
      });
      return Response.json(envio ? dadosMidia(webp, "image/webp", "stickerMessage") : dadosMidia(png, "image/png", "imageMessage"));
    };
    const opcoes = { settings: async () => settings, request };
    await assert.rejects(recuperarMidiaHistorica(banco, ator, sticker.id, { ...opcoes, tiposPermitidos: ["image"] }), /Mídia indisponível/);
    assert.equal(chamadas, 0);
    assert.equal((await recuperarMidiaHistorica(banco, ator, sticker.id, opcoes)).tipo, "sticker");
    const recuperada = await recuperarMidiaHistorica(banco, ator, foto.id, opcoes);
    assert.deepEqual(recuperada.bytes, new Uint8Array(png));
    assert.equal(chamadas, 2);
    await cliente.query("UPDATE atendeia_users SET enabled=false,version=version+1,updated_at=now() WHERE id=$1 AND is_deleted=false", [ator.userId]);
    await assert.rejects(recuperada.revalidar(), /Sem permissão/);
    await assert.rejects(recuperarMidiaHistorica(banco, ator, foto.id, opcoes), /Sem permissão/);
    assert.equal(chamadas, 2);

    await cliente.query("UPDATE atendeia_users SET enabled=true,version=version+1,updated_at=now() WHERE id=$1 AND is_deleted=false", [ator.userId]);
    await assert.rejects(recuperarMidiaHistorica(banco, ator, foto.id, { ...opcoes, request: async () => {
      await cliente.query("UPDATE atendeia_messages SET version=version+1,updated_at=now() WHERE id=$1 AND is_deleted=false", [foto.id]);
      return Response.json(dadosMidia(png, "image/png"));
    } }), /Mídia indisponível/);

    await cliente.query("UPDATE atendeia_conversations SET is_deleted=true,deleted_at=now(),version=version+1,updated_at=now() WHERE is_deleted=false");
    await assert.rejects(recuperarMidiaHistorica(banco, ator, foto.id, opcoes), /Mídia indisponível/);
    assert.equal(chamadas, 2);
  } finally { await cliente.close(); }
});
