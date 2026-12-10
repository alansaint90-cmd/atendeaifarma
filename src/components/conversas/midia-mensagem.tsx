/* eslint-disable @next/next/no-img-element -- A mídia privada deve manter a sessão do navegador e a animação original. */
import { useEffect, useRef, useState } from "react";
import { Dialog } from "radix-ui";

const rotulos = { image: "Imagem", sticker: "Figurinha", video: "Vídeo", document: "Documento" };
type TipoMidia = keyof typeof rotulos;
const marcadoresManuais = { image: "[Imagem enviada]", sticker: "[Figurinha enviada]", video: "[Vídeo enviado]", document: "[Documento enviado]" };

export function tipoDeMidia(tipo?: string): tipo is TipoMidia {
  return Boolean(tipo && Object.hasOwn(rotulos, tipo));
}

export function legendaDaMidia(tipo: TipoMidia, conteudo: string | null) {
  const texto = conteudo?.trim() ?? "";
  const marcador = marcadoresManuais[tipo];
  if (texto === `[${tipo}]` || texto === marcador) return "";
  return texto.startsWith(`${marcador} `) ? texto.slice(marcador.length).trimStart() : texto;
}

export function previaDaMidia(tipo: TipoMidia, conteudo: string | null) {
  return legendaDaMidia(tipo, conteudo) || rotulos[tipo];
}

type LerTexto = (sinal: AbortSignal) => Promise<string>;

export function MidiaMensagem({ tipo, conteudo, fonte, recebida, lerTexto }: {
  tipo: TipoMidia;
  conteudo: string | null;
  fonte?: string;
  recebida: boolean;
  lerTexto?: LerTexto;
}) {
  const legenda = legendaDaMidia(tipo, conteudo);
  const rotulo = rotulos[tipo];
  const direcao = tipo === "image" || tipo === "sticker" ? (recebida ? "recebida" : "enviada") : (recebida ? "recebido" : "enviado");
  const titulo = `${rotulo} ${direcao}`;
  return <div className="conversas-midia" data-tipo={tipo}>
    {!fonte ? <p role="status">{rotulo} indisponível.</p>
      : tipo === "document" ? <a className="conversas-midia-acao" href={fonte} download>Baixar documento</a>
      : tipo === "video" ? <VideoMensagem fonte={fonte} titulo={titulo} />
      : <ImagemMensagem fonte={fonte} titulo={titulo} rotulo={rotulo} lerTexto={lerTexto} />}
    {legenda && <p className="conversas-midia-legenda">{legenda}</p>}
  </div>;
}

function FalhaDeMidia({ rotulo, tentar }: { rotulo: string; tentar: () => void }) {
  const nome = rotulo.toLocaleLowerCase("pt-BR");
  const artigo = nome === "vídeo" ? "o" : "a";
  return <div className="conversas-midia-falha">
    <p role="status">Não foi possível carregar {artigo} {nome}.</p>
    <button type="button" className="conversas-midia-acao" onClick={tentar}>Tentar carregar {nome} novamente</button>
  </div>;
}

function VideoMensagem({ fonte, titulo }: { fonte: string; titulo: string }) {
  const [erro, definirErro] = useState(false);
  return erro ? <FalhaDeMidia rotulo="Vídeo" tentar={() => definirErro(false)} />
    : <video className="conversas-midia-quadro" controls playsInline preload="none" src={fonte} aria-label={titulo} onError={() => definirErro(true)} />;
}

function ImagemMensagem({ fonte, titulo, rotulo, lerTexto }: {
  fonte: string; titulo: string; rotulo: string; lerTexto?: LerTexto;
}) {
  const [estado, definirEstado] = useState<"carregando" | "pronta" | "erro">("carregando");
  if (estado === "erro") return <FalhaDeMidia rotulo={rotulo} tentar={() => definirEstado("carregando")} />;
  return <Dialog.Root>
    <Dialog.Trigger asChild>
      <button type="button" className="conversas-midia-quadro conversas-midia-ampliar" aria-label={`Ampliar ${titulo.toLocaleLowerCase("pt-BR")}`} disabled={estado !== "pronta"}>
        <img src={fonte} alt={titulo} loading="lazy" decoding="async" referrerPolicy="no-referrer"
          onLoad={() => definirEstado("pronta")} onError={() => definirEstado("erro")} />
      </button>
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="conversas-midia-fundo" />
      <Dialog.Content className="conversas-midia-dialogo" aria-describedby={undefined}>
        <header>
          <Dialog.Title>{titulo}</Dialog.Title>
          <Dialog.Close className="conversas-midia-acao">Fechar</Dialog.Close>
        </header>
        <ImagemAmpliada fonte={fonte} titulo={titulo} rotulo={rotulo} lerTexto={lerTexto} />
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

function ImagemAmpliada({ fonte, titulo, rotulo, lerTexto }: {
  fonte: string; titulo: string; rotulo: string; lerTexto?: LerTexto;
}) {
  const [estado, definirEstado] = useState<"carregando" | "pronta" | "erro">("carregando");
  return estado === "erro" ? <FalhaDeMidia rotulo={rotulo} tentar={() => definirEstado("carregando")} /> : <>
    {estado === "carregando" && <p role="status">Carregando {rotulo.toLocaleLowerCase("pt-BR")}…</p>}
    <img className="conversas-midia-ampliada" src={fonte} alt={`${titulo} em tamanho ampliado`} referrerPolicy="no-referrer"
      onLoad={() => definirEstado("pronta")} onError={() => definirEstado("erro")} />
    {lerTexto && estado === "pronta" && <LeituraDaImagem lerTexto={lerTexto} figurinha={rotulo === "Figurinha"} />}
  </>;
}

type EstadoLeitura = { tipo: "ociosa" | "consultando" } | { tipo: "lida"; texto: string } | { tipo: "erro"; mensagem: string };

function LeituraDaImagem({ lerTexto, figurinha }: { lerTexto: LerTexto; figurinha: boolean }) {
  const [estado, definirEstado] = useState<EstadoLeitura>({ tipo: "ociosa" });
  const consulta = useRef<AbortController>(null);
  useEffect(() => () => { consulta.current?.abort(); }, []);

  async function ler() {
    if (consulta.current) return;
    const requisicao = new AbortController();
    consulta.current = requisicao;
    definirEstado({ tipo: "consultando" });
    try {
      const texto = await lerTexto(requisicao.signal);
      if (!requisicao.signal.aborted) definirEstado({ tipo: "lida", texto: texto.trim() });
    } catch (erro) {
      if (!requisicao.signal.aborted) definirEstado({ tipo: "erro", mensagem: erro instanceof Error ? erro.message : "Não foi possível ler o texto da imagem." });
    } finally {
      consulta.current = null;
    }
  }

  return <div className="conversas-midia-leitura">
    {estado.tipo !== "lida" && <button type="button" className="conversas-midia-acao" disabled={estado.tipo === "consultando"} onClick={() => void ler()}>
      {figurinha ? "Ler texto da figurinha" : "Ler texto da imagem"}
    </button>}
    <div role="status">
      {estado.tipo === "consultando" && <p>Lendo texto…</p>}
      {estado.tipo === "lida" && (estado.texto ? <><h3>Texto detectado</h3><p>{estado.texto}</p></> : <p>Nenhum texto legível foi encontrado.</p>)}
      {estado.tipo === "erro" && <p>{estado.mensagem}</p>}
    </div>
  </div>;
}
