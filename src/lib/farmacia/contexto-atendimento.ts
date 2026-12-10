import { sql } from "drizzle-orm";
import { ErroDeNegocio } from "../acao";
import type { IncomingMessage } from "../agent/message";
import { linhas, type BancoSql } from "../db/porta";
import type { ContextoFarmacia } from "./interpretar";
import { marcosFinalizacao } from "./pagamento";

export async function contextoDaConversa(banco:BancoSql,instancia:string,m:IncomingMessage):Promise<ContextoFarmacia> {
  const [c]=linhas<{id:string;contato_id:string}>(await banco.execute(sql`SELECT c.id,c.contact_id contato_id FROM atendeia_conversations c JOIN atendeia_channels ch ON ch.id=c.channel_id
    WHERE ch.instance_name=${instancia} AND ch.is_deleted=false AND c.remote_jid=${`${m.number}@s.whatsapp.net`} AND c.status<>'closed' AND c.is_deleted=false`));
  if(!c)throw new ErroDeNegocio("Conversa indisponível.");
  const produtos=linhas<ContextoFarmacia["produtos"][number]>(await banco.execute(sql`SELECT p.id,p.nome,p.concentracao,p.apresentacao,p.principio,p.generico,p.aliases,p.sku,
    to_char(max(q.created_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') "consultadoEm" FROM atendeia_produtos p
    LEFT JOIN atendeia_produtos_consultas q ON p.id=q.produto_id AND q.conversa_id=${c.id}
      AND q.created_at>now()-interval '24 hours' AND q.is_deleted=false
    WHERE p.is_deleted=false AND (q.id IS NOT NULL OR EXISTS(SELECT 1 FROM atendeia_pedidos_itens i JOIN atendeia_pedidos pedido ON pedido.id=i.pedido_id
      WHERE i.produto_id=p.id AND i.is_deleted=false AND pedido.is_deleted=false AND pedido.conversa_id=${c.id}
        AND pedido.status IN ('aguardando_confirmacao','aguardando_pagamento','pagamento_confirmado','em_separacao')))
    GROUP BY p.id,p.nome,p.concentracao,p.apresentacao,p.principio,p.generico,p.aliases,p.sku ORDER BY max(q.created_at) DESC NULLS FIRST,p.id LIMIT 90`));
  const pedidos=linhas<ContextoFarmacia["pedidos"][number]>(await banco.execute(sql`SELECT p.id,p.numero,p.status,
    ARRAY(SELECT i.produto_id FROM atendeia_pedidos_itens i WHERE i.pedido_id=p.id AND i.is_deleted=false ORDER BY i.id) "produtoIds",
    to_char(p.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') "atualizadoEm",
    (SELECT tipo FROM atendeia_pedidos_eventos e WHERE e.pedido_id=p.id AND e.is_deleted=false
      AND e.tipo NOT IN ('endereco_entrega','destinatario_entrega','adicionar','conferir')
      AND (e.tipo<>'reservar' OR compra.tipo IS DISTINCT FROM 'finalizar')
      ORDER BY e.created_at DESC,e.id DESC LIMIT 1) etapa,
    EXISTS(SELECT 1 FROM atendeia_pedidos_eventos e WHERE e.pedido_id=p.id AND e.tipo='endereco_entrega' AND e.is_deleted=false) "temEndereco",
    EXISTS(SELECT 1 FROM atendeia_pedidos_eventos e WHERE e.pedido_id=p.id AND e.tipo='destinatario_entrega' AND e.is_deleted=false) "temDestinatario",
    EXISTS(SELECT 1 FROM atendeia_pedidos_eventos e WHERE e.pedido_id=p.id AND e.tipo='destinatario_entrega'
      AND e.chave=${`fluxo:${m.identity}`} AND e.is_deleted=false) "destinatarioNestaMensagem",
    (SELECT detalhe FROM atendeia_pedidos_eventos e WHERE e.pedido_id=p.id AND e.tipo='pagamento' AND e.is_deleted=false ORDER BY e.created_at DESC,e.id DESC LIMIT 1) pagamento
    FROM atendeia_pedidos p
    LEFT JOIN LATERAL (SELECT tipo FROM atendeia_pedidos_eventos WHERE pedido_id=p.id AND is_deleted=false
      AND ${marcosFinalizacao} ORDER BY created_at DESC,id DESC LIMIT 1) compra ON true
    WHERE p.conversa_id=${c.id} AND p.is_deleted=false ORDER BY p.created_at DESC,p.id LIMIT 10`));
  return {conversaId:c.id,contatoId:c.contato_id,produtos,pedidos};
}
