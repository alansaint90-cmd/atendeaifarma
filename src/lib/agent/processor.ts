import type { AgentConfig } from "./config";
import type { IncomingMessage } from "./message";
import { digest } from "./message";
import { avisoTransferenciaHumana, ProviderError, continuidadeEstoqueSchema, detalhesConsultaEstoqueSchema, termosAdicionaisEstoqueSchema, type ContinuidadeEstoque, type DetalhesConsultaEstoque, type MotivoTransferencia, type Turn, type RespostaGerada } from "./providers";
import { extrairNomeInformado, instrucoesComNome, respostaComNome, personaDoAgente, mesmoNome, removerRotuloDaPersona } from "./nome";
import { deveConsultarAgenda } from "../consultas/intencao";
import { mensagensDaConsulta } from "../consultas/fluxo";
import { z } from "zod";
import { estoqueAposEnvioIncerto, processarConsultaEstoque, type EstadoConsultaEstoque } from "./consulta-estoque";

export interface DeliveryState { status: "gerando" | "gerada" | "enviando" | "enviada" | "incerta" | "falhou" | "agrupada"; attempts: number; reply?: string; partes?: string[]; providerIds?: string[]; transcript?: string; code?: string; configHash?: string; providerId?: string; transferencia?: boolean; foraEscopo?: true; encaminharPreco?: true; falhaAtendimento?: true; foraDoHorario?: true; consulta?: boolean; estoque?: EstadoConsultaEstoque; encaminharEntrega?: true; confirmarEncaminhamento?: true; acompanharOferta?: true; ofertaConfirmadaEm?: number; cotacao?: true }
export interface ProcessingPort {
  read(): Promise<DeliveryState | null>;
  write(state: DeliveryState): Promise<void>;
  history(): Promise<Turn[]>;
  contactName?(): Promise<string | null>;
  rememberName?(name: string): Promise<void>;
  complete(state: DeliveryState, turns: Turn[]): Promise<void>;
  enabled(): Promise<boolean>;
  transcribe?(config: AgentConfig, message: IncomingMessage): Promise<string>;
  transferir?(destino: string, motivo?: MotivoTransferencia): Promise<void | false>;
  consultarEstoque?(termo: string, continuidade?: ContinuidadeEstoque, termosAdicionais?: string[], detalhes?: DetalhesConsultaEstoque): Promise<RespostaGerada>;
  agora?(): number;
  avisoForaDoHorario?(): string | undefined;
  cadastroConsulta?(texto: string, iniciar: boolean): Promise<string | null>;
  receberMidia?(): Promise<RespostaGerada | null>;
  generate(config: AgentConfig, history: Turn[], text: string): Promise<RespostaGerada>;
  send(config: AgentConfig, number: string, text: string): Promise<string>;
  registrarParte?(id: string, texto?: string, encaminharEntrega?: true): Promise<void>;
}

async function finalizarEncaminhamento(port:ProcessingPort,message:IncomingMessage,state:DeliveryState,revisao:string) {
  if(!state.providerId||!state.reply||!port.registrarParte)throw new ProviderError("encaminhamento_entrega_indisponivel");
  await port.registrarParte(state.providerId,state.partes?.at(-1)??state.reply,true);
  await port.complete({...state,status:"enviada",confirmarEncaminhamento:undefined},[
    {role:"user",content:state.transcript??message.text,revisao},{role:"assistant",content:state.reply,revisao},
  ]);
  return "enviada";
}

function motivoDoEncaminhamento(state: DeliveryState): MotivoTransferencia | undefined {
  if (state.encaminharPreco) return "consulta_preco";
  if (state.foraEscopo) return "fora_escopo";
  if (state.falhaAtendimento || state.encaminharEntrega) return "falha_atendimento";
}

function transferenciaAposFalha(port: ProcessingPort, code?: string) {
  return Boolean(port.transferir && code !== "transferencia_indisponivel" && code !== "encaminhamento_entrega_indisponivel");
}

