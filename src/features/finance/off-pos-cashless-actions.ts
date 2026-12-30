"use server";

/**
 * Sesi AE-270 — penjualan QRIS/EDC yang TIDAK masuk POS.
 *
 * Kasusnya: mesin EDC menggesek kartu / QRIS masuk ke bank, tapi kasir tidak
 * pernah menginput transaksinya. Dicatat sebagai pemasukan (Dr Bank / Cr
 * Pendapatan) dengan penanda channel — bukan sebagai settlement, karena
 * settlement membersihkan piutang yang di sini memang tidak pernah ada.
 *
 * Risiko terbesarnya omzet dobel: transaksinya ternyata ada di POS, cuma
 * metodenya salah pencet. Karena itu nominal yang sama dicari dulu, dan
 * servernya menolak kalau ada yang mirip dan belum dikonfirmasi.
 */

import { and, desc, eq, gte, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  bankAccounts,
  chartOfAccounts,
  incomes,
  journalEntries,
  journalLines,
  splitPayments,
  transactions,
  users,
} from "@/db/schema";
import { auth, hasPermission } from "@/lib/auth";
import { wibDayRangeUtc } from "@/lib/date";
import { addDaysJakarta, jakartaDateOf, todayJakarta } from "@/lib/tz";
import { paymentMethodLabel } from "@/lib/payment-method";
import { isAccountingPeriodOpen } from "@/features/accounting/posting";
import { SETTLEMENT_CHANNEL_LABEL } from "@/features/accounting/mapping/aggregatorSettlement";
import { createIncome } from "@/features/cash/actions";
import type { Income } from "@/features/cash/types";
import { fail, ok, type ApiResult } from "./types";

const CAN_RECORD = "aggregator_settlement.create" as const;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Tanggal tidak valid");
const channelSchema = z.enum(incomes.cashlessChannel.enumValues);

const lookupSchema = z.object({
  date: isoDate,
  amount: z.number().int().min(1).max(999_999_999),
});

const createSchema = lookupSchema.extend({
  channel: channelSchema,
  /** null = rekening di luar daftar (1112 Bank Lain-lain). */
  bankAccountId: z.uuid().nullable(),
  category: z.enum(["food", "drink", "unknown"]),
  referenceNo: z.string().trim().max(30).optional(),
  note: z.string().trim().min(3, "Catatan minimal 3 huruf").max(110),
  confirmedNotDuplicate: z.boolean(),
});

export type OffPosCashlessInput = z.input<typeof createSchema>;

const CATEGORY_ACCOUNT = { food: "4101", drink: "4102", unknown: "4201" } as const;

export type OffPosMatch = {
  id: string;
  kind: "pos" | "income" | "journal";
  /** Tanggal WIB. */
  date: string;
  /** ISO timestamp transaksi POS; null untuk catatan tanpa jam. */
  at: string | null;
  label: string;
  detail: string;
};

export type OffPosCashlessRow = {
  income: Income;
  bankLabel: string;
  categoryLabel: string;
  createdByName: string | null;
};

async function requireRecorder() {
  const session = await auth();
  if (!session) return null;
  return hasPermission(session.user.role, CAN_RECORD) ? session : null;
}

