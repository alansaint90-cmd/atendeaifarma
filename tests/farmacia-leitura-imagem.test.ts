import assert from "node:assert/strict";
import { test } from "node:test";
import { lerTextoDaImagem } from "../src/lib/farmacia/leitura-imagem";

const sinal = () => new AbortController().signal;

test("lê o texto no painel, valida o vínculo depois do OCR e devolve só a transcrição", async () => {
  const bytes = Uint8Array.of(1, 2, 3);
  const etapas: string[] = [];
  const texto = await lerTextoDaImagem({ bytes, mime: "image/png", revalidar: async () => { etapas.push("vínculo"); } },
    sinal(), async imagem => {
      assert.equal(imagem, bytes);
      etapas.push("OCR");
      return "  Farmácia WE\nPedido 123\f";
    });
  assert.deepEqual(etapas, ["OCR", "vínculo"]);
  assert.equal(texto, "Farmácia WE\nPedido 123");
});

test("não interpreta PDF, não processa imagens acima do limite e omite texto se o vínculo for revogado", async () => {
  const base = { bytes: Uint8Array.of(1), mime: "image/webp", revalidar: async () => {} };
  const naoExecutar = async () => { assert.fail("OCR não deveria ser executado"); };
  await assert.rejects(lerTextoDaImagem({ ...base, mime: "application/pdf" }, sinal(), naoExecutar), /formato/);
  await assert.rejects(lerTextoDaImagem({ ...base, bytes: new Uint8Array(5 * 1024 * 1024 + 1) }, sinal(), naoExecutar), /5 MB/);
  await assert.rejects(lerTextoDaImagem({ ...base, revalidar: async () => { throw new Error("vínculo revogado"); } },
    sinal(), async () => "conteúdo privado"), /vínculo revogado/);
});

test("limita leituras simultâneas e libera a vaga quando há falha ou cancelamento", async () => {
  const imagem = { bytes: Uint8Array.of(1), mime: "image/jpeg", revalidar: async () => {} };
  const trava = Promise.withResolvers<string>();
  const primeiro = lerTextoDaImagem(imagem, sinal(), () => trava.promise);
  const segundo = lerTextoDaImagem(imagem, sinal(), () => trava.promise);
  await assert.rejects(lerTextoDaImagem(imagem, sinal(), async () => "excedente"), /ocupada/);
  trava.resolve("");
  assert.deepEqual(await Promise.all([primeiro, segundo]), ["", ""]);

  const controle = new AbortController();
  const ler = lerTextoDaImagem(imagem, controle.signal, async (_, combinado) => {
    await new Promise((_, rejeitar) => combinado.addEventListener("abort", () => rejeitar(new Error("dados internos")), { once: true }));
    return "";
  });
  controle.abort();
  await assert.rejects(ler, /Não foi possível ler o texto/);
  assert.equal(await lerTextoDaImagem(imagem, sinal(), async () => "ok"), "ok");
});
