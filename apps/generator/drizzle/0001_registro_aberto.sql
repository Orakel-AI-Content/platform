ALTER TABLE "generator"."executions" DROP CONSTRAINT "executions_outcome_check";--> statement-breakpoint
ALTER TABLE "generator"."executions" ALTER COLUMN "duration_ms" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "generator"."executions" ALTER COLUMN "finished_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "generator"."executions" ADD CONSTRAINT "executions_finished_check" CHECK (("generator"."executions"."outcome" = 'running') = ("generator"."executions"."finished_at" is null) and ("generator"."executions"."finished_at" is null) = ("generator"."executions"."duration_ms" is null));--> statement-breakpoint
ALTER TABLE "generator"."executions" ADD CONSTRAINT "executions_outcome_check" CHECK ("generator"."executions"."outcome" in ('running', 'succeeded', 'failed'));