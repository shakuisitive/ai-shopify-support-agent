CREATE TABLE "actions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"seq" integer NOT NULL,
	"payload" text NOT NULL,
	"state" text NOT NULL,
	"state_changed_at" timestamp with time zone NOT NULL,
	"claimed_at" timestamp with time zone,
	"edited_text" text,
	"edited_by_operator_id" uuid,
	"edited_at" timestamp with time zone,
	"retry_of_action_id" uuid,
	"outside_ref" text,
	"failure_reason_code" text,
	"failure_text" text,
	"reconcile_result" jsonb,
	"withdrawn_because" text,
	"changed_fields" text[],
	"deferred_since" timestamp with time zone,
	CONSTRAINT "actions_run_id_seq_unique" UNIQUE("run_id","seq"),
	CONSTRAINT "actions_kind" CHECK ("actions"."kind" in ('send_reply', 'cancel_order', 'refund_order', 'update_shipping_address')),
	CONSTRAINT "actions_state" CHECK ("actions"."state" in ('awaiting_approval', 'approved', 'executing', 'succeeded', 'failed', 'unknown', 'rejected', 'superseded', 'stale')),
	CONSTRAINT "actions_seq_positive" CHECK ("actions"."seq" >= 1),
	CONSTRAINT "actions_payload_matches_row" CHECK (("actions"."payload"::jsonb ->> 'actionId') = "actions"."id"::text and ("actions"."payload"::jsonb ->> 'kind') = "actions"."kind" and ("actions"."payload"::jsonb ->> 'ticketId') = "actions"."ticket_id"::text),
	CONSTRAINT "actions_claimed_when_claimed_state" CHECK ("actions"."state" not in ('executing', 'succeeded', 'unknown') or "actions"."claimed_at" is not null),
	CONSTRAINT "actions_edit_complete" CHECK (("actions"."edited_text" is null) = ("actions"."edited_by_operator_id" is null) and ("actions"."edited_text" is null) = ("actions"."edited_at" is null)),
	CONSTRAINT "actions_edit_only_for_reply" CHECK ("actions"."edited_text" is null or "actions"."kind" = 'send_reply'),
	CONSTRAINT "actions_retry_only_for_reply" CHECK ("actions"."retry_of_action_id" is null or "actions"."kind" = 'send_reply'),
	CONSTRAINT "actions_failure_reason_code" CHECK ("actions"."failure_reason_code" is null or ("actions"."failure_reason_code" in ('store_unavailable', 'inbox_disconnected') and "actions"."state" = 'failed')),
	CONSTRAINT "actions_withdrawn_because" CHECK ("actions"."withdrawn_because" is null or ("actions"."withdrawn_because" in ('new_message', 'operator_reply', 'order_changed', 'refund_window_closed', 'ticket_left_processing') and "actions"."state" in ('superseded', 'stale'))),
	CONSTRAINT "actions_changed_fields_only_when_stale" CHECK ("actions"."changed_fields" is null or "actions"."state" = 'stale')
);
--> statement-breakpoint
ALTER TABLE "actions" ADD CONSTRAINT "actions_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actions" ADD CONSTRAINT "actions_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actions" ADD CONSTRAINT "actions_edited_by_operator_id_operators_id_fk" FOREIGN KEY ("edited_by_operator_id") REFERENCES "public"."operators"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actions" ADD CONSTRAINT "actions_retry_of_action_id_actions_id_fk" FOREIGN KEY ("retry_of_action_id") REFERENCES "public"."actions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "actions_ticket_id_state_idx" ON "actions" USING btree ("ticket_id","state");--> statement-breakpoint
ALTER TABLE "audit_entries" ADD CONSTRAINT "audit_entries_action_id_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."actions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_entries" ADD CONSTRAINT "audit_entries_related_action_id_actions_id_fk" FOREIGN KEY ("related_action_id") REFERENCES "public"."actions"("id") ON DELETE no action ON UPDATE no action;