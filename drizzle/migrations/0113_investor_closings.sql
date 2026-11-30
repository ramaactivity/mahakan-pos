CREATE TABLE "investor_closings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"outlet_id" uuid NOT NULL,
	"investor_id" uuid NOT NULL,
	"bagi_hasil_amount" bigint DEFAULT 0 NOT NULL,
	"decision" text DEFAULT 'pending' NOT NULL,
	"debt_amount_override" bigint,
	"notes" text,
	"modal_at_process" bigint,
	"processed_at" timestamp with time zone,
	"processed_by" uuid,
	"journal_entry_id" uuid,
	"creditor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	CONSTRAINT "ck_investor_closings_bagi_hasil_nonneg" CHECK ("investor_closings"."bagi_hasil_amount" >= 0),
	CONSTRAINT "ck_investor_closings_debt_nonneg" CHECK ("investor_closings"."debt_amount_override" IS NULL OR "investor_closings"."debt_amount_override" >= 0)
);
--> statement-breakpoint
ALTER TABLE "investor_closings" ADD CONSTRAINT "investor_closings_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_closings" ADD CONSTRAINT "investor_closings_investor_id_investors_id_fk" FOREIGN KEY ("investor_id") REFERENCES "public"."investors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_closings" ADD CONSTRAINT "investor_closings_processed_by_users_id_fk" FOREIGN KEY ("processed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_closings" ADD CONSTRAINT "investor_closings_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_closings" ADD CONSTRAINT "investor_closings_creditor_id_creditors_id_fk" FOREIGN KEY ("creditor_id") REFERENCES "public"."creditors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_closings" ADD CONSTRAINT "investor_closings_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_closings" ADD CONSTRAINT "investor_closings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_investor_closings_investor" ON "investor_closings" USING btree ("investor_id") WHERE "investor_closings"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_investor_closings_outlet" ON "investor_closings" USING btree ("outlet_id");