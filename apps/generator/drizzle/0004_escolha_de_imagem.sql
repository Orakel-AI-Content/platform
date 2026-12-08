ALTER TABLE "generator"."settings" ADD COLUMN "image_provider" text;--> statement-breakpoint
ALTER TABLE "generator"."settings" ADD COLUMN "image_model" text;--> statement-breakpoint
ALTER TABLE "generator"."settings" ADD CONSTRAINT "settings_image_provider_check" CHECK ("generator"."settings"."image_provider" in ('openrouter', 'google'));--> statement-breakpoint
ALTER TABLE "generator"."settings" ADD CONSTRAINT "settings_image_pair_check" CHECK (("generator"."settings"."image_provider" is null) = ("generator"."settings"."image_model" is null));