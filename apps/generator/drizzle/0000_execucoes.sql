-- O migrator já cria o schema para a tabela de controle (generator.__drizzle_migrations).
CREATE SCHEMA IF NOT EXISTS "generator";
--> statement-breakpoint
CREATE TABLE "generator"."executions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "generator"."executions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"site_id" text,
	"content_id" integer,
	"recipe_id" text NOT NULL,
	"recipe_version" integer NOT NULL,
	"inputs" jsonb NOT NULL,
	"prompt" text,
	"model" text NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	"cost_usd" numeric(12, 6),
	"duration_ms" integer NOT NULL,
	"outcome" text NOT NULL,
	"failure_reason" text,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL,
	CONSTRAINT "executions_outcome_check" CHECK ("generator"."executions"."outcome" in ('succeeded', 'failed')),
	CONSTRAINT "executions_failure_reason_check" CHECK (("generator"."executions"."outcome" = 'failed') = ("generator"."executions"."failure_reason" is not null))
);
