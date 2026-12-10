import { spawn } from "node:child_process";
import { ErroDeNegocio } from "../acao";

const formatos = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const limiteBytes = 5 * 1024 * 1024;
const limiteTexto = 16384;
let leiturasEmCurso = 0;

type ImagemParaLeitura = { bytes: Uint8Array; mime: string; revalidar: () => Promise<void> };

function reconhecerComTesseract(bytes: Uint8Array, sinal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const argumentos = ["stdin", "stdout", "-l", "por+eng", "--psm", "11"];
    const isolarMemoria = process.platform === "linux";
    const processo = spawn(isolarMemoria ? "prlimit" : "tesseract", isolarMemoria
      ? ["--as=536870912", "--", "tesseract", ...argumentos] : argumentos, {
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_ENV: process.env.NODE_ENV,
        TESSDATA_PREFIX: process.env.TESSDATA_PREFIX, OMP_THREAD_LIMIT: "1" },
      signal: sinal,
      killSignal: "SIGKILL",
    });
    let texto = "";
    let falhou = false;
    processo.stdout.setEncoding("utf8").on("data", (parte: string) => {
      texto += parte.slice(0, limiteTexto - texto.length);
    });
    processo.on("error", () => { falhou = true; });
    processo.stdin.on("error", () => { falhou = true; });
    processo.on("close", codigo => {
      if (falhou || codigo !== 0) reject(new Error("Falha ao reconhecer texto."));
      else resolve(texto);
    });
    processo.stdin.end(bytes);
  });
}

/** Reconhecimento local e sob demanda. O texto vive somente na resposta privada do atendente. */
export async function lerTextoDaImagem(
  imagem: ImagemParaLeitura,
  sinal: AbortSignal,
  reconhecer = reconhecerComTesseract,
) {
  if (!formatos.has(imagem.mime)) throw new ErroDeNegocio("Este formato não permite leitura de texto.");
  if (imagem.bytes.length > limiteBytes) throw new ErroDeNegocio("A imagem é grande demais para leitura de texto. O limite é 5 MB.");
  if (leiturasEmCurso >= 2) throw new ErroDeNegocio("A leitura de imagem está ocupada. Tente novamente em instantes.");
  leiturasEmCurso++;
  try {
    let texto: string;
    try {
      texto = await reconhecer(imagem.bytes, AbortSignal.any([sinal, AbortSignal.timeout(12000)]));
    } catch {
      throw new ErroDeNegocio("Não foi possível ler o texto desta imagem.");
    }
    await imagem.revalidar();
    return texto.replaceAll("\f", "\n").replaceAll("\u0000", "").trim().slice(0, limiteTexto);
  } finally {
    leiturasEmCurso--;
  }
}
