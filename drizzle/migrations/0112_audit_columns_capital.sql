-- Sesi AE-268 — hard rule 7 audit columns (owner approved the backfill 2026-11-30).
-- outlet_id is added nullable, filled from the parent distribution, then made
-- NOT NULL; updated_at of existing rows is set to their created_at.
ALTER TABLE "capital_movements" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
UPDATE "capital_movements" SET "updated_at" = "created_at";--> statement-breakpoint
ALTER TABLE "capital_movements" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "profit_distribution_lines" ADD COLUMN "outlet_id" uuid;--> statement-breakpoint
UPDATE "profit_distribution_lines" AS l SET "outlet_id" = pd."outlet_id" FROM "profit_distributions" AS pd WHERE pd."id" = l."distribution_id";--> statement-breakpoint
ALTER TABLE "profit_distribution_lines" ALTER COLUMN "outlet_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "profit_distribution_lines" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
UPDATE "profit_distribution_lines" SET "updated_at" = "created_at";--> statement-breakpoint
ALTER TABLE "profit_distribution_lines" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "profit_distribution_lines" ADD CONSTRAINT "profit_distribution_lines_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE no action ON UPDATE no action;
