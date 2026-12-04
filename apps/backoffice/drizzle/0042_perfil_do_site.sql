CREATE TABLE "site_profiles" (
	"site_id" text PRIMARY KEY NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"theme_audience" text DEFAULT '' NOT NULL,
	"editorial_style" text DEFAULT '' NOT NULL,
	"seo" text DEFAULT '' NOT NULL,
	"monetization" text DEFAULT '' NOT NULL,
	"visual_style" text DEFAULT '' NOT NULL,
	"fact_responsible" text DEFAULT '' NOT NULL,
	"fact_contact" text DEFAULT '' NOT NULL,
	"fact_services" text DEFAULT '' NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "site_profiles" ADD CONSTRAINT "site_profiles_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Cópia (#1110): o texto da versão vigente do contexto editorial de cada site vai, inteiro,
-- para "Linha editorial e estilo", com quem a salvou e quando. A tabela antiga fica intacta
-- (sai na workspace#188). Idempotente: não toca em site que já tem perfil.
INSERT INTO "site_profiles" ("site_id", "editorial_style", "updated_by", "updated_at")
SELECT DISTINCT ON (e."site_id") e."site_id", e."body", e."created_by", e."created_at"
FROM "editorial_contexts" AS e
ORDER BY e."site_id", e."version" DESC
ON CONFLICT ("site_id") DO NOTHING;
