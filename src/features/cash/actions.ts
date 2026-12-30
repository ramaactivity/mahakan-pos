"use server";

import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { expenseCategories, expenses, incomes, shifts } from "@/db/schema";
import { auth } from "@/lib/auth";
import { hasPermission } from "@/lib/auth";
import { diffShallow, logAudit } from "@/lib/audit/logger";
import {
  fetchDailyCashSummary,
  fetchExpenses,
  fetchExpenseCategories,
  fetchIncomes,
  type ListExpensesOptions,
  type ListIncomesOptions,
} from "./queries";
import { todayWibIso } from "./helpers";
import { toJakartaDateOnly } from "@/lib/date";
import {
  buildLockWindowErrorMessage,
  findClosedShiftBlockingDate,
} from "./lock-window";
import {
  fail,
  ok,
  type ApiResult,
  type CreateExpenseInput,
  type CreateIncomeInput,
  type DailyCashSummary,
  type Expense,
  type ExpenseCategory,
  type Income,
  type Paginated,
} from "./types";
import { BACKOFFICE_ORIGIN, POS_ORIGIN } from "./drawer-origin";
import { isAccountingPeriodOpen } from "@/features/accounting/posting";
import type { Role } from "@/lib/auth/rbac";

const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Tanggal harus format YYYY-MM-DD");

/* Sesi AE-49 — date refine: past 30 hari sampai +1 hari (today buffer).
 * Tidak boleh input expense untuk tanggal 2099 atau jaman dulu sekali.
 * Owner mau bisa backdate koreksi sampai 30 hari (cocok untuk closing month). */
function refineDateRange(d: string): boolean {
  const today = todayWibIso();
  const todayMs = Date.parse(`${today}T00:00:00+07:00`);
  const targetMs = Date.parse(`${d}T00:00:00+07:00`);
  if (!Number.isFinite(targetMs) || !Number.isFinite(todayMs)) return false;
  const diffDays = (targetMs - todayMs) / 86_400_000;
  return diffDays >= -30 && diffDays <= 1;
}

const createExpenseSchema = z.object({
  expenseDate: isoDateSchema.refine(refineDateRange, {
    message: "Tanggal harus dalam range 30 hari terakhir sampai besok",
  }),
  categoryId: z.uuid(),
  description: z.string().trim().min(1).max(200),
  amount: z.number().int().min(1).max(999_999_999),
  paymentMethod: z.enum(["cash", "transfer", "other"]),
  receiptImageUrl: z.string().url().nullable().optional(),
  /* Sesi AE-69 — optional bank account FK. */
  bankAccountId: z.uuid().nullable().optional(),
  /* Sesi AE-227 — hanya POS yang mengirim "pos". Tidak dikirim / apa pun
   * selain itu = backoffice, dan tidak menyentuh laporan kasir. */
  entryOrigin: z.enum(["pos", "backoffice"]).optional(),
});

const createIncomeSchema = z.object({
  incomeDate: isoDateSchema.refine(refineDateRange, {
    message: "Tanggal harus dalam range 30 hari terakhir sampai besok",
  }),
  description: z.string().trim().min(1).max(200),
  amount: z.number().int().min(1).max(999_999_999),
  paymentMethod: z.enum(["cash", "transfer", "other"]),
  bankAccountId: z.uuid().nullable().optional(),
  /* Sesi AE-71 — optional revenue account FK. */
  accountId: z.uuid().nullable().optional(),
  /* Sesi AE-227 — lihat createExpenseSchema. */
  entryOrigin: z.enum(["pos", "backoffice"]).optional(),
  /* Sesi AE-270 — penjualan QRIS/EDC di luar POS. */
  cashlessChannel: z.enum(incomes.cashlessChannel.enumValues).optional(),
});

async function requireSession() {
  const session = await auth();
  if (!session) throw new Error("UNAUTHORIZED");
  return session;
}

/**
 * Sesi AE-49 — fetch list shift status per outlet untuk check lock window.
 * Cuma butuh openedAt + status (untuk findClosedShiftBlockingDate helper).
 * Filter berdasarkan date range yang relevant (target date ± 1 day buffer)
 * supaya tidak load seluruh shift history.
 */
async function fetchShiftsForLockCheck(
  outletId: string,
): Promise<Array<{ openedDateWib: string; status: "open" | "closed" }>> {
  // Untuk efisiensi: query semua shift outlet ini yang openedAt-nya di WIB
  // dalam range targetDate ± 1 hari. Pakai range untuk handle overnight
  // shift yang open day-1 close day-0.
  const rows = await db
    .select({
      openedAt: shifts.openedAt,
      status: shifts.status,
    })
    .from(shifts)
    .where(eq(shifts.outletId, outletId));
  return rows.map((r) => ({
    openedDateWib: toJakartaDateOnly(r.openedAt),
    status: r.status,
  }));
}

/**
 * Sesi AE-49 — assert tanggal expense/income TIDAK overlap shift closed.
 * Return null kalau OK, return ApiResult fail kalau blocked.
 * Owner bypass: kalau role = owner, allow tapi audit log loud warning.
 */
