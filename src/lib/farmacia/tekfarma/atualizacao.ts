import { agentRedis } from "../../agent/redis";
import { db } from "../../db/client";
import { effectiveSettings } from "../../settings/repository";
import type { atualizarCopiaTekFarma } from "./painel";

const chaveDaJanela = "atendeia:{tekfarma}:atualizacao-automatica";
const intervaloAtualizacao = 30 * 60_000;
const intervaloVerificacao = 60_000;

interface RedisDaAtualizacao {
  connect(): Promise<void>;
  set(chave: string, valor: string, unidade: "PX", validade: number, condicao: "NX"): Promise<"OK" | null>;
  disconnect(): void;
}

type ResultadoAtualizacao = Awaited<ReturnType<typeof atualizarCopiaTekFarma>>;

interface DependenciasAtualizacao {
  configuracoes: () => Promise<{ REDIS_URL?: string }>;
  criarRedis: (url: string) => RedisDaAtualizacao;
  atualizar: () => Promise<ResultadoAtualizacao>;
}

export async function executarAtualizacaoTekFarma({
  configuracoes = effectiveSettings,
  criarRedis = agentRedis,
  atualizar = async () => {
    const { atualizarCopiaTekFarma } = await import("./painel");
    return atualizarCopiaTekFarma(db(), { sistema: true });
  },
}: Partial<DependenciasAtualizacao> = {}): Promise<ResultadoAtualizacao | undefined> {
  const { REDIS_URL } = await configuracoes();
  if (!REDIS_URL) return;

  const redis = criarRedis(REDIS_URL);
  let reservada: boolean;
  try {
    await redis.connect();
    // A janela cobre a tentativa inteira, inclusive indisponibilidade do Firebird ou reinício do processo.
    reservada = await redis.set(chaveDaJanela, "reservada", "PX", intervaloAtualizacao, "NX") === "OK";
  } finally {
    redis.disconnect();
  }
  if (reservada) return atualizar();
}

let iniciada = false;

export function iniciarAtualizacaoTekFarma(): void {
  if (iniciada) return;
  iniciada = true;

  let registrouFalha = false;
  async function verificar(): Promise<void> {
    try {
      const resultado = await executarAtualizacaoTekFarma();
      if (resultado === "falha_gravacao" || resultado === "incompleta") {
        console.error("Atende AI: a atualização automática do TekFarma não publicou uma nova cópia.");
      }
      registrouFalha = false;
    } catch {
      if (!registrouFalha) console.error("Atende AI: falha inesperada na atualização automática da cópia do TekFarma.");
      registrouFalha = true;
    }
    const timer = setTimeout(() => void verificar(), intervaloVerificacao);
    timer.unref();
  }

  void verificar();
}
