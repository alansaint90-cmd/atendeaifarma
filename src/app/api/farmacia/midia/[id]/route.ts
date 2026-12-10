import { administradorHttp } from "@/lib/auth/acesso-http";
import { db } from "@/lib/db/client";
import { recuperarMidiaHistorica } from "@/lib/farmacia/midia-historico";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const headersPrivados = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
};

function intervaloSolicitado(valor: string, tamanho: number) {
  const partes = /^bytes=(\d*)-(\d*)$/.exec(valor);
  if (!partes || (!partes[1] && !partes[2])) return null;
  const primeiro = partes[1] ? Number(partes[1]) : null;
  const ultimo = partes[2] ? Number(partes[2]) : null;
  if ((primeiro !== null && !Number.isSafeInteger(primeiro)) || (ultimo !== null && !Number.isSafeInteger(ultimo))) return null;
  const inicio = primeiro ?? Math.max(0, tamanho - (ultimo ?? 0));
  const fim = primeiro === null || ultimo === null ? tamanho - 1 : Math.min(tamanho - 1, ultimo);
  return inicio < tamanho && fim >= inicio ? { inicio, fim } : null;
}

export async function GET(request: Request, contexto: { params: Promise<{ id: string }> }) {
  const acesso = await administradorHttp("operador");
  if (acesso.erro) return Response.json({ erro: "Acesso não autorizado." }, { status: acesso.erro, headers: headersPrivados });
  try {
    const { id } = await contexto.params;
    const { bytes, extensao, mime, tipo } = await recuperarMidiaHistorica(db(), acesso.sessao, id);
    const total = bytes.byteLength;
    const headers: Record<string, string> = { ...headersPrivados, "Content-Type": mime };
    if (tipo === "document") headers["Content-Disposition"] = `attachment; filename="arquivo.${extensao}"`;
    if (tipo === "video") {
      headers["Accept-Ranges"] = "bytes";
      const range = request.headers.get("range");
      if (range) {
        const intervalo = intervaloSolicitado(range, total);
        if (!intervalo) return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${total}` } });
        const { inicio, fim } = intervalo;
        return new Response(bytes.slice(inicio, fim + 1), {
          status: 206, headers: { ...headers, "Content-Range": `bytes ${inicio}-${fim}/${total}`, "Content-Length": String(fim - inicio + 1) },
        });
      }
    }
    return new Response(bytes, { headers: { ...headers, "Content-Length": String(total) } });
  } catch {
    return Response.json({ erro: "Mídia indisponível. Atualize a conversa e tente novamente." }, { status: 404, headers: headersPrivados });
  }
}
