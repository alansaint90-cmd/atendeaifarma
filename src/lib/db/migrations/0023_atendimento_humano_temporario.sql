ALTER TABLE "atendeia_conversations" ADD COLUMN "human_takeover_until" timestamp (3) with time zone;
--> statement-breakpoint
UPDATE "atendeia_conversations"
SET "human_takeover_until" = greatest("updated_at", "last_message_at") + interval '1 hour'
WHERE "human_takeover" AND "assigned_to" IS NOT NULL AND "status" = 'open' AND NOT "is_deleted";
