import { configurarAgente } from "../agent/config";
import { FAIXAS_ATENDIMENTO_FARMACIA } from "./horario-atendimento";

export const NOME_FARMACIA = "Farmácia WE";
export const SAUDACAO_FARMACIA = `Olá! Aqui é a Débora, da ${NOME_FARMACIA}. Como posso ajudar?`;
export const HORARIO_FARMACIA = `Horário de atendimento da ${NOME_FARMACIA}\n${FAIXAS_ATENDIMENTO_FARMACIA}`;

export function perguntouHorarioDaFarmacia(textoNormalizado: string) {
  const pergunta = textoNormalizado.replace(/^(?:(?:oi+|ola|bom dia|boa tarde|boa noite)[ ,.!:]+)+/u, "")
    .replace(/[, ]+por favor$/u, "");
  const horario = /^(?:qual(?: e)? (?:o )?|quais(?: sao)? (?:os )?|(?:me )?(?:diz|diga|informa|informe) (?:o )?)?(?:horarios?|expediente)(?: (?:de atendimento|de funcionamento|da farmacia|de voces|de abertura|de fechamento))?(?: (?:hoje|amanha|nos? (?:sabados?|domingos?|feriados?)))?$/u;
  const abertura = /^(?:(?:a|ate|de) )?que horas (?:(?:voces|a farmacia) )?(?:abrem?|fecham?|funcionam?|atendem?|ficam? abert[oa]s?)(?: (?:hoje|amanha))?$/u;
  const dia = /^(?:(?:voces|a farmacia) )?(?:abrem?|fecham?|funcionam?|atendem?) (?:hoje|amanha|(?:(?:no|nos|aos?) )?(?:sabados?|domingos?|feriados?))$/u;
  const aberto = /^(?:(?:voces|a farmacia) )?(?:(?:esta|estao|ta|tao) )?abert[oa]s?(?: (?:agora|hoje|ainda))?$/u;
  return horario.test(pergunta) || abertura.test(pergunta) || dia.test(pergunta) || aberto.test(pergunta);
}

/** Atendimento direto vale também para chatbots antigos, sem sobrescrever o prompt salvo. */
export function configurarAgenteFarmacia(...args: Parameters<typeof configurarAgente>) {
  const resultado = configurarAgente(...args);
  if (resultado.success) {
    resultado.data.agendaConsultas = false;
    resultado.data.perguntarNome = false;
    resultado.data.openingMessages = undefined;
    resultado.data.AI_SYSTEM_PROMPT += `\nA recepção desta farmácia se identifica como Débora. Atendimento comercial da ${NOME_FARMACIA}. Responda diretamente à solicitação; não pergunte o nome do cliente nem exija identificação para consultar produtos.`;
  }
  return resultado;
}
