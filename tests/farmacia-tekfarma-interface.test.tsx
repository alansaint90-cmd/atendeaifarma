import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { EstoqueTekFarma } from "@/components/farmacia/estoque-tekfarma";

const mocks = vi.hoisted(() => ({ carregar: vi.fn() }));
vi.mock("@/lib/actions/estoque-tekfarma", () => ({ carregarEstoqueTekFarma: mocks.carregar }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const consultadoEm = "2026-12-08T13:00:00.000Z";
const agua = { descricao: "Água de teste", saldo: "0", codigo: "00123", ean: null };
const fita = { descricao: "Fita de teste", saldo: null, codigo: null, ean: "0012345670001" };

function abrirConsulta() {
  const botao = screen.getByRole("button", { name: "Consultar estoque" });
  botao.focus();
  fireEvent.click(botao);
  return screen.getByRole("dialog", { name: "Estoque TekFarma" });
}

test("consulta explicitamente e filtra e pagina a mesma leitura sem novas chamadas", async () => {
  const produtos = [agua, fita, ...Array.from({ length: 19 }, (_, i) => ({
    descricao: `Produto sintético ${i + 1}`, saldo: "1.5", codigo: String(i + 10), ean: null,
  }))];
  mocks.carregar.mockResolvedValue({ ok: true, dados: { produtos, consultadoEm, origem: "atual" } });
  render(<EstoqueTekFarma />);
  expect(mocks.carregar).not.toHaveBeenCalled();
  const janela = abrirConsulta();
  expect(within(janela).getByRole("heading")).toHaveFocus();
  expect(await within(janela).findByText("Consulta atual")).toBeInTheDocument();
  expect(within(janela).getByText(/08\/12\/2026/)).toHaveAttribute("datetime", consultadoEm);
  const linhaAgua = within(janela).getByRole("row", { name: /Água de teste/ });
  expect(within(linhaAgua).getByRole("cell", { name: "0" })).toBeVisible();
  expect(within(janela).getByRole("row", { name: /Fita de teste/ })).toHaveTextContent("Não informado");

  fireEvent.click(within(janela).getByRole("button", { name: "Próxima" }));
  expect(within(janela).getByText("Página 2 de 2")).toBeInTheDocument();
  expect(within(janela).getByText("Produto sintético 19")).toBeInTheDocument();
  const busca = within(janela).getByRole("searchbox", { name: "Buscar no TekFarma" });
  for (const termo of ["agua", "00123"]) {
    fireEvent.change(busca, { target: { value: termo } });
    expect(within(janela).getByText("Água de teste")).toBeInTheDocument();
  }
  fireEvent.change(busca, { target: { value: fita.ean } });
  expect(within(janela).getByText("Fita de teste")).toBeInTheDocument();
  expect(within(janela).queryByText("Água de teste")).not.toBeInTheDocument();
  fireEvent.change(busca, { target: { value: "inexistente" } });
  expect(within(janela).getByText("Nenhum produto encontrado para a busca atual.")).toBeInTheDocument();
  expect(mocks.carregar).toHaveBeenCalledExactlyOnceWith({ atualizar: true });
  fireEvent.click(within(janela).getByRole("button", { name: "Fechar consulta" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Consultar estoque" })).toHaveFocus());
});

test("identifica a cópia na indisponibilidade e preserva a leitura diante de erro de atualização", async () => {
  mocks.carregar.mockResolvedValueOnce({ ok: true, dados: { produtos: [agua], consultadoEm, origem: "copia",
    aviso: "O TekFarma está indisponível." } }).mockResolvedValueOnce({ ok: false, erro: "Falha de consulta." });
  render(<EstoqueTekFarma />);
  const janela = abrirConsulta();
  expect(await within(janela).findByText("Última cópia")).toBeInTheDocument();
  expect(within(janela).getByText("O TekFarma está indisponível.")).toBeInTheDocument();
  expect(within(janela).queryByText("Consulta atual")).not.toBeInTheDocument();
  fireEvent.click(within(janela).getByRole("button", { name: "Atualizar consulta" }));
  expect(await within(janela).findByRole("alert")).toHaveTextContent("Falha de consulta.");
  expect(within(janela).getByText("Última cópia")).toBeInTheDocument();
  expect(within(janela).getByText("Água de teste")).toBeInTheDocument();
});

test("consulta a última cópia sem atualizar o TekFarma e aguarda o carregamento em andamento", async () => {
  const consultaAtual = { ok: true, dados: { produtos: [fita], consultadoEm, origem: "atual" } };
  let concluirConsulta!: (retorno: typeof consultaAtual) => void;
  mocks.carregar.mockReturnValueOnce(new Promise(resolve => { concluirConsulta = resolve; }))
    .mockResolvedValueOnce({ ok: true, dados: { produtos: [agua], consultadoEm, origem: "copia" } });
  render(<EstoqueTekFarma />);
  const janela = abrirConsulta();
  expect(within(janela).getByRole("status")).toHaveTextContent("Consultando o TekFarma…");
  const verCopia = within(janela).getByRole("button", { name: "Ver última cópia" });
  expect(verCopia).toBeDisabled();
  await act(async () => concluirConsulta(consultaAtual));
  expect(within(janela).getByText("Fita de teste")).toBeInTheDocument();
  fireEvent.click(verCopia);
  expect(await within(janela).findByText("Água de teste")).toBeInTheDocument();
  expect(within(janela).queryByText("Fita de teste")).not.toBeInTheDocument();
  expect(mocks.carregar).toHaveBeenNthCalledWith(1, { atualizar: true });
  expect(mocks.carregar).toHaveBeenNthCalledWith(2, { atualizar: false });
});

test("distingue ausência de cópia de uma consulta sem produtos", async () => {
  mocks.carregar.mockResolvedValueOnce({ ok: false, erro: "Ainda não existe uma cópia do estoque." })
    .mockResolvedValueOnce({ ok: true, dados: { produtos: [], consultadoEm, origem: "atual" } });
  render(<EstoqueTekFarma />);
  const janela = abrirConsulta();
  expect(await within(janela).findByRole("alert")).toHaveTextContent("Ainda não existe uma cópia do estoque.");
  fireEvent.click(within(janela).getByRole("button", { name: "Atualizar consulta" }));
  expect(await within(janela).findByText("A consulta do TekFarma não retornou produtos.")).toBeInTheDocument();
  expect(within(janela).queryByRole("alert")).not.toBeInTheDocument();
});