async function findMatches(
  outletId: string,
  date: string,
  amount: number,
): Promise<OffPosMatch[]> {
  /* Transaksi POS ±1 hari (gesek lewat tengah malam). Catatan buku ±3 hari:
   * orang sering menulis tanggal cair, bukan tanggal transaksinya. */
  const from = new Date(wibDayRangeUtc(addDaysJakarta(date, -1)).from);
  const to = new Date(wibDayRangeUtc(addDaysJakarta(date, 1)).to);
  const bookFrom = addDaysJakarta(date, -3);
  const bookTo = addDaysJakarta(date, 3);
  const inWindow = and(
    eq(transactions.outletId, outletId),
    inArray(transactions.status, ["paid", "partially_refunded"]),
    gte(transactions.createdAt, from),
    lte(transactions.createdAt, to),
  );

  const [single, split, booked, manual] = await Promise.all([
    db
      .select({
        id: transactions.id,
        number: transactions.transactionNumber,
        method: transactions.paymentMethod,
        createdAt: transactions.createdAt,
      })
      .from(transactions)
      .where(and(inWindow, eq(transactions.total, amount)))
      .orderBy(desc(transactions.createdAt))
      .limit(20),
    db
      .select({
        id: splitPayments.id,
        number: transactions.transactionNumber,
        method: splitPayments.paymentMethod,
        createdAt: transactions.createdAt,
      })
      .from(splitPayments)
      .innerJoin(transactions, eq(transactions.id, splitPayments.transactionId))
      .where(and(inWindow, eq(splitPayments.amount, amount)))
      .limit(20),
    db
      .select({
        id: incomes.id,
        date: incomes.incomeDate,
        description: incomes.description,
      })
      .from(incomes)
      .where(
        and(
          eq(incomes.outletId, outletId),
          isNull(incomes.deletedAt),
          eq(incomes.amount, amount),
          gte(incomes.incomeDate, bookFrom),
          lte(incomes.incomeDate, bookTo),
        ),
      )
      .limit(20),
    db
      .selectDistinct({
        id: journalEntries.id,
        date: journalEntries.entryDate,
        number: journalEntries.entryNumber,
        description: journalEntries.description,
      })
      .from(journalEntries)
      .innerJoin(journalLines, eq(journalLines.entryId, journalEntries.id))
      .innerJoin(chartOfAccounts, eq(chartOfAccounts.id, journalLines.accountId))
      .where(
        and(
          eq(journalEntries.outletId, outletId),
          eq(journalEntries.sourceType, "manual"),
          eq(journalEntries.status, "posted"),
          gte(journalEntries.entryDate, bookFrom),
          lte(journalEntries.entryDate, bookTo),
          eq(journalLines.credit, amount),
          eq(chartOfAccounts.type, "revenue"),
        ),
      )
      .limit(20),
  ]);

  const pos = [
    ...single.map((t) => ({ ...t, part: "" })),
    ...split.map((t) => ({ ...t, part: "bagian split bill, " })),
  ].map(
    (t): OffPosMatch => ({
      id: t.id,
      kind: "pos",
      date: jakartaDateOf(t.createdAt),
      at: t.createdAt.toISOString(),
      label: t.number,
      detail: `${t.part}dibayar ${paymentMethodLabel(t.method)}`,
    }),
  );
  return [
    ...pos.filter((m) => m.date === date),
    ...pos.filter((m) => m.date !== date),
    ...booked.map(
      (i): OffPosMatch => ({
        id: i.id,
        kind: "income",
        date: i.date,
        at: null,
        label: "Pemasukan",
        detail: i.description,
      }),
    ),
    ...manual.map(
      (j): OffPosMatch => ({
        id: j.id,
        kind: "journal",
        date: j.date,
        at: null,
        label: `Jurnal ${j.number}`,
        detail: j.description,
      }),
    ),
  ];
}

/** Catatan bernominal sama di sekitar tanggal itu — dipakai form sebelum simpan. */
export async function findOffPosDuplicates(
  input: z.input<typeof lookupSchema>,
): Promise<ApiResult<OffPosMatch[]>> {
  const session = await requireRecorder();
  if (!session) return fail("FORBIDDEN", "Tidak punya hak mencatat penjualan di luar POS");
  const parsed = lookupSchema.safeParse(input);
  if (!parsed.success) {
    return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Input tidak valid");
  }
  return ok(
    await findMatches(session.user.outletId, parsed.data.date, parsed.data.amount),
  );
}