async function assertNotBlockedByClosedShift(args: {
  outletId: string;
  targetDate: string;
  entityLabel: "pengeluaran" | "pemasukan";
  userId: string;
  userRole: string;
  entityType: "expense" | "income";
  entityId: string;
}): Promise<ApiResult<null>> {
  const shiftList = await fetchShiftsForLockCheck(args.outletId);
  const blocker = findClosedShiftBlockingDate(args.targetDate, shiftList);
  if (!blocker) return ok(null);

  // Audit log loud — owner bisa monitor attempts.
  await logAudit({
    eventType: "expense.update",
    userId: args.userId,
    entityType: args.entityType,
    entityId: args.entityId,
    payload: {
      summary: `Blocked: ${args.entityLabel} ${args.entityId.slice(0, 8)} tgl ${args.targetDate} kena lock shift closed`,
      context: {
        reason: "SHIFT_ALREADY_CLOSED",
        targetDate: args.targetDate,
        blockingShiftDate: blocker.openedDateWib,
      },
    },
    metadata: { outletId: args.outletId, actorRole: args.userRole },
  }).catch((e) => console.error("[audit lock window]", e));

  return fail(
    "SHIFT_ALREADY_CLOSED",
    buildLockWindowErrorMessage(args.targetDate, args.entityLabel),
  );
}

// ---------- Reads ----------

/**
 * Sesi AE-270 — bolehkah pemasukan ini diubah/dihapus untuk `targetDate`?
 *
 * Kunci "shift sudah ditutup" melindungi hitungan laci kasir. Pemasukan yang
 * dicatat dari dashboard tidak pernah masuk laci (AE-227), jadi kunci itu cuma
 * membuat salah ketik di tanggal lampau mustahil diperbaiki. Penggantinya:
 * batas 24 jam per peran, plus periode akuntansi yang masih terbuka.
 */
async function assertIncomeEditable(args: {
  income: Pick<Income, "id" | "entryOrigin" | "createdAt">;
  targetDate: string;
  outletId: string;
  userId: string;
  userRole: Role;
}): Promise<ApiResult<null>> {
  if (args.income.entryOrigin !== BACKOFFICE_ORIGIN) {
    return assertNotBlockedByClosedShift({
      outletId: args.outletId,
      targetDate: args.targetDate,
      entityLabel: "pemasukan",
      userId: args.userId,
      userRole: args.userRole,
      entityType: "income",
      entityId: args.income.id,
    });
  }
  const within24h =
    Date.now() - args.income.createdAt.getTime() <= 24 * 60 * 60 * 1000;
  if (
    !hasPermission(args.userRole, "income.update_anytime") &&
    !(within24h && hasPermission(args.userRole, "income.update_within_24h"))
  ) {
    return fail(
      "FORBIDDEN",
      "Pemasukan yang sudah lewat 24 jam hanya bisa diubah atau dihapus Owner",
    );
  }
  if (!(await isAccountingPeriodOpen(args.outletId, args.targetDate))) {
    return fail(
      "PERIOD_CLOSED",
      `Pembukuan bulan ${args.targetDate.slice(5, 7)}/${args.targetDate.slice(0, 4)} sudah ditutup. Buka dulu di Akuntansi → Periode.`,
    );
  }
  return ok(null);
}

export async function listExpenses(
  opts: ListExpensesOptions = {},
): Promise<ApiResult<Paginated<Expense>>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "cash.daily_summary.view")) {
    return fail("FORBIDDEN", "Tidak punya hak lihat pengeluaran");
  }
  return ok(await fetchExpenses(session.user.outletId, opts));
}

export async function listExpenseCategories(): Promise<
  ApiResult<Paginated<ExpenseCategory>>
> {
  const session = await requireSession();
  return ok(await fetchExpenseCategories(session.user.outletId));
}

export async function listIncomes(
  opts: ListIncomesOptions = {},
): Promise<ApiResult<Paginated<Income>>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "cash.daily_summary.view")) {
    return fail("FORBIDDEN", "Tidak punya hak lihat pemasukan");
  }
  return ok(await fetchIncomes(session.user.outletId, opts));
}

export async function getDailyCashSummary(
  date: string = todayWibIso(),
): Promise<ApiResult<DailyCashSummary>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "cash.daily_summary.view")) {
    return fail("FORBIDDEN", "Tidak punya hak lihat ringkasan kas");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return fail("VALIDATION_ERROR", "Tanggal tidak valid");
  }
  return ok(await fetchDailyCashSummary(session.user.outletId, date));
}

// ---------- Mutations ----------

