"use client";
import { useEffect,useRef,useState } from "react";
import { alterarPausaAtendimento,assumirAtendimento,enviarMensagemManual } from "@/lib/actions/atendimento-farmacia";
import { AnexoManual } from "./anexo-manual";
import type { MidiaManual } from "@/lib/farmacia/midia-manual";
import { MenuCompositor,IconeCompositor } from "./menu-compositor";
export function AtendimentoManual({id,version,atualizar}:{id:string;version?:number;atualizar:()=>void|Promise<void>}) {
  const [texto,setTexto]=useState("");const [erro,setErro]=useState("");const [ocupado,setOcupado]=useState(false);
  const [chave,setChave]=useState(()=>crypto.randomUUID());
  const [midia,setMidia]=useState<MidiaManual|null>(null),[gravando,setGravando]=useState(false);const enviando=useRef(false);
  const anexoSemLegenda=midia?.tipo==="audio"||midia?.tipo==="sticker";
  const bloquearEnvio=anexoSemLegenda&&!!texto.trim();
  const [aviso,setAviso]=useState("");const campo=useRef<HTMLTextAreaElement>(null);
  useEffect(()=>{if(!aviso)return;const timer=setTimeout(()=>setAviso(""),4000);return()=>clearTimeout(timer);},[aviso]);
  const assumir=async(assumir:boolean)=>{
    setOcupado(true);setErro("");setAviso("");
    try {
      const resultado=await assumirAtendimento({id,assumir});
      if(resultado.ok)setAviso(assumir?"Atendimento humano ativo por uma hora após a última interação.":"Conversa devolvida à IA.");
      else setErro(resultado.erro);
      await atualizar();
    } catch {setErro("Não foi possível alterar o atendimento. Confira a conexão e tente novamente.");}
    finally {setOcupado(false);}
  };
  const pausarIa=async()=>{
    if(version===undefined)return;
    setOcupado(true);setErro("");setAviso("");
    try {
      const resultado=await alterarPausaAtendimento({id,version,pausar:true});
      if(!resultado.ok)setErro(resultado.erro);
      else setAviso("IA pausada até você devolver a conversa à IA.");
      await atualizar();
    } catch {setErro("Não foi possível alterar a pausa da IA. Tente novamente.");}
    finally {setOcupado(false);}
  };
  return <div className="farmacia atendimento-manual"><div className="compositor-acoes">
    <MenuCompositor rotulo="Ações do atendimento" icone={<IconeCompositor tipo="acoes"/>} desabilitado={ocupado||gravando}>{fechar=><>
      {version!==undefined&&<button type="button" onClick={()=>{fechar();void pausarIa();}}>Pausar IA</button>}
      <button type="button" onClick={()=>{fechar();void assumir(false);}}>Devolver à IA</button>
      <button type="button" onClick={()=>{fechar();void assumir(true);}}>Assumir conversa</button>
    </>}</MenuCompositor>
    {aviso&&<span className="compositor-aviso" role="status">{aviso}</span>}</div>
    {erro&&<p role="status">{erro}</p>}
    <form onSubmit={e=>{e.preventDefault();if(enviando.current||gravando||(!texto.trim()&&!midia)||bloquearEnvio)return;enviando.current=true;setOcupado(true);const entrada=midia?{id,texto,chave,midia}:{id,texto,chave};void enviarMensagemManual(entrada).then(r=>{if(r.ok){setTexto("");setMidia(null);setChave(crypto.randomUUID());setErro("");setAviso("Mensagem enviada.");atualizar();}else setErro(r.erro);}).catch(()=>setErro("Resultado incerto. Confira o histórico antes de reenviar.")).finally(()=>{enviando.current=false;setOcupado(false);});}}>
      <AnexoManual key={chave} ocupado={ocupado} alterar={setMidia} avisar={setErro} aoGravar={setGravando} podeEnviar={!!texto.trim()||!!midia} bloquearEnvio={bloquearEnvio} emoji={valor=>{const el=campo.current,inicio=el?.selectionStart??texto.length,fim=el?.selectionEnd??texto.length;if(texto.length-(fim-inicio)+valor.length>(midia?1024:4000))return;setTexto(texto.slice(0,inicio)+valor+texto.slice(fim));queueMicrotask(()=>{el?.focus();el?.setSelectionRange(inicio+valor.length,inicio+valor.length);});}}>
        <textarea ref={campo} aria-label={midia?.tipo==="image"?"Legenda da imagem":"Mensagem do atendente"} rows={1} placeholder="Digite uma mensagem" disabled={ocupado||gravando} value={texto} maxLength={midia?1024:4000} required={!midia} onChange={e=>setTexto(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();e.currentTarget.form?.requestSubmit();}}}/>
      </AnexoManual>
    </form>{bloquearEnvio&&<p role="status">{midia?.tipo==="sticker"?"Remova o texto para enviar a figurinha.":"Envie ou apague o texto antes de enviar o áudio."}</p>}</div>;
}
