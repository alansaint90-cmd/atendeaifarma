import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { CaixaEntrada, type MensagemConversa } from "@/components/conversas/caixa-entrada";

afterEach(cleanup);

function mensagem(id: string, tipo: string, direcao: string, conteudo = `[${tipo}]`, midiaDisponivel = true): MensagemConversa {
  return { id, tipo, direcao, conteudo, midiaDisponivel, instante: "2026-12-10T15:00:00Z" };
}

function abrirConversa(mensagens: MensagemConversa[], lerTextoImagem?: (id: string, sinal: AbortSignal) => Promise<string>) {
  return render(<CaixaEntrada conversas={[{ id: "conversa-teste", nome: "Contato de teste", telefone: null,
    canal: "Farmácia", status: "open", mensagens }]} selecionada="conversa-teste" aoSelecionar={vi.fn()} atualizar={vi.fn()}
    fonteMidia={id => `/api/farmacia/midia/${id}`} lerTextoImagem={lerTextoImagem} />);
}

test("mostra foto, figurinha, vídeo e documento nos balões correspondentes", () => {
  abrirConversa([
    mensagem("foto", "image", "inbound", "Foto da embalagem"),
    mensagem("figurinha", "sticker", "outbound", "[Figurinha enviada]"),
    mensagem("video", "video", "inbound"),
    mensagem("documento", "document", "outbound", "[Documento enviado] Anexo de teste"),
  ]);
  const historico = within(screen.getByRole("region", { name: "Histórico de Contato de teste" }));
  const foto = historico.getByRole("img", { name: "Imagem recebida" });
  const figurinha = historico.getByRole("img", { name: "Figurinha enviada" });
  expect(foto).toHaveAttribute("src", "/api/farmacia/midia/foto");
  expect(foto).toHaveAttribute("loading", "lazy");
  expect(foto.closest("article")).toHaveAccessibleName("Mensagem recebida");
  expect(foto.closest("article")).toHaveTextContent("Foto da embalagem");
  expect(figurinha.closest("article")).toHaveAccessibleName("Mensagem enviada");
  expect(figurinha).toHaveAttribute("src", "/api/farmacia/midia/figurinha");
  const video = historico.getByLabelText("Vídeo recebido");
  expect(video.tagName).toBe("VIDEO");
  expect(video).toHaveAttribute("preload", "none");
  expect(video).not.toHaveAttribute("autoplay");
  expect(historico.getByRole("link", { name: "Baixar documento" })).toHaveAttribute("href", "/api/farmacia/midia/documento");
  expect(historico.getByRole("link", { name: "Baixar documento" })).toHaveAttribute("download");
  expect(historico.getByText("Anexo de teste")).toBeInTheDocument();
  expect(historico.queryByText(/^\[(image|video|sticker|document|Figurinha enviada|Documento enviado)\]/)).not.toBeInTheDocument();
});

test("amplia, lê texto somente sob demanda e devolve o foco ao fechar", async () => {
  const ler = vi.fn().mockResolvedValue("Lote fictício 0001\nValidade de teste");
  abrirConversa([mensagem("foto", "image", "inbound")], ler);
  const ampliar = screen.getByRole("button", { name: "Ampliar imagem recebida" });
  fireEvent.load(screen.getByRole("img", { name: "Imagem recebida" }));
  fireEvent.click(ampliar);
  const dialogo = within(screen.getByRole("dialog", { name: "Imagem recebida" }));
  expect(ler).not.toHaveBeenCalled();
  expect(dialogo.getByText("Carregando imagem…")).toBeInTheDocument();
  fireEvent.load(dialogo.getByRole("img", { name: "Imagem recebida em tamanho ampliado" }));
  fireEvent.click(dialogo.getByRole("button", { name: "Ler texto da imagem" }));
  expect(ler).toHaveBeenCalledExactlyOnceWith("foto", expect.any(AbortSignal));
  expect(await dialogo.findByText("Texto detectado")).toBeInTheDocument();
  expect(dialogo.getByText(/Lote fictício 0001\s+Validade de teste/)).toBeInTheDocument();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await vi.waitFor(() => expect(ampliar).toHaveFocus());
});

test("lê a figurinha e informa quando não há texto legível", async () => {
  const ler = vi.fn().mockResolvedValue("");
  abrirConversa([mensagem("figurinha", "sticker", "outbound")], ler);
  fireEvent.load(screen.getByRole("img", { name: "Figurinha enviada" }));
  fireEvent.click(screen.getByRole("button", { name: "Ampliar figurinha enviada" }));
  const dialogo = within(screen.getByRole("dialog", { name: "Figurinha enviada" }));
  fireEvent.load(dialogo.getByRole("img", { name: "Figurinha enviada em tamanho ampliado" }));
  fireEvent.click(dialogo.getByRole("button", { name: "Ler texto da figurinha" }));
  expect(await dialogo.findByText("Nenhum texto legível foi encontrado.")).toBeInTheDocument();
});

test("cancela a leitura visual ao fechar a prévia", () => {
  const ler = vi.fn((_id: string, sinal: AbortSignal) => new Promise<string>((_resolver, rejeitar) => {
    sinal.addEventListener("abort", () => rejeitar(new Error("Leitura cancelada.")), { once: true });
  }));
  abrirConversa([mensagem("foto", "image", "inbound")], ler);
  fireEvent.load(screen.getByRole("img", { name: "Imagem recebida" }));
  fireEvent.click(screen.getByRole("button", { name: "Ampliar imagem recebida" }));
  const dialogo = within(screen.getByRole("dialog"));
  fireEvent.load(dialogo.getByRole("img", { name: "Imagem recebida em tamanho ampliado" }));
  fireEvent.click(dialogo.getByRole("button", { name: "Ler texto da imagem" }));
  const [, sinal] = ler.mock.calls[0];
  expect(sinal.aborted).toBe(false);
  fireEvent.click(dialogo.getByRole("button", { name: "Fechar" }));
  expect(sinal.aborted).toBe(true);
});

test("informa mídia indisponível e conserva a legenda quando a leitura do arquivo falha", () => {
  abrirConversa([mensagem("foto", "image", "outbound", "Orientação sobre o arquivo"), mensagem("sticker", "sticker", "inbound", undefined, false)]);
  fireEvent.error(screen.getByRole("img", { name: "Imagem enviada" }));
  expect(screen.getByText("Não foi possível carregar a imagem.")).toHaveAttribute("role", "status");
  expect(screen.getByText("Figurinha indisponível.")).toHaveAttribute("role", "status");
  const historico = within(screen.getByRole("region", { name: "Histórico de Contato de teste" }));
  expect(historico.getByText("Orientação sobre o arquivo")).toBeInTheDocument();
  fireEvent.click(historico.getByRole("button", { name: "Tentar carregar imagem novamente" }));
  expect(historico.getByRole("img", { name: "Imagem enviada" })).toBeInTheDocument();
  expect(historico.queryByText("Não foi possível carregar a imagem.")).not.toBeInTheDocument();
});
