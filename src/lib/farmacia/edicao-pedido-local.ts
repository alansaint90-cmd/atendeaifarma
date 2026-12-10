import { sql } from "drizzle-orm";
import { z } from "zod";
import { ErroDeNegocio } from "../acao";
import { linhas, type BancoSql } from "../db/porta";
import { itensPedido, pedidos } from "../db/schema/farmacia";
import { marcaDeExclusao, travaDeColisao, vivos } from "../db/soft-delete";
import { autorizar, evento, travarEstoque } from "./comum";
import type { PedidoLista } from "./consultas";
import { atualizarValorNegociacao } from "./crm";
import { etapaPixPago, ultimaEtapaPagamento } from "./pagamento";
import { centavos, decimal } from "./validacao";
import { resolverReferenciasCarrinho } from "./referencias-carrinho";
import type { ContextoFarmacia } from "./interpretar";

const tipoPendente = "escolha_itens_pendente";
const edicaoPendenteSchema = z.strictObject({ versao: z.string(), referencias: z.array(z.strictObject({
  termo: z.string().min(2).max(120), escolhida: z.uuid().optional(),
})).min(1).max(12) });

export function estaEscolhendoItensLocais(pedido: ContextoFarmacia["pedidos"][number]) {
  return pedido.etapa === tipoPendente;
}

export async function resolverEdicaoPedidoLocal(banco: BancoSql, contexto: ContextoFarmacia, pedido: PedidoLista,
  identidade: string, termos: string[] | undefined, escolha: string) {
  const ultimo = pedido.eventos.at(-1);
  const daEtapa = ultimo?.tipo === tipoPendente && edicaoPendenteSchema.safeParse(JSON.parse(ultimo.detalhe));
  const pendente = daEtapa && daEtapa.success && daEtapa.data.versao === pedido.atualizadoEm ? daEtapa.data.referencias : undefined;
  const referencias = termos?.map(termo => ({ termo })) ?? pendente;
  if (!referencias) return "Os itens mudaram. Diga novamente quais produtos quer manter.";
  const linhasDoPedido = pedido.itens.map(item => {
    const cadastro = contexto.produtos.find(p => p.id === item.produtoId);
    return { chave: item.produtoId, descricao: item.descricao, nome: cadastro?.nome,
      aliases: [cadastro?.principio, cadastro?.generico, ...cadastro?.aliases?.split(/[,;\n]/u) ?? []].filter((nome): nome is string => Boolean(nome)) };
  });
  const resultado = resolverReferenciasCarrinho(linhasDoPedido, referencias, termos ? undefined : escolha);
  if (resultado.tipo === "ausente") return `Não encontrei ${resultado.termo} entre os itens anotados. Quais produtos você quer manter?`;
  if (resultado.tipo === "resolvido") {
    if (termos && !pendente && resultado.chaves.length === pedido.itens.length) return "mesmos_itens" as const;
    await manterItensPedidoLocal(banco, pedido, resultado.chaves, identidade);
    return;
  }
  const chave = `escolha_itens:${identidade}`;
  await banco.transaction(async tx => {
    await travarEstoque(tx);
    const autor = await autorizar(tx, { sistema: true }, "operador", true);
    if (!linhas(await tx.execute(sql`SELECT id FROM ${pedidos}
      WHERE ${travaDeColisao(pedidos, pedido.id, new Date(pedido.atualizadoEm))} FOR UPDATE`)).length) {
      throw new ErroDeNegocio("Os itens do pedido mudaram. Confira a lista atual antes de editar.");
    }
    if (linhas(await tx.execute(sql`SELECT id FROM atendeia_pedidos_eventos WHERE pedido_id=${pedido.id} AND chave=${chave} AND is_deleted=false`)).length) return;
    await evento(tx, autor, pedido.id, tipoPendente, JSON.stringify(edicaoPendenteSchema.parse({
      versao: pedido.atualizadoEm, referencias: resultado.referencias,
    })), chave);
  });
  return [`Qual apresentação de ${resultado.termo} você quer manter?`,
    ...resultado.opcoes.map((opcao, indice) => `${indice + 1}. ${opcao.descricao}`)].join("\n");
}

/** Remove apenas itens de um pedido aberto e guarda preço e quantidade das linhas restantes. */
export async function manterItensPedidoLocal(banco: BancoSql, pedido: PedidoLista, ids: readonly string[], identidade: string) {
  const escolhidos = new Set(ids);
  const manter = pedido.itens.filter(item => escolhidos.has(item.produtoId));
  if (!manter.length || manter.length !== escolhidos.size) throw new ErroDeNegocio("Confira quais produtos você quer manter no pedido.");
  const chave = `manter_itens:${identidade}`;
  return banco.transaction(async tx => {
    await travarEstoque(tx);
    const autor = await autorizar(tx, { sistema: true }, "operador", true);
    const [atual] = linhas<{ status: string; confirmado: boolean }>(await tx.execute(sql`
      SELECT status, confirmado_em IS NOT NULL AS confirmado FROM ${pedidos}
      WHERE ${pedidos.id}=${pedido.id} AND ${pedidos.conversaId}=${pedido.conversaId} AND ${vivos(pedidos)} FOR UPDATE`));
    if (!atual) throw new ErroDeNegocio("Confira os itens no atendimento atual.");
    if (linhas(await tx.execute(sql`SELECT id FROM atendeia_pedidos_eventos WHERE pedido_id=${pedido.id} AND chave=${chave} AND is_deleted=false`)).length) return;
    if (atual.confirmado || !["aguardando_confirmacao", "aguardando_pagamento"].includes(atual.status) ||
      etapaPixPago((await ultimaEtapaPagamento(tx, pedido.id))?.tipo)) {
      throw new ErroDeNegocio("O pedido já avançou. A equipe da farmácia pode ajudar a corrigir os itens.");
    }
    const total = decimal(manter.reduce((soma, item) => soma + centavos(item.preco) * BigInt(item.quantidade), 0n));
    const [editado] = linhas(await tx.execute(sql`UPDATE ${pedidos} SET total=${total}, status='aguardando_confirmacao',
      conferido_por=NULL, conferencia=NULL, updated_at=greatest(clock_timestamp(),updated_at+interval '1 millisecond'), modified_by=${autor}
      WHERE ${travaDeColisao(pedidos, pedido.id, new Date(pedido.atualizadoEm))} RETURNING id`));
    if (!editado) throw new ErroDeNegocio("Os itens do pedido mudaram. Confira a lista atual antes de editar.");
    const exclusao = marcaDeExclusao(autor);
    await tx.execute(sql`UPDATE ${itensPedido} SET is_deleted=${exclusao.is_deleted}, deleted_at=${exclusao.deleted_at.toISOString()}::timestamptz,
      updated_at=${exclusao.updated_at.toISOString()}::timestamptz, modified_by=${exclusao.modified_by} WHERE ${itensPedido.pedidoId}=${pedido.id}
      AND ${vivos(itensPedido)} AND ${itensPedido.produtoId} NOT IN (${sql.join(ids.map(id => sql`${id}`), sql`, `)})`);
    await tx.execute(sql`UPDATE atendeia_pedidos_reservas SET status='liberada', updated_at=clock_timestamp(), modified_by=${autor}
      WHERE pedido_id=${pedido.id} AND status='ativa' AND is_deleted=false`);
    await evento(tx, autor, pedido.id, "itens_corrigidos", "Cliente indicou os itens que deseja manter. Aguarda nova confirmação.", chave);
    await atualizarValorNegociacao(tx, autor, pedido.id);
  });
}
