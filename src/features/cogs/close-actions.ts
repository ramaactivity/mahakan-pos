"use server";

/**
 * Sesi AE-116 — Period close action: reconcile recognized HPP vs actual
 * COGS, post adjustment journal, lock period.
 *
 * Workflow:
 *   1. Owner clicks "Tutup Periode" di COGS section
 *   2. Validate: belum closed, opname akhir bulan exists
 *   3. Compute COGS report (existing logic) → actual per section
 *   4. Sum recognized HPP from journal_entries WHERE source_type='pos_sale'
 *      in period, lines on account codes 5101/5102/5103 grouped by code
 *   5. Per section: adjustment = actual - recognized
 *   6. Post adjustment journal:
 *        Dr 5101/5102/5103 HPP <section>  (signed by section variance)
 *        Cr 1140/1141/1142 Persediaan
 *   7. Insert cogs_period_closes row dengan adjustmentJournalEntryId
 *
 * Idempotent: unique(outletId, periodYm). Already closed → return existing.
 */

import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { cogsPeriodCloses } from "@/db/schema";
import { auth, hasPermission } from "@/lib/auth";
import { todayJakarta } from "@/lib/tz";
import { logAudit } from "@/lib/audit/logger";
import { recordJournal } from "@/features/accounting/posting";
import { getCogsReport } from "./queries";
import {
  buildPeriodicCloseLines,
  isOk,
  persediaanCodeForSection,
  type ApiResult,
  type ApiOk,
  type ApiFail,
  type PersediaanCode,
} from "./cogs-calc";

function ok<T>(data: T): ApiOk<T> {
  return { ok: true, data };
}

function fail(code: string, message: string): ApiFail {
  return { ok: false, error: { code, message } };
}

export interface CogsPeriodCloseResult {
  id: string;
  periodYm: string;
  totalCogs: number;
  totalsBySection: {
    kitchen: number;
    bar: number;
    supporting: number;
    cleaning: number;
    unassigned: number;
  };
  adjustmentTotal: number;
  adjustmentJournalEntryId: string | null;
  alreadyClosed: boolean;
}

export async function fetchCogsPeriodCloseStatus(
  ym: string,
): Promise<ApiResult<CogsPeriodCloseResult | null>> {
  const session = await auth();
  if (!session) return fail("UNAUTHORIZED", "Sesi expired");
  if (!hasPermission(session.user.role, "accounting.report.view")) {
    return fail("FORBIDDEN", "Tidak punya akses");
  }
  if (!/^\d{4}-\d{2}$/.test(ym)) {
    return fail("VALIDATION_ERROR", "Format YYYY-MM");
  }

  const [row] = await db
    .select()
    .from(cogsPeriodCloses)
    .where(
      and(
        eq(cogsPeriodCloses.outletId, session.user.outletId),
        eq(cogsPeriodCloses.periodYm, ym),
      ),
    )
    .limit(1);
  if (!row) return ok(null);
  return ok({
    id: row.id,
    periodYm: row.periodYm,
    totalCogs: row.totalCogs,
    totalsBySection: JSON.parse(row.totalsBySection) as {
      kitchen: number;
      bar: number;
      supporting: number;
      cleaning: number;
      unassigned: number;
    },
    adjustmentTotal: row.adjustmentTotal,
    adjustmentJournalEntryId: row.adjustmentJournalEntryId,
    alreadyClosed: true,
  });
}

/* Pengingat tutup buku (popup Back Office, 30 Nov 2026). Bulan pertama metode
 * HPP periodik = Agustus 2026 (AE-260); sebelum itu tidak pernah ditutup lewat
 * menu ini, jadi tidak diingatkan. */
const PERIODIC_FIRST_YM = "2026-08";
const RECENT_CLOSE_DAYS = 14;

export interface BooksCloseReminder {
  /** Bulan yang sudah berakhir tapi belum ditutup, urut dari yang terlama. */
  pending: Array<{ ym: string; opnameReady: boolean }>;
  /** Tutup periode terakhir dalam 14 hari ini (untuk pemberitahuan sekali). */
  recent: {
    ym: string;
    closedAt: string;
    closedByName: string | null;
    adjustmentTotal: number;
  } | null;
}

export async function fetchBooksCloseReminder(): Promise<
  ApiResult<BooksCloseReminder>
