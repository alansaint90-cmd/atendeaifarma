import { ErroDeNegocio } from "@/lib/acao";
import { administradorHttp } from "@/lib/auth/acesso-http";
import { origemHttpPermitida } from "@/lib/auth/origem-http";
import { db } from "@/lib/db/client";
import { lerTextoDaImagem } from "@/lib/farmacia/leitura-imagem";
import { recuperarMidiaHistorica } from "@/lib/farmacia/midia-historico";

export const runtime = "nodejs";
const headersPrivados = { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin" };

export async function POST(request: Request, contexto: { params: Promise<{ id: string }> }) {
  const acesso = await administradorHttp("operador");
  if (acesso.erro || !origemHttpPermitida(request)) {
    return Response.json({ erro: "Acesso não autorizado." }, { status: acesso.erro ?? 403, headers: headersPrivados });
  }
  try {
    const { id } = await contexto.params;
    const imagem = await recuperarMidiaHistorica(db(), acesso.sessao, id, { tiposPermitidos: ["image", "sticker"] });
    const texto = await lerTextoDaImagem(imagem, request.signal);
    return Response.json({ texto }, { headers: headersPrivados });
  } catch (erro) {
    const mensagem = erro instanceof ErroDeNegocio ? erro.message : "Não foi possível ler o texto desta imagem.";
    return Response.json({ erro: mensagem }, { status: 422, headers: headersPrivados });
  }
}
