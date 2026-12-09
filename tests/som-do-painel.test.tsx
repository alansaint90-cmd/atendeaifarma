import { afterEach, describe, expect, it, vi } from "vitest";
import { criarSomDoPainel } from "../src/components/notificacoes/som-do-painel";

function contextoFalso() {
  const frequencias = vi.fn();
  const iniciar = vi.fn();
  const parar = vi.fn();
  let estado = "suspended";
  const retomar = vi.fn(async () => { estado = "running"; });
  const fechar = vi.fn(async () => { estado = "closed"; });
  vi.stubGlobal("AudioContext", class {
    currentTime = 1;
    destination = {};
    resume = retomar;
    close = fechar;
    get state() { return estado; }
    createOscillator() {
      return {
        frequency: { setValueAtTime: frequencias },
        connect: vi.fn(), disconnect: vi.fn(), start: iniciar, stop: parar,
      };
    }
    createGain() {
      return {
        gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
        connect: vi.fn(), disconnect: vi.fn(),
      };
    }
  });
  return { frequencias, iniciar, parar, retomar, fechar };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("sons do painel", () => {
  it("toca dois alertas distintos em sequência depois de ativar o áudio", async () => {
    const { frequencias, iniciar, parar } = contextoFalso();
    const som = criarSomDoPainel()!;

    expect(som.tocar("pedido")).toBe(false);
    expect(iniciar).not.toHaveBeenCalled();
    await expect(som.ativar()).resolves.toBe(true);
    expect(som.tocar("pedido")).toBe(true);
    expect(som.tocar("atendimento")).toBe(true);
    expect(frequencias.mock.calls.map(([frequencia]) => frequencia)).toEqual([587, 784, 784, 622, 784]);
    expect(iniciar.mock.calls[2][0]).toBeGreaterThan(parar.mock.calls[1][0]);
  });

  it("informa bloqueio se o navegador não iniciar a reprodução", async () => {
    vi.useFakeTimers();
    const { retomar } = contextoFalso();
    retomar.mockImplementation(() => new Promise<void>(() => {}));
    const som = criarSomDoPainel()!;
    const ativacao = som.ativar();

    expect(retomar).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(2000);
    await expect(ativacao).resolves.toBe(false);
    expect(som.tocar("atendimento")).toBe(false);
  });

  it("libera a reprodução uma única vez e aceita navegador sem áudio", async () => {
    vi.stubGlobal("AudioContext", undefined);
    expect(criarSomDoPainel()).toBeUndefined();

    const { fechar, iniciar } = contextoFalso();
    const som = criarSomDoPainel()!;
    await som.ativar();
    som.liberar();
    som.liberar();

    expect(fechar).toHaveBeenCalledOnce();
    await expect(som.ativar()).resolves.toBe(false);
    expect(som.tocar("pedido")).toBe(false);
    expect(iniciar).not.toHaveBeenCalled();
  });
});
