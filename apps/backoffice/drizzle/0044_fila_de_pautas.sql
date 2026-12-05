CREATE TABLE "briefs" (
	"id" serial PRIMARY KEY NOT NULL,
	"site_id" text NOT NULL,
	"topic" text NOT NULL,
	"author_id" integer NOT NULL,
	"position" integer NOT NULL,
	"production_id" text,
	"outcome" text,
	"content_id" integer,
	"discarded_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "briefs_productionId_unique" UNIQUE("production_id"),
	CONSTRAINT "briefs_outcome_check" CHECK ("briefs"."outcome" is null or ("briefs"."outcome" in ('completed', 'stopped') and "briefs"."production_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "briefs" ADD CONSTRAINT "briefs_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "briefs" ADD CONSTRAINT "briefs_author_fk" FOREIGN KEY ("site_id","author_id") REFERENCES "public"."authors"("site_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "briefs" ADD CONSTRAINT "briefs_content_fk" FOREIGN KEY ("site_id","content_id") REFERENCES "public"."contents"("site_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "briefs_site_position_idx" ON "briefs" USING btree ("site_id","position");