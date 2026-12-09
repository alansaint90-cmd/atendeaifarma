import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AvisosSonoros } from "@/components/notificacoes/avisos-sonoros";
import type { AvisoSonoro } from "@/lib/farmacia/avisos-sonoros";

const som = vi.hoisted(() => ({ ativar: vi.fn(), tocar: vi.fn(), liberar: vi.fn() }));
vi.mock("@/components/notificacoes/som-do-painel", () => ({ criarSomDoPainel: () => som }));

const pedidoAnterior: AvisoSonoro = { id: "pedido:anterior", tipo: "pedido" };
const pedidoNovo: AvisoSonoro = { id: "pedido:novo", tipo: "pedido" };
const atendimentoNovo: AvisoSonoro = { id: "atendimento:novo", tipo: "atendimento" };
const responder = (...dados: AvisoSonoro[]) => Response.json({ ok: true, dados });
const botao = () => screen.getByRole("button", { name: "Notificações sonoras" });
const clicar = () => act(async () => { fireEvent.click(botao()); });
const proximaConsulta = () => act(async () => { await vi.advanceTimersByTimeAsync(5_000); });

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  som.ativar.mockResolvedValue(true);
  som.tocar.mockReturnValue(true);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("ativa por clique, ignora o histórico e toca somente para novos pedidos e encaminhamentos", async () => {
  const buscar = vi.fn()
    .mockResolvedValueOnce(responder(pedidoAnterior))
    .mockResolvedValueOnce(responder(pedidoAnterior, pedidoNovo, atendimentoNovo))
    .mockResolvedValueOnce(responder())
    .mockResolvedValueOnce(responder(pedidoNovo, atendimentoNovo));
  vi.stubGlobal("fetch", buscar);
  render(<AvisosSonoros />);

  expect(botao()).toHaveAttribute("aria-pressed", "false");
  expect(buscar).not.toHaveBeenCalled();
  await clicar();
  expect(som.ativar).toHaveBeenCalledOnce();
  expect(botao()).toHaveAttribute("aria-pressed", "true");
  expect(buscar).toHaveBeenCalledWith("/api/farmacia/avisos-sonoros", expect.objectContaining({ cache: "no-store" }));
  expect(som.tocar).not.toHaveBeenCalled();

  await proximaConsulta();
  expect(som.tocar.mock.calls).toEqual([["pedido"], ["atendimento"]]);
  expect(screen.getByRole("status")).toHaveTextContent("Novo pedido registrado. Uma conversa aguarda atendimento humano.");
  await proximaConsulta();
  await proximaConsulta();
  expect(som.tocar).toHaveBeenCalledTimes(2);

  await clicar();
  expect(botao()).toHaveAttribute("aria-pressed", "false");
  expect(som.liberar).toHaveBeenCalledOnce();
  await proximaConsulta();
  expect(buscar).toHaveBeenCalledTimes(4);
});

test("desativar aborta uma consulta em curso e ignora a resposta tardia", async () => {
  let concluirLeitura: ((resposta: Response) => void) | undefined;
  let sinal: AbortSignal | undefined;
  const buscar = vi.fn()
    .mockResolvedValueOnce(responder())
    .mockImplementationOnce((_url, opcoes: RequestInit) => {
      sinal = opcoes.signal ?? undefined;
      return new Promise<Response>(resolver => { concluirLeitura = resolver; });
    });
  vi.stubGlobal("fetch", buscar);
  render(<AvisosSonoros />);
  await clicar();
  await proximaConsulta();
  expect(sinal?.aborted).toBe(false);

  await clicar();
  expect(sinal?.aborted).toBe(true);
  await act(async () => { concluirLeitura?.(responder(atendimentoNovo)); });
  expect(som.tocar).not.toHaveBeenCalled();
});

test("consulta após falha temporária e silencia ao perder acesso", async () => {
  const buscar = vi.fn()
    .mockResolvedValueOnce(responder())
    .mockRejectedValueOnce(new Error("Sem conexão"))
    .mockResolvedValueOnce(responder(pedidoNovo))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  vi.stubGlobal("fetch", buscar);
  render(<AvisosSonoros />);
  await clicar();
  await proximaConsulta();
  expect(screen.getByRole("status")).toHaveTextContent("Tentando novamente");
  await proximaConsulta();
  expect(som.tocar).toHaveBeenCalledWith("pedido");
  await proximaConsulta();
  expect(botao()).toHaveAttribute("aria-pressed", "false");
  expect(som.liberar).toHaveBeenCalledOnce();
  expect(screen.getByRole("status")).toHaveTextContent("Entre novamente");
});
