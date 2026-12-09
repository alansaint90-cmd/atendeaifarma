CREATE SEQUENCE "public"."atendeia_tekfarma_estoque_versao_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "atendeia_tekfarma_estoque_copias" (
	"id" uuid PRIMARY KEY DEFAULT '872945a2-be0b-41ea-a8c5-aeb51a34fa96'::uuid NOT NULL,
	"versao" bigint NOT NULL,
	"consultado_em" timestamp (3) with time zone NOT NULL,
	"produtos" jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"is_deleted" boolean DEFAULT false NOT NULL,
	"modified_by" uuid NOT NULL,
	CONSTRAINT "atendeia_tekfarma_copia_unica" CHECK ("atendeia_tekfarma_estoque_copias"."id" = '872945a2-be0b-41ea-a8c5-aeb51a34fa96'::uuid),
	CONSTRAINT "atendeia_tekfarma_copia_versao_positiva" CHECK ("atendeia_tekfarma_estoque_copias"."versao" > 0),
	CONSTRAINT "atendeia_tekfarma_copia_produtos_lista" CHECK (jsonb_typeof("atendeia_tekfarma_estoque_copias"."produtos") = 'array')
);
--> statement-breakpoint
ALTER TABLE "atendeia_tekfarma_estoque_copias" ADD CONSTRAINT "atendeia_tekfarma_estoque_copias_modified_by_atendeia_users_id_fk" FOREIGN KEY ("modified_by") REFERENCES "public"."atendeia_users"("id") ON DELETE restrict ON UPDATE restrict;