CREATE TABLE "generator"."settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"provider" text NOT NULL,
	"default_model" text NOT NULL,
	"recipe_models" jsonb NOT NULL,
	"saved_by" text NOT NULL,
	"saved_at" timestamp with time zone NOT NULL,
	CONSTRAINT "settings_single_row_check" CHECK ("generator"."settings"."id" = 1),
	CONSTRAINT "settings_provider_check" CHECK ("generator"."settings"."provider" in ('anthropic', 'openai', 'openrouter'))
);
