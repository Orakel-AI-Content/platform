CREATE TABLE "correction_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"site_id" text NOT NULL,
	"content_id" integer NOT NULL,
	"base_version" integer NOT NULL,
	"review_id" integer NOT NULL,
	"production_id" text,
	"failure" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "correction_requests_reviewId_unique" UNIQUE("review_id"),
	CONSTRAINT "correction_requests_productionId_unique" UNIQUE("production_id"),
	CONSTRAINT "correction_requests_outcome_check" CHECK ("correction_requests"."production_id" is null or "correction_requests"."failure" is null)
);
--> statement-breakpoint
ALTER TABLE "correction_requests" ADD CONSTRAINT "correction_requests_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "correction_requests" ADD CONSTRAINT "correction_requests_review_id_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."reviews"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "correction_requests" ADD CONSTRAINT "correction_requests_version_fk" FOREIGN KEY ("site_id","content_id","base_version") REFERENCES "public"."content_versions"("site_id","content_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "correction_requests_content_idx" ON "correction_requests" USING btree ("site_id","content_id");