ALTER TABLE "atendeia_compras_assistidas" ADD COLUMN "encaminhado_em" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "atendeia_compras_assistidas" ADD COLUMN "status_atendimento" text DEFAULT 'a_concluir' NOT NULL;--> statement-breakpoint
ALTER TABLE "atendeia_compras_assistidas" ADD COLUMN "desfecho_entrega" text;--> statement-breakpoint
UPDATE "atendeia_compras_assistidas" AS compra
SET "encaminhado_em" = COALESCE((
  SELECT max(evento."created_at") FROM "atendeia_compras_assistidas_eventos" AS evento
  WHERE evento."compra_id"=compra."id" AND evento."is_deleted"=false
    AND evento."resposta"->>'encaminharEntrega'='true'
), compra."updated_at")
WHERE compra."fase"='encaminhada';--> statement-breakpoint
CREATE INDEX "atendeia_compra_assistida_encaminhada" ON "atendeia_compras_assistidas" USING btree ("encaminhado_em","id") WHERE "atendeia_compras_assistidas"."is_deleted"=false AND "atendeia_compras_assistidas"."fase"='encaminhada';--> statement-breakpoint
ALTER TABLE "atendeia_compras_assistidas" ADD CONSTRAINT "atendeia_compra_assistida_data_encaminhamento" CHECK (("atendeia_compras_assistidas"."fase"='encaminhada')=("atendeia_compras_assistidas"."encaminhado_em" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "atendeia_compras_assistidas" ADD CONSTRAINT "atendeia_compra_assistida_status_atendimento" CHECK ("atendeia_compras_assistidas"."status_atendimento" IN ('a_concluir', 'a_finalizar', 'enviado', 'finalizado'));--> statement-breakpoint
ALTER TABLE "atendeia_compras_assistidas" ADD CONSTRAINT "atendeia_compra_assistida_desfecho_entrega" CHECK (("atendeia_compras_assistidas"."status_atendimento"='finalizado')=("atendeia_compras_assistidas"."desfecho_entrega" IS NOT NULL)
    AND ("atendeia_compras_assistidas"."desfecho_entrega" IS NULL OR "atendeia_compras_assistidas"."desfecho_entrega" IN ('entregue', 'recebido', 'devolvido')));
