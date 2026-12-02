ALTER TABLE "contents" ADD COLUMN "delivery_key" text;--> statement-breakpoint
ALTER TABLE "contents" ADD CONSTRAINT "contents_site_delivery_key_unique" UNIQUE("site_id","delivery_key");