> {
  const session = await auth();
  if (!session) return fail("UNAUTHORIZED", "Sesi expired");
  if (!hasPermission(session.user.role, "accounting.report.view")) {
    return fail("FORBIDDEN", "Tidak punya akses");
  }
  const outletId = session.user.outletId;
  const currentYm = todayJakarta().slice(0, 7);

  const closesRes = await db.execute<{
    period_ym: string;
    closed_at: string;
    adjustment_total: string;
    name: string | null;
  }>(sql`
    SELECT c.period_ym, c.closed_at::text, c.adjustment_total::text, u.name
    FROM cogs_period_closes c
    LEFT JOIN users u ON u.id = c.closed_by
    WHERE c.outlet_id = ${outletId}
    ORDER BY c.closed_at DESC
  `);
  const closes = ((closesRes as unknown as { rows?: unknown[] }).rows ?? []) as Array<{
    period_ym: string;
    closed_at: string;
    adjustment_total: string;
    name: string | null;
  }>;
  const closedYms = new Set(closes.map((c) => c.period_ym));

  const pendingYms: string[] = [];
  for (let ym = PERIODIC_FIRST_YM; ym < currentYm; ) {
    if (!closedYms.has(ym)) pendingYms.push(ym);
    const [y, m] = ym.split("-").map(Number);
    ym = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  }
  const pending: BooksCloseReminder["pending"] = [];
  for (const ym of pendingYms) {
    const report = await getCogsReport({ outletId, ym });
    pending.push({ ym, opnameReady: report.usageComputable });
  }

  const last = closes[0];
  const recent =
    last &&
    Date.now() - new Date(last.closed_at).getTime() <
      RECENT_CLOSE_DAYS * 86_400_000
      ? {
          ym: last.period_ym,
          closedAt: last.closed_at,
          closedByName: last.name,
          adjustmentTotal: Number(last.adjustment_total),
        }
      : null;

  return ok({ pending, recent });
}

