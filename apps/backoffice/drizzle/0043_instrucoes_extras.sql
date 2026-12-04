CREATE TABLE "site_extra_instructions" (
	"site_id" text NOT NULL,
	"text_kind" text NOT NULL,
	"body" text NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_extra_instructions_site_id_text_kind_pk" PRIMARY KEY("site_id","text_kind")
);
--> statement-breakpoint
ALTER TABLE "site_extra_instructions" ADD CONSTRAINT "site_extra_instructions_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;