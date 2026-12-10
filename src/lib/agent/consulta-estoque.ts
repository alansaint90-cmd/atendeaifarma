import { z } from "zod";
import type { AgentConfig } from "./config";
import type { IncomingMessage } from "./message";
import { digest } from "./message";
import type { DeliveryState, ProcessingPort } from "./processor";
import { avisoTransferenciaHumana, ProviderError, type ContinuidadeEstoque, type DetalhesConsultaEstoque, type RespostaConsultaEstoque } from "./providers";

export interface EstadoConsultaEstoque {
  termo: string;
  termosAdicionais?: string[];
  detalhes?: DetalhesConsultaEstoque;
  etapa: "aviso" | "consultando" | "consultar" | "resposta" | "transferir" | "concluida";
  prazo?: number;
  continuidade?: ContinuidadeEstoque;
  motivo?: Exclude<RespostaConsultaEstoque, string>["motivoEstoque"];
}
export const esperaConsultaEstoque = 15000;
const aviso = "Um momento, vou consultar o estoque.";
const consultando = "Consultando…";
const saldoIndicativoTekFarmaLegado = /^O sistema da farmácia indica saldo para .+\. Nossa equipe vai conferir a disponibilidade para você\.$/u;
export const avisoIndisponibilidade = "No momento não temos esse produto disponível.";
export const perguntaOutroProduto = "Gostaria de consultar outro produto?";
export const perguntaOutraOpcao = "Gostaria de consultar outra opção?";

export function convidouOutraConsulta(resposta?: string) {
  return resposta?.endsWith(perguntaOutraOpcao) || resposta?.endsWith(perguntaOutroProduto);
}

