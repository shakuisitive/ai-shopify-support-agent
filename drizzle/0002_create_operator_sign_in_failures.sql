CREATE TABLE "operator_sign_in_failures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"ip" text NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "operator_sign_in_failures_email_ip_at_idx" ON "operator_sign_in_failures" USING btree ("email","ip","at");--> statement-breakpoint
CREATE INDEX "operator_sign_in_failures_ip_at_idx" ON "operator_sign_in_failures" USING btree ("ip","at");