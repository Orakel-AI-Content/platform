CREATE TABLE "generation_paces" (
	"site_id" text PRIMARY KEY NOT NULL,
	"daily_count" integer DEFAULT 1 NOT NULL,
	"review_queue_limit" integer DEFAULT 5 NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "generation_paces_daily_count_check" CHECK ("generation_paces"."daily_count" >= 0),
	CONSTRAINT "generation_paces_review_queue_limit_check" CHECK ("generation_paces"."review_queue_limit" >= 0)
);
--> statement-breakpoint
ALTER TABLE "generation_paces" ADD CONSTRAINT "generation_paces_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;