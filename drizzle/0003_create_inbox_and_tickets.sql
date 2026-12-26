CREATE TABLE "inbox" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"address" text NOT NULL,
	"adapter" text NOT NULL,
	"state" text NOT NULL,
	"refresh_token_encrypted" "bytea",
	"history_point" text NOT NULL,
	"connected_at" timestamp with time zone NOT NULL,
	"connected_by_operator_id" uuid,
	"disconnected_at" timestamp with time zone,
	"last_synced_at" timestamp with time zone,
	"last_ingested_internal_date" timestamp with time zone,
	CONSTRAINT "inbox_single_row" CHECK ("inbox"."id"),
	CONSTRAINT "inbox_adapter" CHECK ("inbox"."adapter" in ('gmail', 'local')),
	CONSTRAINT "inbox_state" CHECK ("inbox"."state" in ('connected', 'disconnected'))
);
--> statement-breakpoint
CREATE TABLE "local_inbox_messages" (
	"seq" bigserial PRIMARY KEY NOT NULL,
	"gmail_message_id" text NOT NULL,
	"gmail_thread_id" text NOT NULL,
	"labels" text[] NOT NULL,
	"from_address" text NOT NULL,
	"from_name" text,
	"to_address" text NOT NULL,
	"subject" text NOT NULL,
	"text_body" text,
	"html_body" text,
	"internal_date" timestamp with time zone NOT NULL,
	"rfc_message_id" text,
	"in_reply_to" text,
	"references" text,
	"auto_submitted" text,
	"precedence" text,
	"attachment_count" integer DEFAULT 0 NOT NULL,
	"action_id" text,
	CONSTRAINT "local_inbox_messages_gmail_message_id_unique" UNIQUE("gmail_message_id")
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"ticket_id" uuid NOT NULL,
	"gmail_message_id" text NOT NULL,
	"direction" text NOT NULL,
	"from_address" text NOT NULL,
	"from_name" text,
	"internal_date" timestamp with time zone NOT NULL,
	"rfc_message_id" text,
	"references" text,
	"subject" text NOT NULL,
	"full_text" text NOT NULL,
	"new_content" text NOT NULL,
	"body_truncated" boolean DEFAULT false NOT NULL,
	"attachment_count" integer DEFAULT 0 NOT NULL,
	"action_id" uuid,
	"processed_at" timestamp with time zone,
	"processed_by_run_id" uuid,
	CONSTRAINT "messages_gmail_message_id_unique" UNIQUE("gmail_message_id"),
	CONSTRAINT "messages_direction" CHECK ("messages"."direction" in ('inbound', 'outbound'))
);
--> statement-breakpoint
CREATE TABLE "tickets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"gmail_thread_id" text NOT NULL,
	"subject" text NOT NULL,
	"customer_email" text NOT NULL,
	"customer_name" text,
	"created_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"status_reason_code" text,
	"status_changed_at" timestamp with time zone NOT NULL,
	"status_changed_by" text NOT NULL,
	"status_changed_by_operator_id" uuid,
	"last_message_at" timestamp with time zone NOT NULL,
	"waiting_since" timestamp with time zone,
	CONSTRAINT "tickets_gmail_thread_id_unique" UNIQUE("gmail_thread_id"),
	CONSTRAINT "tickets_status" CHECK ("tickets"."status" in ('processing', 'awaiting_approval', 'needs_operator', 'executing', 'answered', 'closed')),
	CONSTRAINT "tickets_reason_code_only_for_needs_operator" CHECK (("tickets"."status" = 'needs_operator') = ("tickets"."status_reason_code" is not null))
);
--> statement-breakpoint
ALTER TABLE "inbox" ADD CONSTRAINT "inbox_connected_by_operator_id_operators_id_fk" FOREIGN KEY ("connected_by_operator_id") REFERENCES "public"."operators"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_status_changed_by_operator_id_operators_id_fk" FOREIGN KEY ("status_changed_by_operator_id") REFERENCES "public"."operators"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "local_inbox_messages_gmail_thread_id_idx" ON "local_inbox_messages" USING btree ("gmail_thread_id");--> statement-breakpoint
CREATE INDEX "messages_ticket_id_internal_date_idx" ON "messages" USING btree ("ticket_id","internal_date");--> statement-breakpoint
CREATE INDEX "messages_unprocessed_inbound_idx" ON "messages" USING btree ("ticket_id") WHERE "messages"."direction" = 'inbound' and "messages"."processed_at" is null;