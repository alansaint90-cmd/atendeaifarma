"use server";

import { revalidatePath } from "next/cache";
import { executar } from "../acao";
import { exigirPermissao } from "../auth/permissoes";
import { exigirSessao } from "../auth/sessao";
import { db } from "../db/client";
import { alterarAndamentoSolicitacao as alterarAndamento, listarSolicitacoesCompra as listarSolicitacoes } from "../farmacia/compra-assistida/pedidos";

export async function listarSolicitacoesCompra(entrada: unknown) {
  return executar(async () => {
    const sessao = await exigirSessao();
    await exigirPermissao(sessao, "operador");
    return listarSolicitacoes(db(), sessao, entrada);
  });
}

export async function alterarAndamentoSolicitacao(entrada: unknown) {
  return executar(async () => {
    const sessao = await exigirSessao();
    await exigirPermissao(sessao, "operador");
    const pedido = await alterarAndamento(db(), sessao, entrada);
    revalidatePath("/");
    return pedido;
  });
}
