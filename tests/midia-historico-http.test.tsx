import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GET } from "@/app/api/farmacia/midia/[id]/route";
import { POST } from "@/app/api/farmacia/midia/[id]/leitura/route";

const d = vi.hoisted(() => ({ acesso: vi.fn(), recuperar: vi.fn(), ler: vi.fn() }));
vi.mock("@/lib/auth/acesso-http", () => ({ administradorHttp: d.acesso }));
vi.mock("@/lib/db/client", () => ({ db: () => ({}) }));
vi.mock("@/lib/farmacia/midia-historico", () => ({ recuperarMidiaHistorica: d.recuperar }));
vi.mock("@/lib/farmacia/leitura-imagem", () => ({ lerTextoDaImagem: d.ler }));

const id = "f67a5ede-4b2d-469a-99b3-d97001dfb758";
const contexto = { params: Promise.resolve({ id }) };
const url = `https://crm.example.invalid/api/farmacia/midia/${id}`;
const bytes = new Uint8Array([1, 2, 3, 4]);

beforeEach(() => {
  vi.clearAllMocks();
  d.acesso.mockResolvedValue({ sessao: { userId: id, papel: "operador" } });
});
afterEach(() => vi.unstubAllEnvs());

test("exige operador e não repassa erro interno de recuperação", async () => {
  d.acesso.mockResolvedValueOnce({ erro: 401 }).mockResolvedValueOnce({ erro: 403 });
  for (const status of [401, 403]) expect((await GET(new Request(url), contexto)).status).toBe(status);
  expect(d.acesso).toHaveBeenCalledWith("operador");
  expect(d.recuperar).not.toHaveBeenCalled();
  d.recuperar.mockRejectedValueOnce(new Error("chave do provedor fictício"));
  const resposta = await GET(new Request(url), contexto);
  expect(resposta.status).toBe(404);
  expect(await resposta.text()).not.toContain("fictício");
});

test("serve conteúdo visual com tipo fixo e documento somente como anexo privado", async () => {
  d.recuperar.mockResolvedValueOnce({ bytes, tipo: "sticker", mime: "image/webp", extensao: "webp" });
  const figurinha = await GET(new Request(url), contexto);
  expect(figurinha.status).toBe(200);
  expect(figurinha.headers.get("content-type")).toBe("image/webp");
  expect(figurinha.headers.get("cache-control")).toContain("no-store");
  expect(figurinha.headers.get("x-content-type-options")).toBe("nosniff");
  expect(figurinha.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  expect(figurinha.headers.get("content-disposition")).toBeNull();
  expect(new Uint8Array(await figurinha.arrayBuffer())).toEqual(bytes);

  d.recuperar.mockResolvedValueOnce({ bytes, tipo: "document", mime: "application/pdf", extensao: "pdf" });
  const documento = await GET(new Request(url), contexto);
  expect(documento.status).toBe(200);
  expect(documento.headers.get("content-type")).toBe("application/pdf");
  expect(documento.headers.get("content-disposition")).toBe('attachment; filename="arquivo.pdf"');
});

test("reproduz intervalos de vídeo válidos e recusa intervalos inválidos", async () => {
  d.recuperar.mockResolvedValue({ bytes, tipo: "video", mime: "video/mp4", extensao: "mp4" });
  const parcial = await GET(new Request(url, { headers: { range: "bytes=1-2" } }), contexto);
  expect(parcial.status).toBe(206);
  expect(parcial.headers.get("content-range")).toBe("bytes 1-2/4");
  expect([...new Uint8Array(await parcial.arrayBuffer())]).toEqual([2, 3]);
  for (const range of ["bytes=6-", "bytes=3-2", "bytes=-0", "bytes=-9007199254740992", "bytes=0-1,2-3", "bytes=-"]) {
    const resposta = await GET(new Request(url, { headers: { range } }), contexto);
    expect(resposta.status).toBe(416);
    expect(resposta.headers.get("content-range")).toBe("bytes */4");
  }
});

test("OCR exige operador e origem configurada e só devolve texto de imagem ou figurinha", async () => {
  const origem = "https://crm.example.invalid";
  vi.stubEnv("AUTH_ORIGIN", origem);
  const pedir = (origin: string) => new Request(`${url}/leitura`, { method: "POST", headers: { origin } });
  d.acesso.mockResolvedValueOnce({ erro: 401 });
  expect((await POST(pedir(origem), contexto)).status).toBe(401);
  expect((await POST(pedir("https://outro.example.invalid"), contexto)).status).toBe(403);
  expect(d.recuperar).not.toHaveBeenCalled();
  expect(d.ler).not.toHaveBeenCalled();

  const imagem = { bytes, mime: "image/webp", revalidar: vi.fn() };
  d.recuperar.mockResolvedValueOnce(imagem);
  d.ler.mockResolvedValueOnce("Produto de teste");
  const resposta = await POST(pedir(origem), contexto);
  expect(resposta.status).toBe(200);
  expect(resposta.headers.get("cache-control")).toContain("no-store");
  expect(d.recuperar.mock.calls[0].slice(2)).toEqual([id, { tiposPermitidos: ["image", "sticker"] }]);
  expect(d.ler.mock.calls[0][0]).toBe(imagem);
  expect(await resposta.json()).toEqual({ texto: "Produto de teste" });
});
