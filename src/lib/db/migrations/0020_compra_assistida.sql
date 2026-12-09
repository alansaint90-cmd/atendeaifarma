CREATE TABLE "atendeia_compras_assistidas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversa_id" uuid NOT NULL,
	"versao" integer NOT NULL,
	"fase" text NOT NULL,
	"dados" jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"is_deleted" boolean DEFAULT false NOT NULL,
	"modified_by" uuid NOT NULL,
	CONSTRAINT "atendeia_compra_assistida_versao_positiva" CHECK ("atendeia_compras_assistidas"."versao">0),
	CONSTRAINT "atendeia_compra_assistida_fase" CHECK ("atendeia_compras_assistidas"."fase" IN ('montando', 'endereco', 'destinatario', 'pagamento', 'encaminhada')),
	CONSTRAINT "atendeia_compra_assistida_dados" CHECK (jsonb_typeof("atendeia_compras_assistidas"."dados")='object')
);
--> statement-breakpoint
CREATE TABLE "atendeia_compras_assistidas_eventos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"compra_id" uuid NOT NULL,
	"mensagem_id" uuid NOT NULL,
	"resposta" jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"is_deleted" boolean DEFAULT false NOT NULL,
	"modified_by" uuid NOT NULL,
	CONSTRAINT "atendeia_compra_assistida_resposta" CHECK (jsonb_typeof("atendeia_compras_assistidas_eventos"."resposta")='object')
);
--> statement-breakpoint
ALTER TABLE "atendeia_compras_assistidas" ADD CONSTRAINT "atendeia_compras_assistidas_conversa_id_atendeia_conversations_id_fk" FOREIGN KEY ("conversa_id") REFERENCES "public"."atendeia_conversations"("id") ON DELETE restrict ON UPDATE restrict;--> statement-breakpoint
ALTER TABLE "atendeia_compras_assistidas" ADD CONSTRAINT "atendeia_compras_assistidas_modified_by_atendeia_users_id_fk" FOREIGN KEY ("modified_by") REFERENCES "public"."atendeia_users"("id") ON DELETE restrict ON UPDATE restrict;--> statement-breakpoint
ALTER TABLE "atendeia_compras_assistidas_eventos" ADD CONSTRAINT "atendeia_compras_assistidas_eventos_compra_id_atendeia_compras_assistidas_id_fk" FOREIGN KEY ("compra_id") REFERENCES "public"."atendeia_compras_assistidas"("id") ON DELETE restrict ON UPDATE restrict;--> statement-breakpoint
ALTER TABLE "atendeia_compras_assistidas_eventos" ADD CONSTRAINT "atendeia_compras_assistidas_eventos_mensagem_id_atendeia_messages_id_fk" FOREIGN KEY ("mensagem_id") REFERENCES "public"."atendeia_messages"("id") ON DELETE restrict ON UPDATE restrict;--> statement-breakpoint
ALTER TABLE "atendeia_compras_assistidas_eventos" ADD CONSTRAINT "atendeia_compras_assistidas_eventos_modified_by_atendeia_users_id_fk" FOREIGN KEY ("modified_by") REFERENCES "public"."atendeia_users"("id") ON DELETE restrict ON UPDATE restrict;--> statement-breakpoint
CREATE UNIQUE INDEX "atendeia_compra_assistida_versao" ON "atendeia_compras_assistidas" USING btree ("conversa_id","versao");--> statement-breakpoint
CREATE UNIQUE INDEX "atendeia_compra_assistida_aberta" ON "atendeia_compras_assistidas" USING btree ("conversa_id") WHERE "atendeia_compras_assistidas"."is_deleted"=false AND "atendeia_compras_assistidas"."fase"<>'encaminhada';--> statement-breakpoint
CREATE UNIQUE INDEX "atendeia_compra_assistida_evento_mensagem" ON "atendeia_compras_assistidas_eventos" USING btree ("mensagem_id");--> statement-breakpoint
CREATE INDEX "atendeia_compra_assistida_eventos_compra" ON "atendeia_compras_assistidas_eventos" USING btree ("compra_id");