export async function processMessage(message: IncomingMessage, config: AgentConfig, port: ProcessingPort): Promise<string> {
  let state = await port.read();
  const revisao = digest(config.AI_SYSTEM_PROMPT);
  const destinoHumano = config.atendimento?.destination || "Suporte";
  // O envio já foi aceito. Retome só o registro e a pausa, mesmo após uma falha entre os dois bancos.
  if(state?.confirmarEncaminhamento)return finalizarEncaminhamento(port,message,state,revisao);
  // Não repetir um envio cujo resultado se perdeu durante queda ou timeout.
  if (state?.status === "enviando") {
    state = { ...state, status: "incerta", code: "envio_interrompido", estoque: estoqueAposEnvioIncerto(state.estoque) };
    await port.write(state);
  }
  if (state?.status === "incerta" && state.estoque?.motivo && state.estoque.etapa === "transferir")
    return processarConsultaEstoque(message, config, port, state);
  if (state?.status === "incerta" && !state.estoque && (state.transferencia || state.encaminharEntrega) && await port.enabled())
    await port.transferir?.(destinoHumano, motivoDoEncaminhamento(state));
  if (state?.status === "enviada" || state?.status === "incerta" || state?.status === "falhou" || state?.status === "agrupada") return state.status;
  if (!await port.enabled()) return "pausada";
  const configHash = digest(JSON.stringify(config));
  if (state?.configHash !== configHash) {
    if (state?.providerIds?.length) {
      await port.write({ ...state, status: "falhou", code: "configuracao_alterada_entre_partes" }); return "falhou";
    }
    state = null;
  }
  if ((state?.attempts ?? 0) >= 3 && !state?.reply) {
    if (!transferenciaAposFalha(port, state?.code)) {
      await port.write({ ...state!, status: "falhou", code: "limite_tentativas" });
      return "falhou";
    }
    state = { ...state!, status: "gerada", reply: avisoTransferenciaHumana, falhaAtendimento: true, transferencia: true };
    await port.write(state);
  }
  // Recalcule somente avisos ainda não enviados, pois a loja pode ter reaberto durante a espera.
  const aviso = (!state?.reply || state.foraDoHorario) ? port.avisoForaDoHorario?.() : undefined;
  if (state?.foraDoHorario && !aviso) state = null;
  if (aviso && state?.reply !== aviso) {
    state = { status: "gerada", attempts: (state?.attempts ?? 0) + 1, configHash, reply: aviso, partes: [aviso], foraDoHorario: true };
    await port.write(state);
  }
  if (!state?.reply) {
    const attempts = (state?.attempts ?? 0) + 1;
    let transcript = state?.transcript;
    await port.write({ status: "gerando", attempts, configHash, transcript });
    let reply: string;
    let codigoFalha: string | undefined;
    let transferencia = false;
    let foraEscopo: true | undefined;
    let encaminharPreco: true | undefined;
    let falhaAtendimento: true | undefined;
    let consulta = false;
    let encaminharEntrega: true | undefined;
    let acompanharOferta: true | undefined;
    let cotacao: true | undefined;
    let partes: string[] | undefined;
    try {
      if (message.audio && !transcript) {
        if (!port.transcribe) throw new ProviderError("audio_transcricao_indisponivel");
        const candidate = (await port.transcribe(config, message)).trim();
        if (!candidate || candidate.length > 12000) throw new ProviderError("audio_transcricao_invalida");
        transcript = candidate;
        await port.write({ status: "gerando", attempts, configHash, transcript });
        if (!await port.enabled()) return "pausada";
      }
      const historico = await port.history();
      const persona = personaDoAgente(config.AI_SYSTEM_PROMPT);
      const candidato = extrairNomeInformado(transcript ?? message.text, historico);
      const apresentacaoExplicita = extrairNomeInformado(transcript ?? message.text, []);
      const informado = mesmoNome(candidato, persona) && !apresentacaoExplicita ? null : candidato;
      const salvo = await port.contactName?.() ?? null;
      const confirmadoNoHistorico = historico.some(turno => turno.role === "user" && mesmoNome(extrairNomeInformado(turno.content, []), salvo));
      const nome = informado ?? (mesmoNome(salvo, persona) && !confirmadoNoHistorico ? null : salvo);
      if (informado && port.rememberName) await port.rememberName(informado);
      const instrucoes = `${instrucoesComNome(config.AI_SYSTEM_PROMPT, nome, historico.length === 0, config.perguntarNome !== false)}\nNão use o nome da assistente como rótulo ou prefixo das mensagens. Preserve a apresentação natural no início da conversa.`;
      // Preservar o histórico armazenado, mas não ensinar novamente uma persona ou roteiro antigo.
      const contextoAtual = persona ? historico.filter(turno => turno.role === "user" || turno.revisao === revisao) : historico;
      const saudacao = /^(?:oi+|ol[aá]+|bom dia|boa tarde|boa noite)[\s!.😊👋]*$/iu.test((transcript ?? message.text).trim());
      if (!nome && !historico.length && !message.midia && saudacao && config.openingMessages?.length) partes = config.openingMessages;
      let cadastro = config.agendaConsultas && port.cadastroConsulta ? await port.cadastroConsulta(transcript ?? message.text, false) : null;
      if (!cadastro && config.agendaConsultas && port.cadastroConsulta && deveConsultarAgenda(transcript ?? message.text, historico)) {
        cadastro = await port.cadastroConsulta(transcript ?? message.text, true);
      }
      const midia = message.midia ? await port.receberMidia?.() : null;
      if (message.midia && !midia && !config.atendimento?.transferMedia) return "ignorada";
      const gerada = cadastro ?? midia ?? (partes ? partes.join("\n\n") : message.midia && config.atendimento?.transferMedia ? { transferir: true as const }
        : await port.generate({ ...config, AI_SYSTEM_PROMPT: instrucoes }, contextoAtual, transcript ?? message.text));
      if (typeof gerada !== "string" && "consultarEstoque" in gerada) {
        const termo = z.string().trim().min(2).max(120).parse(gerada.consultarEstoque);
        const termosAdicionais = gerada.termosAdicionais ? termosAdicionaisEstoqueSchema.parse(gerada.termosAdicionais) : undefined;
        const detalhes = gerada.detalhes ? detalhesConsultaEstoqueSchema.parse(gerada.detalhes) : undefined;
        const continuidade = gerada.continuidade ? continuidadeEstoqueSchema.parse(gerada.continuidade) : undefined;
        if (!port.consultarEstoque || !port.transferir) throw new ProviderError("consulta_estoque_indisponivel");
        const inicial: DeliveryState = { status: "gerada", attempts, configHash, transcript,
          reply: continuidade ? "Consultando…" : "Um momento, vou consultar o estoque.",
          estoque: { termo, etapa: continuidade ? "consultando" : "aviso", prazo: continuidade ? 0 : undefined, continuidade, termosAdicionais, detalhes } };
        await port.write(inicial);
        return processarConsultaEstoque(message, config, port, inicial);
      }
      if (cadastro) { consulta = true; partes = undefined; reply = cadastro; }
      else if (typeof gerada !== "string" && "foraEscopo" in gerada) {
        if (!port.transferir) throw new ProviderError("transferencia_indisponivel");
        foraEscopo = true;
        transferencia = true;
        const aviso = "Aguarde um momento, estou transferindo o seu atendimento.";
        partes = gerada.recepcao ? [gerada.recepcao, aviso] : [aviso];
        reply = partes.join("\n\n");
      }
      else if (typeof gerada !== "string" && ("encaminharPreco" in gerada || "falhaAtendimento" in gerada)) {
        if (!port.transferir) throw new ProviderError("transferencia_indisponivel");
        if ("encaminharPreco" in gerada) {
          encaminharPreco = true;
          cotacao = true;
        } else falhaAtendimento = true;
        transferencia = true;
        reply = avisoTransferenciaHumana;
      }
      else if (typeof gerada !== "string" && "mensagens" in gerada) {
        partes = z.array(z.string().trim().min(1).max(6000)).min(1).max(3).parse(gerada.mensagens);
        acompanharOferta = gerada.acompanharOferta && !gerada.transferirEstoque ? true : undefined;
        cotacao = "cotacao" in gerada ? gerada.cotacao : undefined;
        if("encaminharEntrega" in gerada&&gerada.encaminharEntrega) {
          if(!port.registrarParte)throw new ProviderError("encaminhamento_entrega_indisponivel");
          encaminharEntrega=true;
        }
        reply = partes.join("\n\n");
      }
      else if (typeof gerada !== "string" && "agendar" in gerada) {
        if (!config.agendaConsultas || !port.cadastroConsulta) throw new ProviderError("agenda_indisponivel");
        const inicio = await port.cadastroConsulta(transcript ?? message.text, true);
        if (!inicio) throw new ProviderError("agenda_indisponivel");
        consulta = true; reply = inicio;
      } else if (typeof gerada !== "string") {
        const solicitada = "transferir" in gerada && gerada.solicitacaoHumana;
        if (!(solicitada || config.atendimento?.transferHuman || (message.midia && config.atendimento?.transferMedia)) || !port.transferir) throw new ProviderError("transferencia_indisponivel");
        transferencia = true;
        reply = solicitada ? avisoTransferenciaHumana : config.atendimento?.transferNotice.replace(/\[(?:NOME|NOME DO CLIENTE)\]|\{NOME\}/giu, nome?.split(" ")[0] ?? "").trim()
          || "Vou encaminhar seu atendimento para nossa equipe.";
      } else reply = partes ? gerada : removerRotuloDaPersona(respostaComNome(gerada, nome, config.perguntarNome !== false), persona);
      if (consulta) partes = mensagensDaConsulta(reply);
    }
    catch (error) {
      const code = error instanceof ProviderError ? error.code : "geracao_falhou";
      if (attempts < 3 || !transferenciaAposFalha(port, code)) {
        await port.write({ status: attempts >= 3 ? "falhou" : "gerando", attempts, code, configHash, transcript });
        return attempts >= 3 ? "falhou" : "repetir";
      }
      codigoFalha = code;
      reply = avisoTransferenciaHumana;
    }
    state = codigoFalha ? { status: "gerada", attempts, reply, code: codigoFalha, configHash, transcript, transferencia: true, falhaAtendimento: true }
      : { status: "gerada", attempts, reply, partes, configHash, transcript, transferencia, foraEscopo, encaminharPreco, falhaAtendimento, consulta, encaminharEntrega, acompanharOferta, cotacao };
    await port.write(state);
  }
  if (state.estoque) return processarConsultaEstoque(message, config, port, state);
  if (!await port.enabled()) return "pausada";
  if (!state.partes && !state.transferencia && /\[(?:NOME|NOME DO CLIENTE)\]|\{NOME\}/iu.test(state.reply!)) {
    state = { ...state, reply: respostaComNome(state.reply!, await port.contactName?.() ?? null, config.perguntarNome !== false) };
    await port.write(state);
  }
  const semRotulo = state.transferencia || state.partes || state.consulta ? state.reply! : removerRotuloDaPersona(state.reply!, personaDoAgente(config.AI_SYSTEM_PROMPT));
  if (semRotulo !== state.reply) {
    state = { ...state, reply: semRotulo };
    await port.write(state);
  }
  const partes = state.partes ?? [state.reply!];
  for (let indice = state.providerIds?.length ?? 0; indice < partes.length; indice++) {
    if (!await port.enabled()) return "pausada";
    await port.write({ ...state, status: "enviando" });
    // Reserva antes de cada saída; entrega incerta nunca é repetida.
    if (state.transferencia && indice === partes.length - 1) {
      const motivo = motivoDoEncaminhamento(state);
      if (await port.transferir!(destinoHumano, motivo) === false) {
        await port.write({ ...state, status: "falhou", code: `encaminhamento_${motivo ?? "humano"}_indisponivel` });
        return "falhou";
      }
    }
    try {
      state.providerId = await port.send(config, message.number, partes[indice]);
      if(!state.encaminharEntrega||indice<partes.length-1)await port.registrarParte?.(state.providerId, partes[indice]);
    } catch (error) {
      await port.write({ ...state, status: "incerta", code: error instanceof ProviderError ? error.code : "envio_incerto" });
      if ((state.encaminharEntrega || state.foraEscopo && indice < partes.length - 1) && await port.enabled())
        await port.transferir?.(destinoHumano, motivoDoEncaminhamento(state));
      return "incerta";
    }
    state = { ...state, providerIds: [...(state.providerIds ?? []), state.providerId!] };
    if(state.encaminharEntrega&&indice===partes.length-1) {
      state={...state,status:"gerada",confirmarEncaminhamento:true};
      await port.write(state);
      return finalizarEncaminhamento(port,message,state,revisao);
    }
    if (indice < partes.length - 1) await port.write({ ...state, status: "gerada" });
    else if (state.acompanharOferta) state = { ...state, ofertaConfirmadaEm: (port.agora ?? Date.now)() };
  }
  if (state.foraDoHorario) {
    // A saída já foi registrada no painel. Preserve o contexto comercial do modelo.
    await port.write({ ...state, status: "enviada" });
    return "enviada";
  }
  // Estado e histórico são confirmados juntos. Se falhar, permanece "enviando".
  await port.complete({ ...state, status: "enviada" }, [
    { role: "user", content: state.transcript ?? message.text, revisao }, { role: "assistant", content: state.reply!, revisao, ...(state.cotacao && { cotacao: true }) },
  ]);
  return "enviada";
}
