import test from "node:test";
import assert from "node:assert/strict";
import { avisoFarmaciaFechada, FAIXAS_ATENDIMENTO_FARMACIA } from "../src/lib/farmacia/horario-atendimento";

const aviso = (data: string, locais = "") => avisoFarmaciaFechada(new Date(data), locais);

test("expediente usa o fuso de Brasília e inclui a abertura, mas exclui o fechamento", () => {
  assert.match(FAIXAS_ATENDIMENTO_FARMACIA, /Segunda a sábado: das 7h às 22h/);
  assert.match(FAIXAS_ATENDIMENTO_FARMACIA, /Domingos e feriados: das 8h às 20h/);
  assert.equal(aviso("2026-12-09T09:59:59Z"),
    "Olá! Aqui é a Débora. A farmácia está fechada no momento. Abrimos hoje às 7h.");
  assert.equal(aviso("2026-12-09T10:00:00Z"), undefined);
  assert.equal(aviso("2026-12-10T00:59:59Z"), undefined);
  assert.match(aviso("2026-12-10T01:00:00Z") ?? "", /Abrimos amanhã às 7h\.$/);
});

test("aviso troca o horário de abertura na passagem do sábado para domingo e do domingo para segunda", () => {
  assert.match(aviso("2026-12-12T22:00:00-03:00") ?? "", /amanhã às 8h/);
  assert.match(aviso("2026-12-13T07:59:59-03:00") ?? "", /hoje às 8h/);
  assert.equal(aviso("2026-12-13T08:00:00-03:00"), undefined);
  assert.equal(aviso("2026-12-13T19:59:59-03:00"), undefined);
  assert.match(aviso("2026-12-13T20:00:00-03:00") ?? "", /amanhã às 7h/);
});

test("considera feriados federais fixos, virada do ano e Sexta-feira da Paixão", () => {
  assert.match(aviso("2026-12-24T22:00:00-03:00") ?? "", /amanhã às 8h/);
  assert.match(aviso("2026-12-25T20:00:00-03:00") ?? "", /amanhã às 7h/);
  assert.match(aviso("2026-12-31T22:00:00-03:00") ?? "", /amanhã às 8h/);
  assert.match(aviso("2026-11-20T07:30:00-03:00") ?? "", /hoje às 8h/);
  assert.match(aviso("2026-04-02T22:00:00-03:00") ?? "", /amanhã às 8h/);
  assert.match(aviso("2027-03-26T20:30:00-03:00") ?? "", /amanhã às 7h/);
  assert.equal(aviso("2027-03-25T20:30:00-03:00"), undefined);
});

test("feriados locais aceitam datas pontuais e anuais e ignoram entradas inválidas", () => {
  const locais = " 07-02, 2026-12-10, inválido, 02-30, 2026-12-32 ";
  assert.match(aviso("2026-07-01T22:00:00-03:00", locais) ?? "", /amanhã às 8h/);
  assert.match(aviso("2027-07-02T07:00:00-03:00", locais) ?? "", /hoje às 8h/);
  assert.match(aviso("2026-12-10T07:00:00-03:00", locais) ?? "", /hoje às 8h/);
  assert.equal(aviso("2027-12-10T07:00:00-03:00", locais), undefined);
  assert.equal(aviso("2026-07-02T07:00:00-03:00"), undefined);
});
