import { limiteProdutosPorConsulta } from "../agent/providers";
import type { BancoSql } from "../db/porta";
import type { CompraAssistida } from "./compra-assistida/repositorio";
import { buscarProdutoComercial, responderPrecoProduto, responderTotalAssistido } from "./consulta-comercial";
import { listarPedidos } from "./consultas";
import type { IntencaoComercial } from "./intencao-comercial";
import type { ContextoFarmacia } from "./interpretar";
import type { consultarEstoqueTekFarma } from "./tekfarma/catalogo";
import { centavos, decimal } from "./validacao";

type IntencaoPreco = Extract<IntencaoComercial, { tipo: "consultar_preco" | "consultar_total" | "preco_sem_alvo" }>;

export async function montarRespostaDePreco(banco: BancoSql, contexto: ContextoFarmacia, compra: CompraAssistida | null,
  candidato: ContextoFarmacia["pedidos"][number] | undefined, fala: IntencaoPreco, consultarExterno: typeof consultarEstoqueTekFarma) {
  let resposta: string;
  if (fala.tipo === "consultar_preco") {
    if (fala.itens.length > limiteProdutosPorConsulta) return "De quais produtos você quer saber o preço primeiro?";
    const opcoes = { descricoesConhecidas: compra?.itens.map(item => item.descricao) };
    const composto = fala.termoComposto && await buscarProdutoComercial(banco, fala.termoComposto, async () => "desativada", { semAproximacao: true });
    if (composto && composto.estado === "disponivel") resposta = responderPrecoProduto(composto, fala.termoComposto!);
    else resposta = (await Promise.all(fala.itens.map(async ({ termo }) =>
      responderPrecoProduto(await buscarProdutoComercial(banco, termo, consultarExterno, opcoes), termo)))).join("\n");
  } else if (compra?.itens.length) resposta = await responderTotalAssistido(banco, compra.itens);
  else if (candidato) {
    const [pedido] = (await listarPedidos(banco, { sistema: true }, { id: candidato.id })).pedidos;
    if (!pedido?.itens.length || pedido.conversaId !== contexto.conversaId) resposta = "Ainda preciso dos itens e quantidades para calcular o total.";
    else {
      const total = pedido.itens.reduce((soma, item) => soma + centavos(item.preco) * BigInt(item.quantidade), 0n);
      resposta = `O total dos itens anotados fica em R$ ${decimal(total).replace(".", ",")}.`;
    }
  } else if (contexto.pedidos.filter(p => ["aguardando_confirmacao", "aguardando_pagamento"].includes(p.status)).length > 1) {
    resposta = "Há mais de um pedido em andamento. De qual lista de produtos você quer saber o valor?";
  } else resposta = fala.tipo === "consultar_total" ? "Ainda não há itens anotados para calcular o total. Qual produto você quer incluir?"
    : "De qual produto você quer saber o valor?";
  return resposta;
}