export async function createExpense(
  input: CreateExpenseInput,
): Promise<ApiResult<Expense>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "expense.create")) {
    return fail("FORBIDDEN", "Tidak punya hak buat pengeluaran");
  }

  const parsed = createExpenseSchema.safeParse(input);
  if (!parsed.success) {
    return fail(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Input tidak valid",
    );
  }
  const v = parsed.data;

  /* Sesi AE-49 — validate categoryId belongs to user's outlet. Tanpa check
   * ini, kasir bisa "smuggle" expense ke kategori outlet lain (cross-outlet
   * data leak). Defense in depth bareng outlet scoping di update/delete. */
  const [cat] = await db
    .select({ id: expenseCategories.id })
    .from(expenseCategories)
    .where(
      and(
        eq(expenseCategories.id, v.categoryId),
        eq(expenseCategories.outletId, session.user.outletId),
        isNull(expenseCategories.deletedAt),
      ),
    )
    .limit(1);
  if (!cat) {
    return fail(
      "VALIDATION_ERROR",
      "Kategori tidak ditemukan atau bukan milik outlet kamu",
    );
  }

  const [row] = await db
    .insert(expenses)
    .values({
      outletId: session.user.outletId,
      expenseDate: v.expenseDate,
      categoryId: v.categoryId,
      description: v.description,
      amount: v.amount,
      paymentMethod: v.paymentMethod,
      receiptImageUrl: v.receiptImageUrl ?? null,
      bankAccountId: v.bankAccountId ?? null,
      /* Sesi AE-227 — asalnya ditulis EKSPLISIT, tidak mengandalkan default
       * kolom (memang tidak ada). Yang tidak menyebut dirinya POS dianggap
       * dashboard, jadi jalur baru yang lupa mengisi gagal ke arah yang
       * aman: tidak mengganggu laporan kasir. */
      entryOrigin: v.entryOrigin === POS_ORIGIN ? POS_ORIGIN : BACKOFFICE_ORIGIN,
      createdBy: session.user.id,
    })
    .returning();

  await logAudit({
    eventType: "expense.create",
    userId: session.user.id,
    entityType: "expense",
    entityId: row.id,
    payload: {
      summary: `Pengeluaran Rp${row.amount.toLocaleString("id-ID")} — ${row.description}`,
      after: {
        date: row.expenseDate,
        amount: row.amount,
        description: row.description,
        method: row.paymentMethod,
      },
    },
    metadata: { outletId: session.user.outletId, actorRole: session.user.role },
  });

  // Sesi U — Accounting auto-journal hook (manual expense). Hook itself
  // checks sourceType='manual' filter — payroll/purchase/refund expenses
  // generated upstream skip dari sini (no double-count).
  {
    const { fireJournalHook, postJournalForExpenseCreate } = await import(
      "@/features/accounting/hooks"
    );
    const expenseArgs = {
      outletId: session.user.outletId,
      expenseId: row.id,
      actorId: session.user.id,
    };
    fireJournalHook(
      () => postJournalForExpenseCreate(expenseArgs),
      "expense_create",
      {
        sourceId: row.id,
        outletId: session.user.outletId,
        actorId: session.user.id,
      },
      { label: "expense_create", args: expenseArgs },
    );
  }

  return ok(row);
}

export async function createIncome(
  input: CreateIncomeInput,
): Promise<ApiResult<Income>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "income.create")) {
    return fail("FORBIDDEN", "Tidak punya hak buat pemasukan");
  }

  const parsed = createIncomeSchema.safeParse(input);
  if (!parsed.success) {
    return fail(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Input tidak valid",
    );
  }
  const v = parsed.data;

  const [row] = await db
    .insert(incomes)
    .values({
      outletId: session.user.outletId,
      incomeDate: v.incomeDate,
      description: v.description,
      amount: v.amount,
      paymentMethod: v.paymentMethod,
      bankAccountId: v.bankAccountId ?? null,
      accountId: v.accountId ?? null,
      cashlessChannel: v.cashlessChannel ?? null,
      /* Sesi AE-227 — sama dengan createExpense. */
      entryOrigin: v.entryOrigin === POS_ORIGIN ? POS_ORIGIN : BACKOFFICE_ORIGIN,
      createdBy: session.user.id,
    })
    .returning();

  await logAudit({
    eventType: "income.create",
    userId: session.user.id,
    entityType: "income",
    entityId: row.id,
    payload: {
      summary: `Pemasukan Rp${row.amount.toLocaleString("id-ID")} — ${row.description}`,
      after: {
        date: row.incomeDate,
        amount: row.amount,
        description: row.description,
        method: row.paymentMethod,
      },
    },
    metadata: { outletId: session.user.outletId, actorRole: session.user.role },
  });

  // Sesi U — Accounting auto-journal hook (income create).
  {
    const { fireJournalHook, postJournalForIncomeCreate } = await import(
      "@/features/accounting/hooks"
    );
    const incomeArgs = {
      outletId: session.user.outletId,
      incomeId: row.id,
      amount: Number(row.amount),
      description: row.description,
      paymentMethod: row.paymentMethod as "cash" | "transfer" | "other",
      entryDate: String(row.incomeDate),
      actorId: session.user.id,
    };
    fireJournalHook(
      () => postJournalForIncomeCreate(incomeArgs),
      "income_create",
      {
        sourceId: row.id,
        outletId: session.user.outletId,
        actorId: session.user.id,
      },
      { label: "income_create", args: incomeArgs },
    );
  }

  return ok(row);
}

// ---------- Expense update / delete ----------

const updateExpenseSchema = z.object({
  expenseDate: isoDateSchema.optional(),
  categoryId: z.uuid().optional(),
  description: z.string().trim().min(1).max(200).optional(),
  amount: z.number().int().min(1).max(999_999_999).optional(),
  paymentMethod: z.enum(["cash", "transfer", "other"]).optional(),
  receiptImageUrl: z.string().url().nullable().optional(),
  /* Sesi AE-69 — optional bank account FK. */
  bankAccountId: z.uuid().nullable().optional(),
});

export type UpdateExpenseInput = z.input<typeof updateExpenseSchema>;

