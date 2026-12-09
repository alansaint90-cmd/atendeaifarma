import type { FollowupConfig } from "./schema";
import { inWindow, nextDue } from "./schedule";
import { mensagemLembreteOferta } from "../farmacia/lembrete-oferta";

export interface FollowupJob {
  tipo?: "oferta_estoque";
  instance?: string; // Ausente apenas nos ciclos anteriores ao suporte a dois números.
  conversation: string; identity: string; number: string; started: number;
  index: number; due: number; revision: string; status: "aguardando" | "enviando";
}
export interface FollowupPort {
  save(job: FollowupJob): Promise<void | boolean>;
  finish(result: string): Promise<void>;
  enabled(): Promise<boolean>;
  confirmarSilencio?(): Promise<boolean>;
  send(number: string, text: string): Promise<string>;
  delivered(id: string, text: string): Promise<void>;
}
export function configuracaoPermiteFollowup(job: FollowupJob, config: FollowupConfig, revisaoAgente?: string) {
  if (job.tipo === "oferta_estoque") return Boolean(revisaoAgente) && job.revision === revisaoAgente;
  return config.enabled && job.revision === config.revision && (!job.instance || job.instance === config.instance);
}
export async function processFollowup(job: FollowupJob, config: FollowupConfig, port: FollowupPort,
  now = Date.now(), revisaoAgente?: string) {
  if (job.status === "enviando") { await port.finish("incerto"); return; }
  if (!configuracaoPermiteFollowup(job, config, revisaoAgente)) { await port.finish("cancelado"); return; }
  if (job.due > now) return;
  if (job.tipo !== "oferta_estoque" && !inWindow(config, now)) {
    // Reaplicar somente a janela, sem somar novamente o intervalo da mensagem.
    let due = now;
    while (!inWindow(config, due)) due += 60000;
    await port.save({ ...job, due }); return;
  }
  if (!await port.enabled()) return;
  if (await port.save({ ...job, status: "enviando" }) === false) return;
  if (job.tipo === "oferta_estoque" && port.confirmarSilencio && !await port.confirmarSilencio()) {
    await port.finish("cancelado"); return;
  }
  const text = job.tipo === "oferta_estoque" ? mensagemLembreteOferta : config.steps[job.index].text;
  try {
    const id = await port.send(job.number, text);
    await port.delivered(id, text);
  } catch { await port.finish("incerto"); return; }
  if (job.tipo === "oferta_estoque") { await port.finish("concluido"); return; }
  const index = config.steps.findIndex((step, i) => i > job.index && step.enabled);
  if (index < 0) await port.finish("concluido");
  else await port.save({ ...job, index, due: nextDue(config, Date.now(), index), status: "aguardando" });
}
