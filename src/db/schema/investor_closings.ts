import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { outlets } from "./outlets";
import { users } from "./users";
import { investors } from "./investors";
import { creditors } from "./creditors";
import { journalEntries } from "./accounting";

/**
 * Sesi AE-268 — penutupan Mahakan: posisi akhir tiap investor.
 *
 * Saldo akhir = modal awal + bagi hasil yang sudah didapat (diinput manual,
 * karena bagi hasil lama tidak pernah tercatat di sistem). Tiap investor
 * memilih: diikhlaskan (modal dilepas) atau jadi hutang (masuk daftar
 * kreditur sebesar saldo akhir / nominal kesepakatan). "owner" = baris
 * uang owner sendiri, tidak ditawarkan.
 *
 * Satu baris aktif per investor. Setelah diproses (processed_at terisi)
 * angka dikunci; modal_at_process menyimpan modal sebelum ditutup.
 */
export const investorClosings = pgTable(
  "investor_closings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id),
    investorId: uuid("investor_id")
      .notNull()
      .references(() => investors.id),

    /** Bagi hasil yang sudah didapat investor (Rp, input manual). */
    bagiHasilAmount: bigint("bagi_hasil_amount", { mode: "number" })
      .notNull()
      .default(0),
    decision: text("decision", {
      enum: ["pending", "ikhlas", "hutang", "owner"],
    })
      .notNull()
      .default("pending"),
    /** Nominal hutang kalau beda dari saldo akhir (kesepakatan). NULL = saldo akhir. */
    debtAmountOverride: bigint("debt_amount_override", { mode: "number" }),
    notes: text("notes"),

    /* Diisi saat diproses. */
    modalAtProcess: bigint("modal_at_process", { mode: "number" }),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    processedBy: uuid("processed_by").references(() => users.id),
    journalEntryId: uuid("journal_entry_id").references(() => journalEntries.id),
    creditorId: uuid("creditor_id").references(() => creditors.id),

    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id),
    updatedBy: uuid("updated_by").references(() => users.id),
  },
  (t) => [
    uniqueIndex("ux_investor_closings_investor")
      .on(t.investorId)
      .where(sql`${t.deletedAt} IS NULL`),
    index("idx_investor_closings_outlet").on(t.outletId),
    check("ck_investor_closings_bagi_hasil_nonneg", sql`${t.bagiHasilAmount} >= 0`),
    check(
      "ck_investor_closings_debt_nonneg",
      sql`${t.debtAmountOverride} IS NULL OR ${t.debtAmountOverride} >= 0`,
    ),
  ],
);
