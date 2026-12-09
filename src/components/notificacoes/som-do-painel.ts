export type TipoAvisoSonoro = "pedido" | "atendimento";

export interface SomDoPainel {
  ativar(): Promise<boolean>;
  tocar(tipo: TipoAvisoSonoro): boolean;
  liberar(): void;
}

const frequencias = {
  pedido: [587, 784],
  atendimento: [784, 622, 784],
} satisfies Record<TipoAvisoSonoro, number[]>;
const duracao = 0.12;
const intervalo = 0.15;

export function criarSomDoPainel(): SomDoPainel | undefined {
  if (typeof window === "undefined" || typeof window.AudioContext !== "function") return;

  let contexto: AudioContext;
  try {
    contexto = new window.AudioContext();
  } catch {
    return;
  }

  let liberado = false;
  let proximoInicio = 0;
  return {
    async ativar() {
      if (liberado) return false;
      if (contexto.state === "running") return true;

      let prazo: ReturnType<typeof setTimeout> | undefined;
      try {
        // Alguns navegadores mantêm a promessa pendente enquanto bloqueiam a reprodução.
        return await Promise.race([
          contexto.resume().then(() => !liberado && contexto.state === "running"),
          new Promise<boolean>(resolver => { prazo = setTimeout(() => resolver(false), 2000); }),
        ]);
      } catch {
        return false;
      } finally {
        clearTimeout(prazo);
      }
    },
    tocar(tipo) {
      if (liberado || contexto.state !== "running") return false;

      const inicio = Math.max(contexto.currentTime + 0.01, proximoInicio);
      const notas = frequencias[tipo];
      try {
        notas.forEach((frequencia, indice) => {
          const instante = inicio + indice * intervalo;
          const tom = contexto.createOscillator();
          const ganho = contexto.createGain();
          tom.frequency.setValueAtTime(frequencia, instante);
          ganho.gain.setValueAtTime(0.0001, instante);
          ganho.gain.exponentialRampToValueAtTime(0.15, instante + 0.02);
          ganho.gain.exponentialRampToValueAtTime(0.0001, instante + duracao);
          tom.connect(ganho);
          ganho.connect(contexto.destination);
          tom.onended = () => { tom.disconnect(); ganho.disconnect(); };
          tom.start(instante);
          tom.stop(instante + duracao);
        });
      } catch {
        return false;
      }
      proximoInicio = inicio + notas.length * intervalo + 0.10;
      return true;
    },
    liberar() {
      if (liberado) return;
      liberado = true;
      if (contexto.state !== "closed") void contexto.close().catch(() => {});
    },
  };
}
