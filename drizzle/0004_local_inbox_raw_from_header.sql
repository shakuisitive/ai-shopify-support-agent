ALTER TABLE "local_inbox_messages" ADD COLUMN "from_header" text;--> statement-breakpoint
UPDATE "local_inbox_messages" SET "from_header" = CASE WHEN "from_name" IS NULL THEN "from_address" ELSE '"' || replace("from_name", '"', '') || '" <' || "from_address" || '>' END;--> statement-breakpoint
ALTER TABLE "local_inbox_messages" ALTER COLUMN "from_header" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "local_inbox_messages" DROP COLUMN "from_address";--> statement-breakpoint
ALTER TABLE "local_inbox_messages" DROP COLUMN "from_name";
