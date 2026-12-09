"use client";
import { useEffect, useState } from "react";
import { ModalConfirmacaoBlock } from "../modal-confirmacao-block";
import type { Resultado } from "@/lib/acao";
export function dinheiro(v:string) { const [inteiro,centavos="00"]=v.split(".");return `R$ ${inteiro.replace(/\B(?=(\d{3})+(?!\d))/g,".")},${centavos}`; }
export function useAtualizacaoPedidos(carregar: () => Promise<void>, invalidar: () => void) {
  useEffect(() => {
    let ativo = true;
    let atualizando = false;
    let timer: ReturnType<typeof setTimeout>;
    const atualizar = async () => {
      if (!ativo || atualizando || document.visibilityState === "hidden") return;
      clearTimeout(timer);
      atualizando = true;
      await carregar();
      atualizando = false;
      if (ativo) timer = setTimeout(() => void atualizar(), 3000);
    };
    const aoVoltar = () => void atualizar();
    timer = setTimeout(aoVoltar, 200);
    window.addEventListener("focus", aoVoltar);
    document.addEventListener("visibilitychange", aoVoltar);
    return () => {
      ativo = false;
      invalidar();
      clearTimeout(timer);
      window.removeEventListener("focus", aoVoltar);
      document.removeEventListener("visibilitychange", aoVoltar);
    };
  }, [carregar, invalidar]);
}
export function useConfirmacao(aoSucesso:()=>void) {
  const [acao,definir]=useState<{mensagem:string;executar:()=>Promise<Resultado<unknown>>}|null>(null);
  const [ocupado,ocupar]=useState(false);const [erro,erroDefinir]=useState("");
  const modal=<ModalConfirmacaoBlock aberto={!!acao} titulo="Conferir operação" mensagem={[acao?.mensagem,erro].filter(Boolean).join("\n")} carregando={ocupado}
    onCancelar={()=>definir(null)} onConfirmar={()=>{if(!acao)return;ocupar(true);erroDefinir("");void acao.executar().then(r=>{
      if(r.ok){definir(null);aoSucesso();}else erroDefinir(r.erro);
    }).catch(()=>erroDefinir("Não foi possível confirmar a operação. Recarregue antes de tentar novamente.")).finally(()=>ocupar(false));}} />;
  return {confirmar:(mensagem:string,executar:()=>Promise<Resultado<unknown>>)=>definir({mensagem,executar}),modal,erro,erroDefinir,ocupado,aberto:!!acao};
}