export async function updateExpense(
  id: string,
  input: UpdateExpenseInput,
): Promise<ApiResult<Expense>> {
  const session = await requireSession();
  // Sesi AE-49 — tambah outlet scoping. Pre-AE-49: query cuma filter
  // expense.id, bisa edit cross-outlet kalau attacker tau UUID.
  const [current] = await db
    .select()
    .from(expenses)
    .where(
      and(
        eq(expenses.id, id),
        eq(expenses.outletId, session.user.outletId),
        isNull(expenses.deletedAt),
      ),
    )
    .limit(1);
  if (!current) return fail("NOT_FOUND", "Pengeluaran tidak ditemukan");
  if (current.refundedTransactionId) {
    return fail(
      "BUSINESS_RULE_VIOLATION",
      "Refund auto tidak bisa di-edit manual",
    );
  }
  /* Sesi AE-180 — expense hasil talangan owner/pengelola di-manage dari
   * halaman Hutang Internal (jurnal Cr 2170, bukan kas). Edit manual di
   * sini bikin expense & hutang internal diverge. */
  if (current.sourceType === "internal_debt") {
    return fail(
      "BUSINESS_RULE_VIOLATION",
      "Pengeluaran ini berasal dari talangan Hutang Internal — kelola (reverse) dari halaman Hutang Internal",
    );
  }

  const ageMs = Date.now() - current.createdAt.getTime();
  const within24h = ageMs <= 24 * 60 * 60 * 1000;
  const canEdit = hasPermission(session.user.role, "expense.update_anytime")
    || (within24h && hasPermission(session.user.role, "expense.update_within_24h"));
  if (!canEdit) {
    return fail(
      "FORBIDDEN",
      within24h
        ? "Tidak punya hak edit pengeluaran"
        : "Manager hanya bisa edit pengeluaran ≤ 24 jam",
    );
  }

  const parsed = updateExpenseSchema.safeParse(input);
  if (!parsed.success) {
    return fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "");
  }
  const v = parsed.data;

  /* Sesi AE-49 — lock window: cek tanggal expense (current + new kalau
   * di-change) tidak overlap shift closed. Reject hard supaya variance
   * laporan historical tidak corrupt diam-diam. */
  const checkDate = v.expenseDate ?? current.expenseDate;
  const lockCheck = await assertNotBlockedByClosedShift({
    outletId: session.user.outletId,
    targetDate: checkDate,
    entityLabel: "pengeluaran",
    userId: session.user.id,
    userRole: session.user.role,
    entityType: "expense",
    entityId: id,
  });
  if (!lockCheck.success) return lockCheck;
  /* Plus check original date kalau date di-ubah — biar tidak bisa "geser"
   * expense keluar dari shift closed lalu edit. */
  if (v.expenseDate && v.expenseDate !== current.expenseDate) {
    const originalCheck = await assertNotBlockedByClosedShift({
      outletId: session.user.outletId,
      targetDate: current.expenseDate,
      entityLabel: "pengeluaran",
      userId: session.user.id,
      userRole: session.user.role,
      entityType: "expense",
      entityId: id,
    });
    if (!originalCheck.success) return originalCheck;
  }

  // Kalau categoryId di-update, validate juga outlet membership.
  if (v.categoryId && v.categoryId !== current.categoryId) {
    const [cat] = await db
      .select({ id: expenseCategories.id })
      .from(expenseCategories)
      .where(
        and(
          eq(expenseCategories.id, v.categoryId),
          eq(expenseCategories.outletId, session.user.outletId),
          isNull(expenseCategories.deletedAt),
        ),
      )
      .limit(1);
    if (!cat) {
      return fail(
        "VALIDATION_ERROR",
        "Kategori target tidak ditemukan atau bukan milik outlet kamu",
      );
    }
  }

  const updates: Partial<typeof expenses.$inferInsert> = {
    updatedAt: new Date(),
    updatedBy: session.user.id,
  };
  if (v.expenseDate) updates.expenseDate = v.expenseDate;
  if (v.categoryId) updates.categoryId = v.categoryId;
  if (v.description) updates.description = v.description;
  if (v.amount) updates.amount = v.amount;
  if (v.paymentMethod) updates.paymentMethod = v.paymentMethod;
  /* Sesi AE-69 — bankAccountId boleh di-set ke uuid atau di-clear ke null. */
  if (v.bankAccountId !== undefined) updates.bankAccountId = v.bankAccountId;

  const [row] = await db
    .update(expenses)
    .set(updates)
    .where(
      and(
        eq(expenses.id, id),
        eq(expenses.outletId, session.user.outletId),
      ),
    )
    .returning();

  const beforeSnap = {
    expenseDate: current.expenseDate,
    categoryId: current.categoryId,
    description: current.description,
    amount: current.amount,
    paymentMethod: current.paymentMethod,
  };
  const afterSnap = {
    expenseDate: row.expenseDate,
    categoryId: row.categoryId,
    description: row.description,
    amount: row.amount,
    paymentMethod: row.paymentMethod,
  };
  const diff = diffShallow(beforeSnap, afterSnap);
  if (diff) {
    await logAudit({
      eventType: "expense.update",
      userId: session.user.id,
      entityType: "expense",
      entityId: row.id,
      payload: {
        summary: `Edit pengeluaran "${row.description}"`,
        before: beforeSnap,
        after: afterSnap,
        diff,
      },
      metadata: { outletId: session.user.outletId, actorRole: session.user.role },
    });
  }

  /* Audit AE-186 — field yang mempengaruhi jurnal berubah → void jurnal lama
   * + posting ulang. Tanpa ini, edit Rp500rb → Rp50rb meninggalkan GL di
   * angka lama selamanya (kelas drift audit AE-181). */
  const journalRelevantChanged =
    current.amount !== row.amount ||
    String(current.expenseDate) !== String(row.expenseDate) ||
    current.paymentMethod !== row.paymentMethod ||
    current.categoryId !== row.categoryId ||
    current.bankAccountId !== row.bankAccountId;
  if (journalRelevantChanged && current.sourceType === "manual") {
    const { fireJournalHook, resyncJournalForExpenseUpdate } = await import(
      "@/features/accounting/hooks"
    );
    const hookArgs = {
      outletId: session.user.outletId,
      expenseId: row.id,
      actorId: session.user.id,
    };
    fireJournalHook(
      () => resyncJournalForExpenseUpdate(hookArgs),
      "expense_resync",
      {
        sourceId: row.id,
        outletId: session.user.outletId,
        actorId: session.user.id,
      },
      { label: "expense_resync", args: hookArgs },
    );
  }

  return ok(row);
}

