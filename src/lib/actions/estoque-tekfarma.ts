"use server";

import { z } from "zod";
import { executar } from "../acao";
import { exigirPermissao } from "../auth/permissoes";
import { exigirSessao } from "../auth/sessao";
import { db } from "../db/client";
import { iniciarLeituraTekFarma, lerCopiaTekFarma, salvarCopiaTekFarma } from "../farmacia/tekfarma/copia";
import { consultarEstoqueCompletoTekFarma } from "../farmacia/tekfarma/estoque";
import { abrirEstoqueTekFarma } from "../farmacia/tekfarma/painel";

const entradaConsulta = z.strictObject({ atualizar: z.boolean() });

export async function carregarEstoqueTekFarma(entrada: unknown) {
  return executar(async () => {
    const sessao = await exigirSessao();
    await exigirPermissao(sessao, "operador");
    const { atualizar } = entradaConsulta.parse(entrada);
    const banco = db();
    return abrirEstoqueTekFarma(atualizar, {
      iniciar: () => iniciarLeituraTekFarma(banco, sessao),
      consultar: consultarEstoqueCompletoTekFarma,
      ler: () => lerCopiaTekFarma(banco, sessao),
      salvar: copia => salvarCopiaTekFarma(banco, sessao, copia),
    });
  });
}
