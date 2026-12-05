CREATE TABLE "generation_rounds" (
	"site_id" text NOT NULL,
	"day" date NOT NULL,
	"result" text NOT NULL,
	"dispatched_count" integer DEFAULT 0 NOT NULL,
	"failure" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "generation_rounds_site_id_day_pk" PRIMARY KEY("site_id","day"),
	CONSTRAINT "generation_rounds_dispatched_count_check" CHECK ("generation_rounds"."dispatched_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "generation_rounds" ADD CONSTRAINT "generation_rounds_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;