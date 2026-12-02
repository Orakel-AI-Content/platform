ALTER TABLE "sentry_alert_state" DROP CONSTRAINT "sentry_alert_state_single_row";--> statement-breakpoint
ALTER TABLE "sentry_alert_state" ALTER COLUMN "id" DROP DEFAULT;