export async function closeCogsPeriod(
  ym: string,
): Promise<ApiResult<CogsPeriodCloseResult>> {
  const session = await auth();
  if (!session) return fail("UNAUTHORIZED", "Sesi expired");
  if (!hasPermission(session.user.role, "accounting.report.view")) {
    return fail("FORBIDDEN", "Tidak punya akses");
  }
  if (!/^\d{4}-\d{2}$/.test(ym)) {
    return fail("VALIDATION_ERROR", "Format YYYY-MM");
  }

  // Idempotency: already closed?
  const existing = await fetchCogsPeriodCloseStatus(ym);
  if (isOk(existing) && existing.data) {
    return ok({ ...existing.data, alreadyClosed: true });
  }

  // Fetch COGS report
  const report = await getCogsReport({
    outletId: session.user.outletId,
    ym,
  });

  /* Sesi AE-202 — DUA rem sebelum jurnal adjustment di-post.
   *
   * 1. Periode belum berakhir. Menutup bulan yang masih berjalan mengunci
   *    angka setengah bulan sebagai "actual" — dan periode close bersifat
   *    sekali jalan (unique per ym).
   * 2. Pemakaian belum bisa dihitung (mode periodic + belum ada opname di
   *    periode). Dulu `stock akhir` diam-diam memakai `current_stock` yang
   *    di mode periodic beku di angka opname terakhir, sehingga "actual COGS"
   *    = seluruh pembelian bulan itu. Menutup periode dengan angka itu akan
   *    memposting jurnal Dr/Cr HPP-Persediaan sebesar selisih karangan. */
  const todayWib = todayJakarta();
  if (report.period.toDate >= todayWib) {
    return fail(
      "PERIOD_NOT_ENDED",
      `Periode ${report.period.label} belum berakhir (baru ${todayWib}). Tutup periode setelah tanggal ${report.period.toDate}.`,
    );
  }
  if (!report.usageComputable) {
    return fail(
      "OPNAME_REQUIRED",
      `Belum ada Stock Opname di periode ${report.period.label}, jadi stok akhir & pemakaian belum diketahui. Lakukan opname dulu — menutup periode sekarang akan memposting jurnal dari angka karangan.`,
    );
  }

  /* Sesi AE-260 — metode periodik: HPP = saldo buku Persediaan per akhir
   * periode − nilai fisik opname akhir, per akun 1140/1141/1142. Dulu yang
   * diposting hanya selisih "laporan − HPP resep 51xx", sehingga selisih saldo
   * buku lama (mis. saldo awal yang salah) tidak pernah ikut terkoreksi. */
  const toDate = report.period.toDate;
  const balRows = await db.execute<{ code: string; bal: string }>(sql`
    SELECT coa.code AS code, SUM(jl.debit - jl.credit)::text AS bal
    FROM journal_entries je
    INNER JOIN journal_lines jl ON jl.entry_id = je.id
    INNER JOIN chart_of_accounts coa ON coa.id = jl.account_id
    WHERE je.outlet_id = ${session.user.outletId}
      AND je.status = 'posted'
      AND je.entry_date <= ${toDate}
      AND coa.code IN ('1140','1141','1142')
    GROUP BY coa.code
  `);
  const balArr = ((balRows as unknown as { rows?: unknown[] }).rows ?? []) as Array<{ code: string; bal: string }>;
  const bookBalance: Record<PersediaanCode, number> = { "1140": 0, "1141": 0, "1142": 0 };
  for (const r of balArr) bookBalance[r.code as PersediaanCode] = Number(r.bal);

  const physical: Record<PersediaanCode, number> = { "1140": 0, "1141": 0, "1142": 0 };
  for (const row of report.rows) {
    physical[persediaanCodeForSection(row.section)] += row.stockAkhirTotal;
  }

  const { lines: journalLineInputs, adjustmentTotal } = buildPeriodicCloseLines({
    bookBalance,
    physical,
    periodLabel: report.period.label,
  });

  // Insert period close row first (to get id for sourceId)
  let inserted: typeof cogsPeriodCloses.$inferSelect;
  try {
    [inserted] = await db
      .insert(cogsPeriodCloses)
      .values({
        outletId: session.user.outletId,
        periodYm: ym,
        closedBy: session.user.id,
        totalCogs: report.summary.total,
        totalsBySection: JSON.stringify(report.summary.bySection),
        adjustmentTotal,
        notes: `Closed by ${session.user.email}. ${journalLineInputs.length} adjustment lines.`,
      })
      .returning();
  } catch (e) {
    if (e instanceof Error && /unique/i.test(e.message)) {
      // Race condition — already closed
      const re = await fetchCogsPeriodCloseStatus(ym);
      if (isOk(re) && re.data) return ok({ ...re.data, alreadyClosed: true });
    }
    return fail(
      "DB_ERROR",
      e instanceof Error ? e.message : "Gagal insert close row",
    );
  }

  // Post adjustment journal kalau ada lines
  let adjustmentJournalEntryId: string | null = null;
  if (journalLineInputs.length > 0) {
    try {
      const result = await recordJournal({
        outletId: session.user.outletId,
        entryDate: report.period.toDate, // last day of period
        description: `COGS period close ${report.period.label} — adjustment`,
        sourceType: "cogs_period_close",
        sourceId: inserted.id,
        lines: journalLineInputs,
        actorId: session.user.id,
      });
      adjustmentJournalEntryId = result.entryId;
      // Update period close with journal ref
      await db
        .update(cogsPeriodCloses)
        .set({ adjustmentJournalEntryId })
        .where(eq(cogsPeriodCloses.id, inserted.id));
    } catch (e) {
      // Roll back period close row — keep DB consistent
      await db
        .delete(cogsPeriodCloses)
        .where(eq(cogsPeriodCloses.id, inserted.id));
      return fail(
        "JOURNAL_POST_FAILED",
        e instanceof Error
          ? e.message
          : "Gagal post adjustment journal — period close di-rollback",
      );
    }
  }

  // Audit log
  await logAudit({
    eventType: "accounting_period.close",
    userId: session.user.id,
    entityType: "accounting_period",
    entityId: inserted.id,
    payload: {
      summary: `COGS period close ${ym}: total=${report.summary.total}, adjustment=${adjustmentTotal}`,
      after: {
        periodYm: ym,
        totalCogs: report.summary.total,
        adjustmentTotal,
        adjustmentJournalEntryId,
      },
    },
    metadata: {
      outletId: session.user.outletId,
      actorRole: session.user.role,
    },
  });

  return ok({
    id: inserted.id,
    periodYm: ym,
    totalCogs: report.summary.total,
    totalsBySection: {
      kitchen: report.summary.bySection.kitchen,
      bar: report.summary.bySection.bar,
      supporting: report.summary.bySection.supporting,
      cleaning: report.summary.bySection.cleaning,
      unassigned: report.summary.bySection.unassigned,
    },
    adjustmentTotal,
    adjustmentJournalEntryId,
    alreadyClosed: false,
  });
}