export async function createOffPosCashless(
  input: OffPosCashlessInput,
): Promise<ApiResult<{ id: string }>> {
  const session = await requireRecorder();
  if (!session) return fail("FORBIDDEN", "Tidak punya hak mencatat penjualan di luar POS");
  const parsed = createSchema.safeParse(input);
  if (!parsed.success) {
    return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Input tidak valid");
  }
  const v = parsed.data;
  const { outletId } = session.user;

  if (v.date > todayJakarta()) {
    return fail("VALIDATION", "Tanggal transaksi tidak boleh di masa depan");
  }
  /* Dicek di depan: jurnalnya diposting setelah respons, jadi penolakan
   * periode di sana hanya akan terlihat di Antrian Jurnal. */
  if (!(await isAccountingPeriodOpen(outletId, v.date))) {
    return fail(
      "PERIOD_CLOSED",
      "Pembukuan bulan itu sudah ditutup. Buka dulu di Akuntansi → Periode.",
    );
  }
  if (!v.confirmedNotDuplicate) {
    const matches = await findMatches(outletId, v.date, v.amount);
    if (matches.length > 0) {
      return fail(
        "POSSIBLE_DUPLICATE",
        `Ada ${matches.length} catatan dengan nominal yang sama. Periksa dulu daftarnya.`,
      );
    }
  }

  if (v.bankAccountId) {
    const [bank] = await db
      .select({ id: bankAccounts.id })
      .from(bankAccounts)
      .where(
        and(
          eq(bankAccounts.id, v.bankAccountId),
          eq(bankAccounts.outletId, outletId),
          isNull(bankAccounts.deletedAt),
        ),
      )
      .limit(1);
    if (!bank) return fail("NOT_FOUND", "Rekening penerima tidak ditemukan");
  }

  const accountCode = CATEGORY_ACCOUNT[v.category];
  const [account] = await db
    .select({ id: chartOfAccounts.id })
    .from(chartOfAccounts)
    .where(
      and(
        eq(chartOfAccounts.outletId, outletId),
        eq(chartOfAccounts.code, accountCode),
        isNull(chartOfAccounts.deletedAt),
      ),
    )
    .limit(1);
  if (!account) {
    return fail("NOT_FOUND", `Akun ${accountCode} tidak ada di bagan akun`);
  }

  const res = await createIncome({
    incomeDate: v.date,
    amount: v.amount,
    description: [
      `${SETTLEMENT_CHANNEL_LABEL[v.channel]} di luar POS`,
      v.note,
      v.referenceNo ? `struk ${v.referenceNo}` : null,
    ]
      .filter(Boolean)
      .join(" · "),
    paymentMethod: v.bankAccountId ? "transfer" : "other",
    bankAccountId: v.bankAccountId,
    accountId: account.id,
    entryOrigin: "backoffice",
    cashlessChannel: v.channel,
  });
  return res.success
    ? ok({ id: res.data.id })
    : fail(res.error.code, res.error.message);
}

export async function listOffPosCashless(input: {
  from: string;
  to: string;
}): Promise<ApiResult<OffPosCashlessRow[]>> {
  const session = await auth();
  if (!session) return fail("UNAUTHORIZED", "Sesi berakhir, silakan login ulang");
  if (!hasPermission(session.user.role, "aggregator_settlement.view")) {
    return fail("FORBIDDEN", "Tidak punya hak melihat data ini");
  }
  const range = z.object({ from: isoDate, to: isoDate }).safeParse(input);
  if (!range.success) return fail("VALIDATION", "Rentang tanggal tidak valid");

  const rows = await db
    .select({
      income: incomes,
      bankName: bankAccounts.bankName,
      accountName: chartOfAccounts.name,
      createdByName: users.name,
    })
    .from(incomes)
    .leftJoin(bankAccounts, eq(bankAccounts.id, incomes.bankAccountId))
    .leftJoin(chartOfAccounts, eq(chartOfAccounts.id, incomes.accountId))
    .leftJoin(users, eq(users.id, incomes.createdBy))
    .where(
      and(
        eq(incomes.outletId, session.user.outletId),
        isNull(incomes.deletedAt),
        isNotNull(incomes.cashlessChannel),
        gte(incomes.incomeDate, range.data.from),
        lte(incomes.incomeDate, range.data.to),
      ),
    )
    .orderBy(desc(incomes.incomeDate), desc(incomes.createdAt));
  return ok(
    rows.map((r) => ({
      income: r.income,
      bankLabel: r.bankName ?? "Bank lain-lain",
      categoryLabel: r.accountName ?? "Pendapatan Lain-lain",
      createdByName: r.createdByName,
    })),
  );
}
