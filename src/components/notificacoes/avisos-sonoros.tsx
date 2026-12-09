"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Resultado } from "@/lib/acao";
import type { AvisoSonoro } from "@/lib/farmacia/avisos-sonoros";
import { criarSomDoPainel, type SomDoPainel } from "./som-do-painel";

type Mensagem = { texto: string; manter?: true };

const intervaloConsulta = 5_000;
const retencaoIds = 6 * 60_000;
const somInterrompido = "O som foi interrompido. Ative-o novamente nesta aba.";

function descreverAvisos(pedidos: number, atendimentos: number) {
  const pedido = pedidos === 1 ? "Novo pedido registrado." : `${pedidos} novos pedidos registrados.`;
  const atendimento = atendimentos === 1 ? "Uma conversa aguarda atendimento humano." : `${atendimentos} conversas aguardam atendimento humano.`;
  return [pedidos ? pedido : "", atendimentos ? atendimento : ""].filter(Boolean).join(" ");
}

export function AvisosSonoros() {
  const [estado, setEstado] = useState<"desligado" | "ativando" | "ativo">("desligado");
  const [mensagem, setMensagem] = useState<Mensagem>();
  const controle = useRef<SomDoPainel | undefined>(undefined);
  const ativo = estado === "ativo";

  const liberarSom = useCallback(() => {
    controle.current?.liberar();
    controle.current = undefined;
  }, []);

  useEffect(() => liberarSom, [liberarSom]);

  useEffect(() => {
    if (!mensagem || mensagem.manter) return;
    const prazo = window.setTimeout(() => setMensagem(undefined), 7_000);
    return () => window.clearTimeout(prazo);
  }, [mensagem]);

  useEffect(() => {
    if (!ativo) return;
    const vistos = new Map<string, number>();
    let timer: number | undefined;
    let requisicao: AbortController | undefined;
    let encerrado = false;
    let primeiraLeitura = true;
    let falhou = false;

    const consultar = async () => {
      if (requisicao || encerrado || !controle.current) return;
      window.clearTimeout(timer);
      const leitura = new AbortController();
      requisicao = leitura;
      const prazo = window.setTimeout(() => leitura.abort(), 12_000);
      try {
        const resposta = await fetch("/api/farmacia/avisos-sonoros", { cache: "no-store", signal: leitura.signal });
        if (encerrado || leitura.signal.aborted) return;
        if (resposta.status === 401 || resposta.status === 403) {
          liberarSom();
          setEstado("desligado");
          setMensagem({ texto: "Entre novamente com acesso ao atendimento para ativar o som.", manter: true });
          return;
        }
        if (!resposta.ok) throw new Error("Falha na consulta dos avisos.");
        const resultado: Resultado<AvisoSonoro[]> = await resposta.json();
        if (encerrado || leitura.signal.aborted) return;
        if (!resultado.ok || !Array.isArray(resultado.dados)) throw new Error("Avisos indisponíveis.");

        const agora = Date.now();
        for (const [id, instante] of vistos) if (agora - instante > retencaoIds) vistos.delete(id);
        const novos = { pedido: 0, atendimento: 0 };
        for (const { id, tipo } of resultado.dados) {
          if (!primeiraLeitura && !vistos.has(id)) novos[tipo]++;
          vistos.set(id, agora);
        }
        if (primeiraLeitura || falhou) setMensagem({ texto: "Avisos sonoros ativos nesta aba." });
        primeiraLeitura = false;
        falhou = false;
        if (!novos.pedido && !novos.atendimento) return;

        const tocouPedido = !novos.pedido || controle.current?.tocar("pedido");
        const tocouAtendimento = !novos.atendimento || controle.current?.tocar("atendimento");
        const texto = descreverAvisos(novos.pedido, novos.atendimento);
        if (tocouPedido && tocouAtendimento) setMensagem({ texto });
        else {
          liberarSom();
          setEstado("desligado");
          setMensagem({ texto: `${texto} ${somInterrompido}`, manter: true });
        }
      } catch {
        if (!encerrado && !falhou) {
          falhou = true;
          setMensagem({ texto: "Conexão com os avisos instável. Tentando novamente…", manter: true });
        }
      } finally {
        window.clearTimeout(prazo);
        requisicao = undefined;
        if (!encerrado && controle.current) timer = window.setTimeout(consultar, intervaloConsulta);
      }
    };

    const aoVoltar = () => { if (document.visibilityState === "visible") void consultar(); };
    document.addEventListener("visibilitychange", aoVoltar);
    void consultar();
    return () => {
      encerrado = true;
      requisicao?.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", aoVoltar);
    };
  }, [ativo, liberarSom]);

  async function alternar() {
    if (ativo) {
      liberarSom();
      setEstado("desligado");
      setMensagem({ texto: "Avisos sonoros desativados." });
      return;
    }
    if (controle.current) return;
    const som = criarSomDoPainel();
    if (!som) {
      setMensagem({ texto: "Os avisos sonoros estão indisponíveis neste navegador.", manter: true });
      return;
    }
    controle.current = som;
    setEstado("ativando");
    setMensagem(undefined);
    const liberado = await som.ativar();
    if (controle.current !== som) return;
    if (liberado) setEstado("ativo");
    else {
      liberarSom();
      setEstado("desligado");
      setMensagem({ texto: "O navegador bloqueou o som. Tente ativar novamente.", manter: true });
    }
  }

  return <div className="avisos-sonoros">
    <button type="button" className="secondary avisos-sonoros-botao" aria-label="Notificações sonoras"
      aria-pressed={ativo} title={ativo ? "Desativar notificações sonoras" : "Ativar notificações sonoras"}
      aria-busy={estado === "ativando"} onClick={alternar}>
      <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0" />
        {!ativo && <path d="M3 3l18 18" />}
      </svg>
      <span>{ativo ? "Som ligado" : estado === "ativando" ? "Ativando…" : "Ativar som"}</span>
    </button>
    <span className="avisos-sonoros-mensagem" role="status" aria-atomic="true">{mensagem?.texto}</span>
  </div>;
}
