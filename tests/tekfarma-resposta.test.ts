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
    "Opa, temos estas opções disponíveis:\n1. Dipirona 50 mg/mL, líquida de 100 mL\n2. Dipirona sódica 500 mg 24 × 10 comprimidos EMS",
  ]);
});

test("preserva a precisão dos valores e não completa descrições ausentes", () => {
  assert.deepEqual(responderDisponibilidadeTekFarma(["", "   "]), []);
  assert.deepEqual(responderDisponibilidadeTekFarma(["PRODUTO XR 0,50MG CX 1CP", "Produto XR 0,50 mg CX 1CP"]), [
    "Opa, temos Produto XR 0,50 mg, caixa com 1 comprimido disponível.",
  ]);
});

test("informa outras apresentações no balão da oferta", () => {
  const partes = responderDisponibilidadeTekFarma(["DIPIRONA 500MG"], true);
  assert.equal(partes.length, 1);
  assert.match(partes[0], /Há outras apresentações disponíveis\.$/);
});

test("apresenta em linguagem natural a abreviação de gotas nasais do TekFarma", () => {
  assert.deepEqual(responderDisponibilidadeTekFarma(["NEOSORO 0,5MG/ML GTS NAS 30ML"]), [
    "Opa, temos Neosoro 0,5 mg/mL, gotas nasais de 30 mL disponível.",
  ]);
});
