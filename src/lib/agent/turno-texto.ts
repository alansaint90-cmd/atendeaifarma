import type Redis from "ioredis";
import { evolutionEventSchema, type EvolutionEvent } from "../evolution/schema";
import { streamKey } from "../evolution/queue";
import { incomingMessage, type IncomingMessage } from "./message";
import { agentKeys, assertResult, owned } from "./redis";
import { chaveEntrega } from "./store";

const intervaloEntreMensagensMs = 8000;
const limiteTexto = 12000;
const retencaoTurno = 30 * 86400;
const chaveTurno = (identidade: string) => `atendeia:{evolution}:text-turn:${identidade}`;

type EntradaFila = { id: string; recebidaEm: number; evento: EvolutionEvent | null; mensagem: IncomingMessage | null; proxima?: EntradaFila };
type EntradaTexto = EntradaFila & { evento: EvolutionEvent; mensagem: IncomingMessage };

export function lerEntradasFila(entradas: [string, string[]][], agora: number) {
  const recentes = new Map<string, EntradaFila>();
  const ordenadas: EntradaFila[] = [];
  const ids = new Set<string>();
  for (const [id, campos] of entradas) {
    if (ids.has(id)) continue;
    ids.add(id);
    let bruto: unknown;
    try { bruto = JSON.parse(campos[campos.indexOf("payload") + 1] ?? "{}"); } catch { bruto = null; }
    const parsed = evolutionEventSchema.safeParse(bruto);
    const evento = parsed.success ? parsed.data : null;
    const mensagem = evento && incomingMessage(evento, evento.instance, agora, true);
    const entrada = { id, recebidaEm: Number(id.split("-", 1)[0]), evento, mensagem };
    if (mensagem) {
      const anterior = recentes.get(mensagem.conversation);
      if (anterior) anterior.proxima = entrada;
      recentes.set(mensagem.conversation, entrada);
    }
    ordenadas.push(entrada);
  }
  return ordenadas;
}

export function entradaDeTexto(entrada: EntradaFila): entrada is EntradaTexto {
  return Boolean(entrada.evento && entrada.mensagem?.text && !entrada.mensagem.audio && !entrada.mensagem.midia);
}

export async function lerTurnoReservado(client: Redis, identidade: string): Promise<IncomingMessage | null> {
  const registrado = await client.get(chaveTurno(identidade));
  return registrado ? JSON.parse(registrado) as IncomingMessage : null;
}

export async function prepararTurno(primeira: EntradaTexto, podeJuntar: (entrada: EntradaTexto) => Promise<boolean>) {
  const entradas = [primeira];
  const identidades = new Set([primeira.mensagem.identity]);
  let ancora = primeira;
  let ultima = primeira;
  let comprimento = primeira.mensagem.text.length;
  for (let atual = primeira.proxima; atual; atual = atual.proxima) {
    if (!entradaDeTexto(atual) || atual.recebidaEm >= ultima.recebidaEm + intervaloEntreMensagensMs) break;
    if (identidades.has(atual.mensagem.identity)) continue;
    comprimento += atual.mensagem.text.length + 1;
    if (comprimento > limiteTexto || !await podeJuntar(atual)) break;
    entradas.push(atual);
    identidades.add(atual.mensagem.identity);
    ultima = atual;
    if (atual.mensagem.timestamp >= ancora.mensagem.timestamp) ancora = atual;
  }
  const fragmentos = entradas.map(item => item.mensagem.text);
  const mensagem = entradas.length === 1 ? ancora.mensagem : { ...ancora.mensagem, text: fragmentos.join("\n"), fragmentos };
  return { mensagem, entradas, ancora, prazo: ultima.recebidaEm + intervaloEntreMensagensMs };
}

export async function reservarTurno(client: Redis, token: string, turno: Awaited<ReturnType<typeof prepararTurno>>) {
  const agrupadas = turno.entradas.filter(entrada => entrada !== turno.ancora);
  if (!agrupadas.length) return;
  // Grava o texto reunido e encerra os eventos secundários antes de iniciar efeitos comerciais.
  await assertResult(await client.eval(owned + `
    if redis.call('EXISTS', KEYS[4], KEYS[5]) ~= 0 then return 0 end
    for i=6,#KEYS do
      if redis.call('EXISTS', KEYS[i]) ~= 0 then return 0 end
    end
    redis.call('SET', KEYS[4], ARGV[2], 'EX', ARGV[3])
    for i=6,#KEYS do
      local indice = 5 + 2 * (i - 6)
      redis.call('SET', KEYS[i], '{"status":"agrupada","attempts":0}', 'EX', ARGV[3])
      redis.call('XADD', KEYS[3], 'MAXLEN', '=', 10000, '*', 'eventId', ARGV[indice], 'status', 'agrupada', 'payload', ARGV[indice + 1])
      redis.call('XACK', KEYS[2], ARGV[4], ARGV[indice])
      redis.call('XDEL', KEYS[2], ARGV[indice])
    end
    return 1`, 5 + agrupadas.length, agentKeys.lock, streamKey, agentKeys.archive, chaveTurno(turno.mensagem.identity),
  chaveEntrega(turno.mensagem.identity), ...agrupadas.map(item => chaveEntrega(item.mensagem.identity)),
  token, JSON.stringify(turno.mensagem), retencaoTurno, agentKeys.group,
  ...agrupadas.flatMap(item => [item.id, JSON.stringify({ event: item.evento.event, message: item.mensagem })])));
}
