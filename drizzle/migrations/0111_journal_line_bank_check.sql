ALTER TABLE "journal_lines" ADD COLUMN "bank_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD COLUMN "bank_checked_by" uuid;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_bank_checked_by_users_id_fk" FOREIGN KEY ("bank_checked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;