CREATE TABLE "generator"."production_steps" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "generator"."production_steps_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"production_id" bigint NOT NULL,
	"step" text NOT NULL,
	"result" jsonb,
	"attempts" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "production_steps_production_step_unique" UNIQUE("production_id","step"),
	CONSTRAINT "production_steps_attempts_check" CHECK ("generator"."production_steps"."attempts" >= 0),
	CONSTRAINT "production_steps_finished_check" CHECK (("generator"."production_steps"."finished_at" is null) = ("generator"."production_steps"."result" is null))
);
--> statement-breakpoint
CREATE TABLE "generator"."productions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "generator"."productions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"site_id" text NOT NULL,
	"pipeline" text NOT NULL,
	"request" jsonb NOT NULL,
	"state" text NOT NULL,
	"stop_reason" text,
	"content_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"progressed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "productions_state_check" CHECK ("generator"."productions"."state" in ('queued', 'running', 'completed', 'stopped')),
	CONSTRAINT "productions_stop_reason_check" CHECK ("generator"."productions"."stop_reason" in ('attempts_exhausted', 'cost_ceiling', 'stalled')),
	CONSTRAINT "productions_stopped_check" CHECK (("generator"."productions"."state" = 'stopped') = ("generator"."productions"."stop_reason" is not null)),
	CONSTRAINT "productions_finished_check" CHECK (("generator"."productions"."state" in ('completed', 'stopped')) = ("generator"."productions"."finished_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "generator"."executions" ADD COLUMN "step_id" bigint;--> statement-breakpoint
ALTER TABLE "generator"."production_steps" ADD CONSTRAINT "production_steps_production_id_productions_id_fk" FOREIGN KEY ("production_id") REFERENCES "generator"."productions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generator"."executions" ADD CONSTRAINT "executions_step_id_production_steps_id_fk" FOREIGN KEY ("step_id") REFERENCES "generator"."production_steps"("id") ON DELETE no action ON UPDATE no action;