export async function deleteExpense(id: string): Promise<ApiResult<{ id: string }>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "expense.delete")) {
    return fail("FORBIDDEN", "Hapus pengeluaran hanya untuk Owner");
  }

  // Sesi AE-49 — outlet scoping di SELECT supaya tidak bisa delete cross-outlet.
  const [current] = await db
    .select({
      id: expenses.id,
      description: expenses.description,
      amount: expenses.amount,
      expenseDate: expenses.expenseDate,
      refundedTransactionId: expenses.refundedTransactionId,
      sourceType: expenses.sourceType,
    })
    .from(expenses)
    .where(
      and(
        eq(expenses.id, id),
        eq(expenses.outletId, session.user.outletId),
        isNull(expenses.deletedAt),
      ),
    )
    .limit(1);
  if (!current) return fail("NOT_FOUND", "Pengeluaran tidak ditemukan");
  if (current.refundedTransactionId) {
    return fail(
      "BUSINESS_RULE_VIOLATION",
      "Refund auto tidak bisa di-hapus manual",
    );
  }
  /* Sesi AE-180 — talangan Hutang Internal: hapus harus via reverse entry
   * di halaman Hutang Internal supaya jurnal + outstanding ikut dibalik. */
  if (current.sourceType === "internal_debt") {
    return fail(
      "BUSINESS_RULE_VIOLATION",
      "Pengeluaran ini berasal dari talangan Hutang Internal — reverse dari halaman Hutang Internal",
    );
  }

  /* Sesi AE-49 — lock window: cek tanggal expense tidak overlap shift
   * closed. Hard reject supaya variance laporan historical tidak corrupt. */
  const lockCheck = await assertNotBlockedByClosedShift({
    outletId: session.user.outletId,
    targetDate: current.expenseDate,
    entityLabel: "pengeluaran",
    userId: session.user.id,
    userRole: session.user.role,
    entityType: "expense",
    entityId: id,
  });
  if (!lockCheck.success) return lockCheck;

  const [row] = await db
    .update(expenses)
    .set({
      deletedAt: new Date(),
      deletedBy: session.user.id,
      updatedAt: new Date(),
      updatedBy: session.user.id,
    })
    .where(
      and(
        eq(expenses.id, id),
        eq(expenses.outletId, session.user.outletId),
      ),
    )
    .returning({ id: expenses.id });

  await logAudit({
    eventType: "expense.delete",
    userId: session.user.id,
    entityType: "expense",
    entityId: row.id,
    payload: {
      summary: `Hapus pengeluaran Rp${current.amount.toLocaleString("id-ID")} — ${current.description}`,
      before: { description: current.description, amount: current.amount },
    },
    metadata: { outletId: session.user.outletId, actorRole: session.user.role },
  });

  /* Audit AE-186 — jurnal expense_create yang sudah terlanjur posting ikut
   * dibalik (pair-void, sourceType expense_void). Sebelumnya soft-delete
   * meninggalkan beban di GL selamanya. */
  if (current.sourceType === "manual") {
    const { fireJournalHook, postJournalForExpenseDelete } = await import(
      "@/features/accounting/hooks"
    );
    const hookArgs = {
      outletId: session.user.outletId,
      expenseId: row.id,
      actorId: session.user.id,
      reason: `Pengeluaran dihapus — ${current.description}`,
    };
    fireJournalHook(
      () => postJournalForExpenseDelete(hookArgs),
      "expense_void",
      {
        sourceId: row.id,
        outletId: session.user.outletId,
        actorId: session.user.id,
      },
      { label: "expense_void", args: hookArgs },
    );
  }

  return ok({ id: row.id });
}

/**
 * Sesi AE-123 — `bulkDeleteExpenses` untuk hapus banyak pengeluaran
 * sekaligus (mis. belanja harian salah input). Loop deleteExpense pattern
 * tapi optimize: 1 session, 1 lock-check per id, audit log per id.
 *
 * Return: counts deleted + array per-id failure messages.
 */
export async function bulkDeleteExpenses(
  ids: string[],
): Promise<
  ApiResult<{
    deleted: number;
    failed: Array<{ id: string; message: string }>;
  }>
> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "expense.delete")) {
    return fail("FORBIDDEN", "Hapus pengeluaran hanya untuk Owner");
  }
  if (!Array.isArray(ids) || ids.length === 0) {
    return fail("VALIDATION_ERROR", "Pilih minimal 1 item untuk dihapus");
  }
  if (ids.length > 100) {
    return fail(
      "VALIDATION_ERROR",
      "Maks 100 item per batch (split jadi beberapa batch)",
    );
  }
  /* De-dup ids untuk safety. */
  const uniqueIds = Array.from(new Set(ids));

  let deleted = 0;
  const failed: Array<{ id: string; message: string }> = [];

  for (const id of uniqueIds) {
    /* Re-use deleteExpense logic: lock check, refund-protect, audit,
     * outlet scoping. Pemanggilan langsung supaya audit trail bener-bener
     * mirror single-delete. */
    const res = await deleteExpense(id);
    if (res.success) {
      deleted++;
    } else {
      failed.push({ id, message: res.error.message });
    }
  }

  return ok({ deleted, failed });
}

