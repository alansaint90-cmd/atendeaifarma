"use server";

import { z } from "zod";
import { executar } from "../acao";
import { exigirPermissao } from "../auth/permissoes";
import { exigirSessao } from "../auth/sessao";
import { db } from "../db/client";
import { abrirEstoqueTekFarma, criarFontesEstoqueTekFarma } from "../farmacia/tekfarma/painel";

const entradaConsulta = z.strictObject({ atualizar: z.boolean() });

export async function carregarEstoqueTekFarma(entrada: unknown) {
  return executar(async () => {
    const sessao = await exigirSessao();
    await exigirPermissao(sessao, "operador");
    const { atualizar } = entradaConsulta.parse(entrada);
    return abrirEstoqueTekFarma(atualizar, criarFontesEstoqueTekFarma(db(), sessao));
  });
}
