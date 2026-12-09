import { z } from "zod";

const horarioRegular = { abertura: 7, fechamento: 22 };
const horarioReduzido = { abertura: 8, fechamento: 20 };
const relogioBrasilia = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
});
const feriadosFixos = new Set(["01-01", "04-21", "05-01", "09-07", "10-12", "11-02", "11-15", "11-20", "12-25"]);
const dataIsoSchema = z.iso.date();

export const FAIXAS_ATENDIMENTO_FARMACIA =
  `• Segunda a sábado: das ${horarioRegular.abertura}h às ${horarioRegular.fechamento}h.\n` +
  `• Domingos e feriados: das ${horarioReduzido.abertura}h às ${horarioReduzido.fechamento}h.`;

function sextaDaPaixao(ano: number) {
  // Calcula a Páscoa gregoriana pelo algoritmo de Meeus, Jones e Butcher.
  const cicloLunar = ano % 19;
  const seculo = Math.floor(ano / 100);
  const anoNoSeculo = ano % 100;
  const ajusteLunar = Math.floor((seculo - Math.floor((seculo + 8) / 25) + 1) / 3);
  const epacta = (19 * cicloLunar + seculo - Math.floor(seculo / 4) - ajusteLunar + 15) % 30;
  const ajusteSemanal = (32 + 2 * (seculo % 4) + 2 * Math.floor(anoNoSeculo / 4) - epacta - (anoNoSeculo % 4)) % 7;
  const excecao = Math.floor((cicloLunar + 11 * epacta + 22 * ajusteSemanal) / 451);
  const indice = epacta + ajusteSemanal - 7 * excecao + 114;
  const pascoa = new Date(Date.UTC(ano, Math.floor(indice / 31) - 1, (indice % 31) + 1));
  pascoa.setUTCDate(pascoa.getUTCDate() - 2);
  return pascoa.toISOString().slice(0, 10);
}

function datasLocais(valor: string) {
  return new Set(valor.split(",").map(data => data.trim()).filter(data =>
    dataIsoSchema.safeParse(data.length === 5 ? `2000-${data}` : data).success));
}

function horarioDoDia(diaCivil: Date, locais: ReadonlySet<string>) {
  const data = diaCivil.toISOString().slice(0, 10);
  const mesDia = data.slice(5);
  const reduzido = diaCivil.getUTCDay() === 0 || feriadosFixos.has(mesDia) || locais.has(data) || locais.has(mesDia)
    || data === sextaDaPaixao(diaCivil.getUTCFullYear());
  return reduzido ? horarioReduzido : horarioRegular;
}

export function avisoFarmaciaFechada(agora: Date, feriadosLocais = process.env.FARMACIA_FERIADOS_LOCAIS ?? ""): string | undefined {
  const partes = relogioBrasilia.formatToParts(agora);
  const parte = (tipo: string) => partes.find(p => p.type === tipo)?.value;
  // UTC só representa a data civil já convertida para Brasília e permite avançar um dia.
  const diaCivil = new Date(`${parte("year")}-${parte("month")}-${parte("day")}T00:00:00Z`);
  const hora = Number(parte("hour"));
  const locais = datasLocais(feriadosLocais);
  const hoje = horarioDoDia(diaCivil, locais);
  if (hora >= hoje.abertura && hora < hoje.fechamento) return;

  const amanha = hora >= hoje.fechamento;
  if (amanha) diaCivil.setUTCDate(diaCivil.getUTCDate() + 1);
  const { abertura } = amanha ? horarioDoDia(diaCivil, locais) : hoje;
  return `Olá! Aqui é a Débora. A farmácia está fechada no momento. Abrimos ${amanha ? "amanhã" : "hoje"} às ${abertura}h.`;
}