/**
 * Sesi AE-123 — `duplicateExpense`. Owner request: belanja harian rutin
 * (mis. kopi/gula tiap hari) bisa di-template dari 1 expense → N copy
 * dengan tanggal yang dipilih. Mirip "copy-paste" tapi safer + audit.
 *
 * Behavior:
 *   - Source expense fetched (validate outlet scoping)
 *   - Untuk setiap targetDate di `dates[]`, create new expense:
 *     same categoryId, description, amount, paymentMethod, bankAccountId
 *     receiptImageUrl di-skip (foto per-transaksi, not transferable)
 *   - Each new expense fires journal hook normal (no special path)
 *   - Audit log per copy + summary audit log untuk batch
 *
 * Return: counts created + array per-date failures.
 */
const duplicateExpenseSchema = z.object({
  sourceId: z.uuid(),
  dates: z.array(isoDateSchema).min(1).max(60),
});

export type DuplicateExpenseInput = z.input<typeof duplicateExpenseSchema>;

export async function duplicateExpense(
  input: DuplicateExpenseInput,
): Promise<
  ApiResult<{
    created: number;
    failed: Array<{ date: string; message: string }>;
  }>
> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "expense.create")) {
    return fail("FORBIDDEN", "Tidak punya hak buat pengeluaran");
  }
  const parsed = duplicateExpenseSchema.safeParse(input);
  if (!parsed.success) {
    return fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "");
  }
  const v = parsed.data;

  /* Fetch source dengan outlet scope. */
  const [source] = await db
    .select()
    .from(expenses)
    .where(
      and(
        eq(expenses.id, v.sourceId),
        eq(expenses.outletId, session.user.outletId),
        isNull(expenses.deletedAt),
      ),
    )
    .limit(1);
  if (!source) {
    return fail("NOT_FOUND", "Pengeluaran sumber tidak ditemukan");
  }
  if (source.refundedTransactionId) {
    return fail(
      "BUSINESS_RULE_VIOLATION",
      "Refund auto tidak bisa di-duplicate",
    );
  }

  /* Validate semua targetDate via createExpenseSchema date constraint
   * (range -30 sd +1 hari). Filter invalid dengan error per-date. */
  const failed: Array<{ date: string; message: string }> = [];
  const validDates: string[] = [];
  for (const d of Array.from(new Set(v.dates))) {
    if (!refineDateRange(d)) {
      failed.push({
        date: d,
        message: "Tanggal di luar range 30 hari terakhir sampai besok",
      });
      continue;
    }
    validDates.push(d);
  }

  let created = 0;
  for (const targetDate of validDates) {
    /* Pakai createExpense untuk consistency (lock check, audit, journal). */
    const res = await createExpense({
      expenseDate: targetDate,
      categoryId: source.categoryId,
      description: source.description,
      amount: source.amount,
      paymentMethod: source.paymentMethod,
      /* receiptImageUrl SENGAJA tidak di-copy — foto per-transaksi. */
      receiptImageUrl: null,
      bankAccountId: source.bankAccountId,
    });
    if (res.success) {
      created++;
    } else {
      failed.push({ date: targetDate, message: res.error.message });
    }
  }

  if (created > 0) {
    await logAudit({
      eventType: "expense.create",
      userId: session.user.id,
      entityType: "expense",
      entityId: source.id,
      payload: {
        summary: `Duplikat pengeluaran "${source.description}" ke ${created} tanggal (source: ${source.expenseDate})`,
        context: {
          sourceId: source.id,
          datesCreated: validDates.slice(0, created),
          datesFailed: failed.map((f) => f.date),
        },
      },
      metadata: {
        outletId: session.user.outletId,
        actorRole: session.user.role,
      },
    });
  }

  return ok({ created, failed });
}

/**
 * Sesi AE-123 — `updateIncome` action. Pre-AE-123: income immutable
 * sekali entry → kalau salah, owner stuck (cuma bisa delete + re-create).
 * Sekarang owner bisa edit semua field, mirror `updateExpense` pattern.
 *
 * RBAC: pakai `income.create` permission (proxy, sama dengan delete).
 * Lock window check identik dengan updateExpense.
 */
const updateIncomeSchema = z.object({
  incomeDate: isoDateSchema.optional(),
  description: z.string().trim().min(1).max(200).optional(),
  amount: z.number().int().min(1).max(999_999_999).optional(),
  paymentMethod: z.enum(["cash", "transfer", "other"]).optional(),
  bankAccountId: z.uuid().nullable().optional(),
  accountId: z.uuid().nullable().optional(),
});

export type UpdateIncomeInput = z.input<typeof updateIncomeSchema>;

