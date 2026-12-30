import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  timestamp,
  bigint,
  integer,
  boolean,
  date,
  index,
  unique,
  check,
} from "drizzle-orm/pg-core";
import { outlets } from "./outlets";
import { users } from "./users";
import { transactions } from "./transactions";
import { payrollPeriods } from "./hr";

export const expenseCategories = pgTable(
  "expense_categories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id),
    name: text("name").notNull(),
    isSystem: boolean("is_system").notNull().default(false),
    displayOrder: integer("display_order").notNull().default(0),

    /** Sesi U — Accounting tier: default account untuk expense yang pakai
     * kategori ini. Soft FK ke chart_of_accounts (asset bank/kas atau expense
     * 6xxx). UI selector di expense form fallback ke kategori default kalau
     * Owner skip pilihan account. NULL = fallback ke 6901 Lain-lain. */
    defaultAccountId: uuid("default_account_id"),

    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [unique("ux_expense_categories_outlet_name").on(t.outletId, t.name)],
);

export const expenses = pgTable(
  "expenses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id),

    expenseDate: date("expense_date").notNull(),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => expenseCategories.id),
    description: text("description").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    paymentMethod: text("payment_method", {
      enum: ["cash", "transfer", "other"],
    }).notNull(),
    receiptImageUrl: text("receipt_image_url"),

    refundedTransactionId: uuid("refunded_transaction_id").references(
      () => transactions.id,
    ),

    /** Sesi Q (Finance Q1): origin of this expense row.
     * - 'manual' = Owner/staff input via Kas section / POS petty cash
     * - 'purchase' = auto-created by purchase confirm (sesi O)
     * - 'payroll' = auto-created by payroll mark-paid (sesi Q)
     * - 'refund' = auto-created by transaction refund (counter-balance)
     * - 'internal_debt' = auto-created by talangan owner/pengelola (sesi
     *   AE-180). Jurnal di-post modul internal-debts (Cr 2170, BUKAN kas)
     *   — hook expense_create skip sourceType != 'manual'. Edit/hapus
     *   hanya via halaman Hutang Internal (reverse entry). */
    sourceType: text("source_type", {
      enum: ["manual", "purchase", "payroll", "refund", "internal_debt"],
    })
      .notNull()
      .default("manual"),
    payrollPeriodId: uuid("payroll_period_id").references(
      () => payrollPeriods.id,
    ),
    /** Soft FK ke purchases.id (no hard constraint to avoid circular import;
     * integrity maintained via reverse purchases.expense_id FK + app logic). */
    purchaseId: uuid("purchase_id"),

    /** Sesi U — Accounting tier: explicit account_id selector (Owner pick di
     * Admin → Kas → Tambah Pengeluaran). Override default dari category.
     * Soft FK ke chart_of_accounts. NULL = fallback ke category.defaultAccountId
     * → 6901 Lain-lain ultimate fallback. */
    accountId: uuid("account_id"),

    /** Sesi AE-69 — Bank account specific (soft FK bank_accounts).
     * Diisi kalau paymentMethod='transfer' or 'other' dan staff pilih
     * rekening tertentu (BCA Anisa 2515, BRI Owner, dll). Resolver di
     * mapping hook pakai bank_account.bankName untuk derive GL code.
     * NULL untuk method='cash' atau staff skip pilih. */
    bankAccountId: uuid("bank_account_id"),

    /** Sesi AE-227 — DARI MANA baris ini diinput, bukan siapa yang input.
     *
     * Arahan owner: "data input manual dari dashboard langsung mengurangi
     * pada POS kasir, jadi laporan dari kasir jangan diganggu sama dashboard
     * perhitungannya." Sebelum kolom ini, SEMUA pengeluaran tunai hari itu
     * memotong Kas Harusnya saat tutup shift — tidak peduli uangnya keluar
     * dari laci kasir atau dari brankas/rekening owner di back office.
     *
     * - 'pos'        = keluar dari LACI KASIR (Petty Cash di POS, refund POS).
     *                  Ikut mengurangi Kas Harusnya & Kas Tersedia.
     * - 'backoffice' = diinput dari dashboard (Kas, Pembelian, Payroll,
     *                  Hutang Internal). TIDAK PERNAH menyentuh laporan kasir.
     * - NULL         = baris LAMA sebelum sesi AE-227. Diperlakukan 'pos'
     *                  supaya angka shift yang sudah tertutup tidak berubah
     *                  surut — variance-nya sudah ter-persist dengan
     *                  perhitungan lama. JANGAN di-backfill tanpa perintah
     *                  owner.
     *
     * Aturan bacanya ada di `src/features/cash/drawer-origin.ts` — SEMUA
     * query yang menghitung isi laci WAJIB lewat helper itu. */
    entryOrigin: text("entry_origin", { enum: ["pos", "backoffice"] }),

    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    updatedBy: uuid("updated_by").references(() => users.id),
    deletedBy: uuid("deleted_by").references(() => users.id),
  },
  (t) => [
    index("idx_expenses_outlet_date").on(t.outletId, t.expenseDate),
    index("idx_expenses_category").on(t.categoryId),
    index("idx_expenses_source").on(t.sourceType, t.outletId, t.expenseDate),
    check("ck_expenses_amount_pos", sql`${t.amount} > 0`),
  ],
);

export const incomes = pgTable(
  "incomes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id),

    incomeDate: date("income_date").notNull(),
    description: text("description").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    paymentMethod: text("payment_method", {
      enum: ["cash", "transfer", "other"],
    }).notNull(),

    /** Sesi AE-69 — Bank account specific (soft FK bank_accounts). Sama
     * pattern dengan expenses.bankAccountId. */
    bankAccountId: uuid("bank_account_id"),

    /** Sesi AE-71 — Account GL revenue tujuan (soft FK chart_of_accounts).
     * Default fallback ke 4201 Pendapatan Lain-lain kalau NULL. Owner
     * pick di IncomeFormModal untuk pisahkan Sewa Ruang vs Titip Jual
     * vs Lain di Laporan Laba Rugi. */
    accountId: uuid("account_id"),

    /** Sesi AE-227 — pasangan `expenses.entry_origin`; aturan & alasannya
     * sama persis, cuma arahnya menambah kas bukan mengurangi. Pemasukan
     * yang diinput dari dashboard tidak boleh menaikkan Kas Harusnya kasir,
     * karena uangnya tidak masuk ke laci. NULL = baris lama = 'pos'. */
    entryOrigin: text("entry_origin", { enum: ["pos", "backoffice"] }),

    /** Sesi AE-270 — penjualan QRIS/EDC yang uangnya masuk bank tapi
     * transaksinya tidak pernah diinput di POS. NULL = pemasukan biasa.
     * SENGAJA bukan baris aggregator_settlements: settlement membersihkan
     * piutang dari penjualan POS, sedangkan di sini penjualannya sendiri yang
     * belum tercatat, jadi yang dibutuhkan jurnal Dr Bank / Cr Pendapatan. */
    cashlessChannel: text("cashless_channel", {
      enum: [
        "qris",
        "edc_bca",
        "edc_bni",
        "edc_bri",
        "edc_mandiri",
        "edc_other",
      ],
    }),

    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    updatedBy: uuid("updated_by").references(() => users.id),
    // Sesi AE-49 — audit trail untuk soft delete (parity dengan expenses).
    deletedBy: uuid("deleted_by").references(() => users.id),
  },
  (t) => [
    index("idx_incomes_outlet_date").on(t.outletId, t.incomeDate),
    check("ck_incomes_amount_pos", sql`${t.amount} > 0`),
  ],
);
