CREATE TABLE "review_assessments" (
	"site_id" text NOT NULL,
	"content_id" integer NOT NULL,
	"version" integer NOT NULL,
	"assessment" jsonb NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_assessments_site_id_content_id_version_pk" PRIMARY KEY("site_id","content_id","version")
);
--> statement-breakpoint
ALTER TABLE "review_assessments" ADD CONSTRAINT "review_assessments_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_assessments" ADD CONSTRAINT "review_assessments_version_fk" FOREIGN KEY ("site_id","content_id","version") REFERENCES "public"."content_versions"("site_id","content_id","version") ON DELETE no action ON UPDATE no action;