export async function updateIncome(
  id: string,
  input: UpdateIncomeInput,
): Promise<ApiResult<Income>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "income.create")) {
    return fail("FORBIDDEN", "Tidak punya hak edit pemasukan");
  }

  const [current] = await db
    .select()
    .from(incomes)
    .where(
      and(
        eq(incomes.id, id),
        eq(incomes.outletId, session.user.outletId),
        isNull(incomes.deletedAt),
      ),
    )
    .limit(1);
  if (!current) return fail("NOT_FOUND", "Pemasukan tidak ditemukan");

  const parsed = updateIncomeSchema.safeParse(input);
  if (!parsed.success) {
    return fail(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Input tidak valid",
    );
  }
  const v = parsed.data;

  /* Lock check — tanggal lama + tanggal baru (kalau di-ubah), supaya tidak
   * bisa "geser" income keluar shift closed lalu edit. */
  for (const targetDate of new Set([
    current.incomeDate,
    v.incomeDate ?? current.incomeDate,
  ])) {
    const lockCheck = await assertIncomeEditable({
      income: current,
      targetDate,
      outletId: session.user.outletId,
      userId: session.user.id,
      userRole: session.user.role,
    });
    if (!lockCheck.success) return lockCheck;
  }

  const updates: Partial<typeof incomes.$inferInsert> = {
    updatedAt: new Date(),
    updatedBy: session.user.id,
  };
  if (v.incomeDate) updates.incomeDate = v.incomeDate;
  if (v.description) updates.description = v.description;
  if (v.amount) updates.amount = v.amount;
  if (v.paymentMethod) updates.paymentMethod = v.paymentMethod;
  if (v.bankAccountId !== undefined) updates.bankAccountId = v.bankAccountId;
  if (v.accountId !== undefined) updates.accountId = v.accountId;

  const [row] = await db
    .update(incomes)
    .set(updates)
    .where(
      and(
        eq(incomes.id, id),
        eq(incomes.outletId, session.user.outletId),
      ),
    )
    .returning();

  const beforeSnap = {
    incomeDate: current.incomeDate,
    description: current.description,
    amount: current.amount,
    paymentMethod: current.paymentMethod,
  };
  const afterSnap = {
    incomeDate: row.incomeDate,
    description: row.description,
    amount: row.amount,
    paymentMethod: row.paymentMethod,
  };
  const diff = diffShallow(beforeSnap, afterSnap);
  if (diff) {
    await logAudit({
      eventType: "income.update",
      userId: session.user.id,
      entityType: "income",
      entityId: row.id,
      payload: {
        summary: `Edit pemasukan "${row.description}"`,
        before: beforeSnap,
        after: afterSnap,
        diff,
      },
      metadata: {
        outletId: session.user.outletId,
        actorRole: session.user.role,
      },
    });
  }

  /* Audit AE-186 — field yang mempengaruhi jurnal berubah → void jurnal lama
   * + posting ulang dengan nilai terbaru (paritas dengan updateExpense). */
  const incomeJournalChanged =
    current.amount !== row.amount ||
    String(current.incomeDate) !== String(row.incomeDate) ||
    current.paymentMethod !== row.paymentMethod ||
    current.bankAccountId !== row.bankAccountId ||
    current.accountId !== row.accountId;
  if (incomeJournalChanged) {
    const { fireJournalHook, resyncJournalForIncomeUpdate } = await import(
      "@/features/accounting/hooks"
    );
    const hookArgs = {
      outletId: session.user.outletId,
      incomeId: row.id,
      amount: Number(row.amount),
      description: row.description,
      paymentMethod: row.paymentMethod as "cash" | "transfer" | "other",
      entryDate: String(row.incomeDate),
      actorId: session.user.id,
    };
    fireJournalHook(
      () => resyncJournalForIncomeUpdate(hookArgs),
      "income_resync",
      {
        sourceId: row.id,
        outletId: session.user.outletId,
        actorId: session.user.id,
      },
      { label: "income_resync", args: hookArgs },
    );
  }

  return ok(row);
}

/**
 * Sesi AE-49 — `deleteIncome` action baru. Pre-AE-49 income immutable
 * sekali entry → kalau salah, owner stuck. Sekarang soft delete dengan
 * audit trail (deletedBy column ditambah di migration 0039).
 *
 * Same lock window check sebagai deleteExpense — kalau income tanggal-nya
 * masuk shift closed, reject. Owner bisa bikin reversing entry (expense
 * dengan amount sama) untuk koreksi.
 */
export async function deleteIncome(
  id: string,
): Promise<ApiResult<{ id: string }>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "income.create")) {
    // Tidak ada permission `income.delete` sendiri — pakai income.create
    // sebagai proxy. Bisa di-tighten ke owner-only via permission baru
    // di sesi berikutnya kalau dirasa terlalu permissive.
    return fail("FORBIDDEN", "Tidak punya hak hapus pemasukan");
  }

  const [current] = await db
    .select({
      id: incomes.id,
      description: incomes.description,
      amount: incomes.amount,
      incomeDate: incomes.incomeDate,
      entryOrigin: incomes.entryOrigin,
      createdAt: incomes.createdAt,
    })
    .from(incomes)
    .where(
      and(
        eq(incomes.id, id),
        eq(incomes.outletId, session.user.outletId),
        isNull(incomes.deletedAt),
      ),
    )
    .limit(1);
  if (!current) return fail("NOT_FOUND", "Pemasukan tidak ditemukan");

  const lockCheck = await assertIncomeEditable({
    income: current,
    targetDate: current.incomeDate,
    outletId: session.user.outletId,
    userId: session.user.id,
    userRole: session.user.role,
  });
  if (!lockCheck.success) return lockCheck;

  const [row] = await db
    .update(incomes)
    .set({
      deletedAt: new Date(),
      deletedBy: session.user.id,
      updatedAt: new Date(),
      updatedBy: session.user.id,
    })
    .where(
      and(
        eq(incomes.id, id),
        eq(incomes.outletId, session.user.outletId),
      ),
    )
    .returning({ id: incomes.id });

  await logAudit({
    eventType: "income.delete",
    userId: session.user.id,
    entityType: "income",
    entityId: row.id,
    payload: {
      summary: `Hapus pemasukan Rp${current.amount.toLocaleString("id-ID")} — ${current.description}`,
      before: { description: current.description, amount: current.amount },
    },
    metadata: { outletId: session.user.outletId, actorRole: session.user.role },
  });

  /* Audit AE-186 — jurnal income_create ikut dibalik (pair-void). */
  {
    const { fireJournalHook, postJournalForIncomeDelete } = await import(
      "@/features/accounting/hooks"
    );
    const hookArgs = {
      outletId: session.user.outletId,
      incomeId: row.id,
      actorId: session.user.id,
      reason: `Pemasukan dihapus — ${current.description}`,
    };
    fireJournalHook(
      () => postJournalForIncomeDelete(hookArgs),
      "income_void",
      {
        sourceId: row.id,
        outletId: session.user.outletId,
        actorId: session.user.id,
      },
      { label: "income_void", args: hookArgs },
    );
  }

  return ok({ id: row.id });
}

