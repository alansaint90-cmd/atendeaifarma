import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { CaixaEntrada } from "@/components/conversas/caixa-entrada";
import { GET } from "@/app/api/farmacia/foto/[id]/route";

const portas=vi.hoisted(()=>({acesso:vi.fn(),recuperar:vi.fn()}));
vi.mock("@/lib/auth/acesso-http",()=>({administradorHttp:portas.acesso}));
vi.mock("@/lib/db/client",()=>({db:()=>({})}));
vi.mock("@/lib/farmacia/foto-conversa",()=>({recuperarFotoConversa:portas.recuperar}));
afterEach(()=>{cleanup();vi.resetAllMocks();});

test("rota privada exige autorização e só redireciona quando existe foto",async()=>{
  const id="f67a5ede-4b2d-469a-99b3-d97001dfb758";
  const requisicao=new Request("https://crm.example.invalid");
  const contexto={params:Promise.resolve({id})};
  portas.acesso.mockResolvedValueOnce({erro:401});
  expect((await GET(requisicao,contexto)).status).toBe(401);
  expect(portas.recuperar).not.toHaveBeenCalled();
  portas.acesso.mockResolvedValue({sessao:{userId:id,papel:"operador"}});
  portas.recuperar.mockResolvedValueOnce("https://pps.whatsapp.net/foto.jpg").mockResolvedValueOnce(null);
  const foto=await GET(requisicao,contexto);
  expect(foto.status).toBe(302);
  expect(foto.headers.get("location")).toBe("https://pps.whatsapp.net/foto.jpg");
  expect(foto.headers.get("cache-control")).toContain("no-store");
  expect((await GET(requisicao,contexto)).status).toBe(404);
});

test("lista e cabeçalho recuperam fotos ausentes ou expiradas e mostram iniciais se indisponíveis",()=>{
  const fonteFoto=(id:string)=>`/api/farmacia/foto/${id}`;
  const props={selecionada:"teste",aoSelecionar:vi.fn(),atualizar:vi.fn(),fonteFoto};
  const conversa={id:"teste",nome:"Ana Teste",telefone:null,canal:"Fictício",status:"open",mensagens:[]};
  const tela=render(<CaixaEntrada {...props} conversas={[conversa]}/>);
  const fotos=()=>[...tela.container.querySelectorAll("img")];
  expect(fotos().map(img=>img.getAttribute("src"))).toEqual([fonteFoto(conversa.id),fonteFoto(conversa.id)]);
  tela.rerender(<CaixaEntrada {...props} conversas={[{...conversa,fotoUrl:"https://pps.whatsapp.net/expirada.jpg"}]}/>);
  for(const img of fotos())fireEvent.error(img);
  expect(fotos().map(img=>img.getAttribute("src"))).toEqual([fonteFoto(conversa.id),fonteFoto(conversa.id)]);
  for(const img of fotos())fireEvent.error(img);
  expect(fotos()).toHaveLength(0);
  expect(within(tela.container).getAllByText("AT")).toHaveLength(2);
});

test("cabeçalho mantém só o avatar da conversa selecionada ao trocar a ação do gestor",()=>{
  const base={telefone:null,canal:"Fictício",status:"open",mensagens:[]};
  const conversas=[
    {...base,id:"ana",nome:"Ana Teste",fotoUrl:"https://pps.whatsapp.net/ana.jpg"},
    {...base,id:"bia",nome:"Bia Teste",fotoUrl:"https://pps.whatsapp.net/bia.jpg"},
    {...base,id:"carla",nome:"Carla Teste"},
  ];
  const fonteFoto=(id:string)=>`/api/farmacia/foto/${id}`;
  const atualizar=vi.fn(),aoSelecionar=vi.fn();
  const caixa=(id:string)=><CaixaEntrada conversas={conversas} selecionada={id} aoSelecionar={aoSelecionar}
    atualizar={atualizar} fonteFoto={fonteFoto} acoesConversa={<button key={id} type="button">Mais opções da conversa</button>}/>;
  const tela=render(caixa("ana"));
  const avatar=()=>{
    const avatares=tela.container.querySelectorAll(".conversas-cabecalho .conversas-avatar");
    expect(avatares).toHaveLength(1);
    return avatares[0];
  };
  expect(avatar().querySelector("img")).toHaveAttribute("src",conversas[0].fotoUrl);
  tela.rerender(caixa("bia"));
  expect(avatar().querySelector("img")).toHaveAttribute("src",conversas[1].fotoUrl);
  tela.rerender(caixa("carla"));
  const alternativa=avatar().querySelector("img")!;
  expect(alternativa).toHaveAttribute("src",fonteFoto("carla"));
  fireEvent.error(alternativa);
  expect(avatar()).toHaveTextContent("CT");
  tela.rerender(caixa("ana"));
  expect(avatar().querySelector("img")).toHaveAttribute("src",conversas[0].fotoUrl);
});