export function mensagensDeFaltaConfirmada(termo?: string) {
  const nome = termo?.normalize("NFC").trim() ?? "";
  const seguro = /^[\p{L}][\p{L}\p{M}\p{N} ,./'’+-]{0,62}[\p{L}\p{M}\p{N}]$/u.test(nome);
  const exibido = seguro ? nome.replace(/^\p{Ll}/u, inicial => inicial.toLocaleUpperCase("pt-BR")) : "esse produto";
  return [`Infelizmente não temos ${exibido}.`, perguntaOutraOpcao];
}

export function estoqueAposEnvioIncerto(estoque: EstadoConsultaEstoque | undefined): EstadoConsultaEstoque | undefined {
  return estoque?.motivo && estoque.etapa === "resposta" ? { ...estoque, etapa: "transferir" } : estoque;
}

/** Cada saída e prazo ficam no checkpoint Redis; nenhuma espera mantém a lease ocupada. */
export async function processarConsultaEstoque(message: IncomingMessage, config: AgentConfig, port: ProcessingPort, inicial: DeliveryState): Promise<string> {
  let estado = inicial;
  const prefixo = estado.estoque!.continuidade ? [consultando] : [aviso, consultando];
  const agora = port.agora ?? Date.now;
  const salvar = async (proximo: DeliveryState) => { await port.write(proximo); estado = proximo; };
  const quantidadeDePartesConfirmadas = () => Math.max(0, (estado.providerIds?.length ?? prefixo.length) - prefixo.length);
  const enviar = async (texto: string): Promise<string | null> => {
    if (!await port.enabled()) return "pausada";
    await salvar({ ...estado, status: "enviando" });
    try {
      const id = await port.send(config, message.number, texto);
      await port.registrarParte?.(id, texto);
      // Só o chamador confirma a próxima etapa, junto com o ID desta saída.
      estado = { ...estado, providerId: id, providerIds: [...(estado.providerIds ?? []), id] };
      return null;
    } catch (erro) {
      await salvar({ ...estado, status: "incerta", code: erro instanceof ProviderError ? erro.code : "envio_incerto",
        estoque: estoqueAposEnvioIncerto(estado.estoque) });
      return "incerta";
    }
  };
  if (!await port.enabled()) return "pausada";
  if (estado.estoque!.etapa === "aviso") {
    const resultado = await enviar(aviso);
    if (resultado) return resultado;
    await salvar({ ...estado, status: "gerada", estoque: { ...estado.estoque!, etapa: "consultando", prazo: agora() + esperaConsultaEstoque } });
    return "aguardando_estoque";
  }
  if (estado.estoque!.etapa === "consultando") {
    if (agora() < estado.estoque!.prazo!) return "aguardando_estoque";
    const resultado = await enviar(consultando);
    if (resultado) return resultado;
    await salvar({ ...estado, status: "gerada", estoque: { ...estado.estoque!, etapa: "consultar" } });
  }
  if (estado.estoque!.etapa === "consultar") {
    if (!await port.enabled()) return "pausada";
    let partes: string[];
    let transferencia = false;
    let acompanharOferta: true | undefined;
    let motivo: EstadoConsultaEstoque["motivo"];
    try {
      const { termo, continuidade, termosAdicionais, detalhes } = estado.estoque!;
      const resposta = await port.consultarEstoque!(termo, continuidade, termosAdicionais, detalhes);
      if (typeof resposta === "string") partes = z.array(z.string().trim().min(1).max(6000)).parse([resposta]);
      else if ("mensagens" in resposta) {
        transferencia = resposta.transferirEstoque === true;
        acompanharOferta = resposta.acompanharOferta && !transferencia ? true : undefined;
        motivo = transferencia ? resposta.motivoEstoque : undefined;
        partes = transferencia && !motivo ? [] : z.array(z.string().trim().min(1).max(6000))
          .min(motivo ? 0 : 1).max(3).parse(resposta.mensagens);
      } else throw new ProviderError("consulta_estoque_resposta_invalida");
    } catch { partes = [avisoTransferenciaHumana]; transferencia = true; motivo = "falha_atendimento"; acompanharOferta = undefined; }
    await salvar({ ...estado, status: "gerada", partes, transferencia, acompanharOferta,
      reply: [...prefixo, ...partes].join("\n\n"), estoque: { ...estado.estoque!, etapa: "resposta", motivo } });
  }
  if (estado.estoque!.etapa === "resposta" && estado.transferencia) {
    const partes = estado.partes ?? [];
    const saldoLegadoPendente = estado.estoque!.motivo === "estoque_tekfarma" && partes.length === 1
      && quantidadeDePartesConfirmadas() === 0 && saldoIndicativoTekFarmaLegado.test(partes[0]);
    if (!estado.estoque!.motivo || saldoLegadoPendente) {
      // Descarta o aviso legado pendente, preservando os balões confirmados.
      const confirmadas = partes.slice(0, quantidadeDePartesConfirmadas());
      await salvar({ ...estado, partes: confirmadas, reply: [...prefixo, ...confirmadas].join("\n\n"),
        estoque: { ...estado.estoque!, etapa: "transferir" } });
    }
  }
  if (estado.estoque!.etapa === "resposta") {
    // Um checkpoint anterior pode ter guardado um convite citando outro medicamento.
    const enviadas = quantidadeDePartesConfirmadas();
    if (enviadas < 2 && estado.partes?.[0] === avisoIndisponibilidade && estado.partes[1] !== perguntaOutroProduto) {
      const partes = [avisoIndisponibilidade, perguntaOutroProduto];
      await salvar({ ...estado, partes, reply: [...prefixo, ...partes].join("\n\n") });
    }
    for (let indice = enviadas; indice < estado.partes!.length; indice++) {
      const resultado = await enviar(estado.partes![indice]);
      if (resultado === "incerta" && estado.estoque!.motivo) break;
      if (resultado) return resultado;
      if (estado.acompanharOferta && indice === estado.partes!.length - 1) estado = { ...estado, ofertaConfirmadaEm: agora() };
      await salvar({ ...estado, status: "gerada", estoque: { ...estado.estoque!, etapa: "resposta" } });
    }
    if (estado.transferencia && estado.estoque!.etapa === "resposta")
      await salvar({ ...estado, estoque: { ...estado.estoque!, etapa: "transferir" } });
  }
  if (estado.estoque!.etapa === "transferir") {
    if (!await port.enabled()) return "pausada";
    // Sem aviso de transferência ao cliente. O servidor sinaliza a fila humana e pausa a IA.
    if (await port.transferir!(config.atendimento?.destination || "Suporte", estado.estoque!.motivo ?? "estoque_indisponivel") === false) {
      await salvar({ ...estado, status: "falhou", code: "encaminhamento_estoque_indisponivel" });
      return "falhou";
    }
  }
  const revisao = digest(config.AI_SYSTEM_PROMPT);
  const confirmadas = (estado.partes ?? []).slice(0, quantidadeDePartesConfirmadas());
  const final: DeliveryState = estado.status === "incerta"
    ? { ...estado, partes: confirmadas, reply: [...prefixo, ...confirmadas].join("\n\n"), estoque: { ...estado.estoque!, etapa: "concluida" } }
    : { ...estado, status: "enviada" };
  await port.complete(final, [
    { role: "user", content: estado.transcript ?? message.text, revisao },
    { role: "assistant", content: final.reply!, revisao,
      ...(final.status === "enviada" && final.acompanharOferta && final.estoque?.detalhes?.inclusoes && { inclusoes: final.estoque.detalhes.inclusoes }) },
  ]);
  return final.status;
}