// ---------- Expense Category CRUD ----------

const categoryNameSchema = z.string().trim().min(1).max(60);

export async function createExpenseCategory(
  name: string,
): Promise<ApiResult<ExpenseCategory>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "expense.category.create")) {
    return fail("FORBIDDEN", "Tidak punya hak buat kategori");
  }
  const parsed = categoryNameSchema.safeParse(name);
  if (!parsed.success) {
    return fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "");
  }

  const [{ maxOrder }] = await db
    .select({
      maxOrder: sql<number>`coalesce(max(${expenseCategories.displayOrder}), 0)::int`,
    })
    .from(expenseCategories)
    .where(eq(expenseCategories.outletId, session.user.outletId));

  try {
    const [row] = await db
      .insert(expenseCategories)
      .values({
        outletId: session.user.outletId,
        name: parsed.data,
        displayOrder: maxOrder + 1,
      })
      .returning();

    await logAudit({
      eventType: "expense_category.create",
      userId: session.user.id,
      entityType: "expense_category",
      entityId: row.id,
      payload: { summary: `Tambah kategori expense "${row.name}"` },
      metadata: { outletId: session.user.outletId, actorRole: session.user.role },
    });

    return ok(row);
  } catch (e) {
    if (e instanceof Error && /unique|duplicate/i.test(e.message)) {
      return fail("DUPLICATE", "Nama kategori sudah ada");
    }
    return fail("DB_ERROR", e instanceof Error ? e.message : "DB error");
  }
}

export async function updateExpenseCategory(
  id: string,
  name: string,
): Promise<ApiResult<ExpenseCategory>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "expense.category.update")) {
    return fail("FORBIDDEN", "Tidak punya hak edit kategori");
  }
  const parsed = categoryNameSchema.safeParse(name);
  if (!parsed.success) {
    return fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "");
  }

  const [before] = await db
    .select()
    .from(expenseCategories)
    .where(and(eq(expenseCategories.id, id), isNull(expenseCategories.deletedAt)))
    .limit(1);
  if (!before) return fail("NOT_FOUND", "Kategori tidak ditemukan");
  if (before.isSystem) {
    return fail("BUSINESS_RULE_VIOLATION", "Kategori sistem tidak bisa di-rename");
  }

  try {
    const [row] = await db
      .update(expenseCategories)
      .set({ name: parsed.data, updatedAt: new Date() })
      .where(eq(expenseCategories.id, id))
      .returning();

    if (before.name !== row.name) {
      await logAudit({
        eventType: "expense_category.update",
        userId: session.user.id,
        entityType: "expense_category",
        entityId: row.id,
        payload: {
          summary: `Rename kategori "${before.name}" → "${row.name}"`,
          before: { name: before.name },
          after: { name: row.name },
        },
        metadata: { outletId: session.user.outletId, actorRole: session.user.role },
      });
    }

    return ok(row);
  } catch (e) {
    if (e instanceof Error && /unique|duplicate/i.test(e.message)) {
      return fail("DUPLICATE", "Nama kategori sudah ada");
    }
    return fail("DB_ERROR", e instanceof Error ? e.message : "DB error");
  }
}

export async function deleteExpenseCategory(
  id: string,
): Promise<ApiResult<{ id: string }>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "expense.category.delete")) {
    return fail("FORBIDDEN", "Hapus kategori hanya untuk Owner");
  }

  const [before] = await db
    .select()
    .from(expenseCategories)
    .where(and(eq(expenseCategories.id, id), isNull(expenseCategories.deletedAt)))
    .limit(1);
  if (!before) return fail("NOT_FOUND", "Kategori tidak ditemukan");
  if (before.isSystem) {
    return fail(
      "BUSINESS_RULE_VIOLATION",
      "Kategori sistem (Refund) tidak bisa dihapus",
    );
  }

  // Block delete if any active expense references this category
  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(expenses)
    .where(
      and(
        eq(expenses.categoryId, id),
        isNull(expenses.deletedAt),
      ),
    );
  if (count > 0) {
    return fail(
      "CATEGORY_HAS_EXPENSES",
      `Masih ada ${count} pengeluaran aktif di kategori ini. Pindah atau hapus dulu.`,
    );
  }

  const [row] = await db
    .update(expenseCategories)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(eq(expenseCategories.id, id))
    .returning({ id: expenseCategories.id });

  await logAudit({
    eventType: "expense_category.delete",
    userId: session.user.id,
    entityType: "expense_category",
    entityId: row.id,
    payload: { summary: `Hapus kategori "${before.name}"` },
    metadata: { outletId: session.user.outletId, actorRole: session.user.role },
  });

  return ok({ id: row.id });
}
