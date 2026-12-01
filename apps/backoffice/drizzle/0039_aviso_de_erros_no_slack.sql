CREATE TABLE "sentry_alert_state" (
	"id" text PRIMARY KEY DEFAULT 'sentry' NOT NULL,
	"noticed_until" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sentry_alert_state_single_row" CHECK ("sentry_alert_state"."id" = 'sentry')
);
