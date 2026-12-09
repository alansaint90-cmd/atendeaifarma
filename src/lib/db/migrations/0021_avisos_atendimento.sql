CREATE TABLE "atendeia_atendimento_avisos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversa_id" uuid NOT NULL,
	"canal_id" uuid NOT NULL,
	"origem_id" uuid NOT NULL,
	"instancia" text NOT NULL,
	"status" text DEFAULT 'pendente' NOT NULL,
	"versao" integer DEFAULT 0 NOT NULL,
	"iniciado_em" timestamp (3) with time zone,
	"codigo" text,
	"provedor_id" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"is_deleted" boolean DEFAULT false NOT NULL,
	"modified_by" uuid NOT NULL,
	CONSTRAINT "atendeia_atendimento_avisos_status" CHECK ("atendeia_atendimento_avisos"."status" IN ('pendente', 'enviando', 'enviado', 'incerto', 'bloqueado'))
);
--> statement-breakpoint
ALTER TABLE "atendeia_atendimento_avisos" ADD CONSTRAINT "atendeia_atendimento_avisos_conversa_id_atendeia_conversations_id_fk" FOREIGN KEY ("conversa_id") REFERENCES "public"."atendeia_conversations"("id") ON DELETE restrict ON UPDATE restrict;--> statement-breakpoint
ALTER TABLE "atendeia_atendimento_avisos" ADD CONSTRAINT "atendeia_atendimento_avisos_canal_id_atendeia_channels_id_fk" FOREIGN KEY ("canal_id") REFERENCES "public"."atendeia_channels"("id") ON DELETE restrict ON UPDATE restrict;--> statement-breakpoint
ALTER TABLE "atendeia_atendimento_avisos" ADD CONSTRAINT "atendeia_atendimento_avisos_origem_id_atendeia_messages_id_fk" FOREIGN KEY ("origem_id") REFERENCES "public"."atendeia_messages"("id") ON DELETE restrict ON UPDATE restrict;--> statement-breakpoint
ALTER TABLE "atendeia_atendimento_avisos" ADD CONSTRAINT "atendeia_atendimento_avisos_modified_by_atendeia_users_id_fk" FOREIGN KEY ("modified_by") REFERENCES "public"."atendeia_users"("id") ON DELETE restrict ON UPDATE restrict;--> statement-breakpoint
CREATE UNIQUE INDEX "atendeia_atendimento_aviso_origem" ON "atendeia_atendimento_avisos" USING btree ("origem_id");--> statement-breakpoint
CREATE INDEX "atendeia_atendimento_avisos_pendentes" ON "atendeia_atendimento_avisos" USING btree ("created_at","id") WHERE "atendeia_atendimento_avisos"."is_deleted"=false AND "atendeia_atendimento_avisos"."status"='pendente';--> statement-breakpoint
CREATE INDEX "atendeia_atendimento_avisos_reservados" ON "atendeia_atendimento_avisos" USING btree ("iniciado_em","id") WHERE "atendeia_atendimento_avisos"."is_deleted"=false AND "atendeia_atendimento_avisos"."status"='enviando';