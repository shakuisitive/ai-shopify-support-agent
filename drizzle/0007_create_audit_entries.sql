CREATE TABLE "audit_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"kind" text NOT NULL,
	"ticket_id" uuid NOT NULL,
	"run_id" uuid,
	"action_id" uuid,
	"related_action_id" uuid,
	"actor" text NOT NULL,
	"operator_id" uuid,
	"from_state" text,
	"to_state" text NOT NULL,
	"reason_code" text,
	"note" text,
	"detail" jsonb,
	"trace_id" text,
	CONSTRAINT "audit_entries_kind" CHECK ("audit_entries"."kind" in ('action_state', 'ticket_status', 'reply_edited', 'send_retried')),
	CONSTRAINT "audit_entries_actor" CHECK ("audit_entries"."actor" in ('operator', 'ingestion', 'routing_rules', 'executor', 'sweep', 'reconcile')),
	CONSTRAINT "audit_entries_operator_id_only_for_operator" CHECK (("audit_entries"."actor" = 'operator') = ("audit_entries"."operator_id" is not null)),
	CONSTRAINT "audit_entries_states" CHECK (case when "audit_entries"."kind" = 'ticket_status'
        then "audit_entries"."to_state" in ('processing', 'awaiting_approval', 'needs_operator', 'executing', 'answered', 'closed') and ("audit_entries"."from_state" is null or "audit_entries"."from_state" in ('processing', 'awaiting_approval', 'needs_operator', 'executing', 'answered', 'closed'))
        else "audit_entries"."to_state" in ('awaiting_approval', 'approved', 'executing', 'succeeded', 'failed', 'unknown', 'rejected', 'superseded', 'stale') and ("audit_entries"."from_state" is null or "audit_entries"."from_state" in ('awaiting_approval', 'approved', 'executing', 'succeeded', 'failed', 'unknown', 'rejected', 'superseded', 'stale'))
      end)
);
--> statement-breakpoint
ALTER TABLE "audit_entries" ADD CONSTRAINT "audit_entries_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_entries" ADD CONSTRAINT "audit_entries_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_entries" ADD CONSTRAINT "audit_entries_operator_id_operators_id_fk" FOREIGN KEY ("operator_id") REFERENCES "public"."operators"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_entries_ticket_id_at_idx" ON "audit_entries" USING btree ("ticket_id","at");--> statement-breakpoint
CREATE INDEX "audit_entries_run_id_idx" ON "audit_entries" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "audit_entries_action_id_idx" ON "audit_entries" USING btree ("action_id");