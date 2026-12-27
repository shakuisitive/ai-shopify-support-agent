CREATE TABLE "model_calls" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"role" text NOT NULL,
	"attempt" integer NOT NULL,
	"step" integer,
	"model_id" text NOT NULL,
	"input_uncached" integer NOT NULL,
	"input_cache_read" integer NOT NULL,
	"input_cache_write" integer NOT NULL,
	"output_text" integer NOT NULL,
	"output_reasoning" integer NOT NULL,
	"usage_missing" boolean NOT NULL,
	"cost_micros" integer NOT NULL,
	"price_table_version" text NOT NULL,
	"raw_usage" jsonb,
	"latency_ms" integer,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "model_calls_run_id_seq_unique" UNIQUE("run_id","seq"),
	CONSTRAINT "model_calls_role" CHECK ("model_calls"."role" in ('classify', 'classify_retry', 'draft_step')),
	CONSTRAINT "model_calls_step_only_for_draft" CHECK (("model_calls"."role" = 'draft_step') = ("model_calls"."step" is not null)),
	CONSTRAINT "model_calls_usage_missing_is_free" CHECK (not "model_calls"."usage_missing" or ("model_calls"."input_uncached" = 0 and "model_calls"."input_cache_read" = 0 and "model_calls"."input_cache_write" = 0 and "model_calls"."output_text" = 0 and "model_calls"."output_reasoning" = 0 and "model_calls"."cost_micros" = 0)),
	CONSTRAINT "model_calls_cost_not_negative" CHECK ("model_calls"."cost_micros" >= 0)
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"ticket_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"rerun_of_run_id" uuid,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL,
	"outcome" text NOT NULL,
	"retryable" boolean NOT NULL,
	"intents" text[] NOT NULL,
	"confidence" real,
	"extracted" jsonb,
	"flags" text[] NOT NULL,
	"route" text,
	"reason_codes" text[] NOT NULL,
	"snapshot" jsonb,
	"reply" text,
	"rationale" text,
	"cited_section_ids" text[] NOT NULL,
	"tool_calls" jsonb NOT NULL,
	"cost_micros" bigint NOT NULL,
	"trace_id" text,
	"trace_url" text,
	CONSTRAINT "runs_outcome" CHECK ("runs"."outcome" in ('completed', 'store_unavailable', 'budget_exhausted', 'classify_failed', 'draft_failed', 'error')),
	CONSTRAINT "runs_route" CHECK ("runs"."route" in ('auto', 'approval', 'escalate')),
	CONSTRAINT "runs_route_unless_error" CHECK (("runs"."outcome" = 'error') = ("runs"."route" is null)),
	CONSTRAINT "runs_snapshot_only_when_order_checked" CHECK ("runs"."snapshot" is null or "runs"."outcome" in ('completed', 'draft_failed')),
	CONSTRAINT "runs_attempt_positive" CHECK ("runs"."attempt" >= 1),
	CONSTRAINT "runs_cost_not_negative" CHECK ("runs"."cost_micros" >= 0),
	CONSTRAINT "runs_trace_url_needs_trace_id" CHECK ("runs"."trace_url" is null or "runs"."trace_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "model_calls" ADD CONSTRAINT "model_calls_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_rerun_of_run_id_runs_id_fk" FOREIGN KEY ("rerun_of_run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "runs_ticket_id_started_at_idx" ON "runs" USING btree ("ticket_id","started_at");--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_processed_by_run_id_runs_id_fk" FOREIGN KEY ("processed_by_run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;