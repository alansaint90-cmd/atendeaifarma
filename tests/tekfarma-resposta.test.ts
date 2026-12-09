import test from "node:test";
import assert from "node:assert/strict";
import { responderDisponibilidadeTekFarma } from "../src/lib/farmacia/tekfarma/resposta";

test("descreve a apresentação disponível e pergunta sobre o pedido em outro balão", () => {
  assert.deepEqual(responderDisponibilidadeTekFarma(["  DIPIRONA   500MG ENV  10CP  "]), [
    "Opa, temos Dipirona 500 mg, envelope com 10 comprimidos disponível.",
    "É só isso mesmo ou gostaria de algo mais?",
  ]);
});

test("lista as apresentações disponíveis, preservando concentrações, embalagem e fabricante", () => {
  assert.deepEqual(responderDisponibilidadeTekFarma(["DIPIRONA 50MG/ML LIQ 100ML", "DIPIRONA SOD 500 MG 24X10 CPR EMS"]), [
    "Opa, temos estas opções disponíveis:\n1. Dipirona 50 mg/mL, líquida de 100 mL\n2. Dipirona sódica 500 mg 24 × 10 comprimidos EMS",
    "É só isso mesmo ou gostaria de algo mais?",
  ]);
});

test("preserva a precisão dos valores e não completa descrições ausentes", () => {
  assert.deepEqual(responderDisponibilidadeTekFarma(["", "   "]), []);
  assert.deepEqual(responderDisponibilidadeTekFarma(["PRODUTO XR 0,50MG CX 1CP", "Produto XR 0,50 mg CX 1CP"]), [
    "Opa, temos Produto XR 0,50 mg, caixa com 1 comprimido disponível.",
    "É só isso mesmo ou gostaria de algo mais?",
  ]);
});

test("informa outras apresentações no balão da oferta, sem juntar o convite", () => {
  const [oferta, convite] = responderDisponibilidadeTekFarma(["DIPIRONA 500MG"], true);
  assert.match(oferta, /Há outras apresentações disponíveis\.$/);
  assert.equal(convite, "É só isso mesmo ou gostaria de algo mais?");
});

test("apresenta em linguagem natural a abreviação de gotas nasais do TekFarma", () => {
  assert.deepEqual(responderDisponibilidadeTekFarma(["NEOSORO 0,5MG/ML GTS NAS 30ML"]), [
    "Opa, temos Neosoro 0,5 mg/mL, gotas nasais de 30 mL disponível.",
    "É só isso mesmo ou gostaria de algo mais?",
  ]);
});
