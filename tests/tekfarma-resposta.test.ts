import test from "node:test";
import assert from "node:assert/strict";
import { responderDisponibilidadeTekFarma } from "../src/lib/farmacia/tekfarma/resposta";

test("descreve a apresentação disponível em um único balão", () => {
  assert.deepEqual(responderDisponibilidadeTekFarma(["  DIPIRONA   500MG ENV  10CP  "]), [
    "Opa, temos Dipirona 500 mg, envelope com 10 comprimidos disponível.",
  ]);
});

test("lista as apresentações disponíveis, preservando concentrações, embalagem e fabricante", () => {
  assert.deepEqual(responderDisponibilidadeTekFarma(["DIPIRONA 50MG/ML LIQ 100ML", "DIPIRONA SOD 500 MG 24X10 CPR EMS"]), [
    "Opa, temos essas opções disponíveis:",
    "1. Dipirona 50 mg/mL, líquida de 100 mL\n2. Dipirona sódica 500 mg 24 × 10 comprimidos EMS",
    "Qual dessas opções você prefere? Pode responder com um número ou o nome do produto.",
  ]);
});

test("preserva a precisão dos valores e não completa descrições ausentes", () => {
  assert.deepEqual(responderDisponibilidadeTekFarma(["", "   "]), []);
  assert.deepEqual(responderDisponibilidadeTekFarma(["PRODUTO XR 0,50MG CX 1CP", "Produto XR 0,50 mg CX 1CP"]), [
    "Opa, temos Produto XR 0,50 mg, caixa com 1 comprimido disponível.",
  ]);
});

test("informa outras apresentações junto à lista", () => {
  const partes = responderDisponibilidadeTekFarma(["DIPIRONA 500MG"], true);
  assert.equal(partes.length, 3);
  assert.match(partes[1], /Há outras apresentações disponíveis\.$/);
});

test("apresenta em linguagem natural a abreviação de gotas nasais do TekFarma", () => {
  assert.deepEqual(responderDisponibilidadeTekFarma(["NEOSORO 0,5MG/ML GTS NAS 30ML"]), [
    "Opa, temos Neosoro 0,5 mg/mL, gotas nasais de 30 mL disponível.",
  ]);
});
