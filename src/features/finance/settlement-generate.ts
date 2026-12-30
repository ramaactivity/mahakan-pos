import "server-only";

/**
 * Sesi AE-165 — core auto-settlement QRIS / EDC BCA dari POS.
 *
 * Dipisah dari actions.ts (`"use server"`) supaya fungsi internal yang
 * menerima outletId/createdBy TIDAK ke-expose sebagai server action publik
 * (security: tanpa auth, bisa di-panggil arbitrary). File ini server-only;
 * dipanggil dari:
 *   - actions.ts `generateCashlessSettlementFromPos` (session, auth) → manual
 *   - cron-jobs `runCashlessSettlementJob` → otomatis harian
 *
 * Juga rumah untuk `fireSettlementJournalHook` (dipakai bersama
 * createAggregatorSettlement). Hook no-op kalau auto-journal outlet OFF.
 */

import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { isAutoMdrEnabled, settlementFee } from "./mdr-pure";
import {
  aggregatorSettlements,
  chartOfAccounts,
  journalEntries,
  journalLines,
  outlets,
  settlementRevisions,
  splitPayments,
  transactions,
} from "@/db/schema";
import { logAudit } from "@/lib/audit/logger";
import { jakartaDateOf } from "@/lib/tz";
import {
  resolveSettlementBankCode,
  type AggregatorChannel,
} from "@/features/accounting/mapping/aggregatorSettlement";
import { pairVoidJournalForSource } from "@/features/accounting/journal-void";
import { isAccountingPeriodOpen } from "@/features/accounting/posting";
import { wibDayRangeUtc } from "@/lib/date";
import { getPosCashlessGrossByDay } from "./queries";
import { decideSettlementResync } from "./settlement-resync-pure";
import type { PosCashlessGross } from "./queries";
import type {
  AggregatorSettlement,
  CashlessMdrConfig,
  GenerateCashlessResult,
} from "./types";

const CHANNEL_LABEL: Record<string, string> = {
  qris: "QRIS",
  edc_bca: "EDC BCA",
  edc_bni: "EDC BNI",
  edc_bri: "EDC BRI",
  edc_mandiri: "EDC Mandiri",
  edc_other: "EDC Kartu Lainnya",
};

export const DEFAULT_MDR_QRIS_PCT = 0.7;
export const DEFAULT_MDR_EDC_BCA_PCT = 0;
/* Sesi AE-182 — MDR mesin EDC selain BCA. Default 0 (sama seperti BCA);
 * owner override lewat outlets.settings.cashless kalau bank menagih fee. */
export const DEFAULT_MDR_EDC_BNI_PCT = 0;
export const DEFAULT_MDR_EDC_BRI_PCT = 0;
export const DEFAULT_MDR_EDC_OTHER_PCT = 0;

/** Resolve rate MDR per channel untuk outletId (fallback default). */
export async function resolveMdrConfig(
  outletId: string,
): Promise<CashlessMdrConfig> {
  const [row] = await db
    .select({ settings: outlets.settings })
    .from(outlets)
    .where(eq(outlets.id, outletId))
    .limit(1);
  const c = row?.settings?.cashless;
  return {
    /* Sesi AE-248 — belum pernah diset = MATI. Sengaja, bukan kelalaian:
     * potongan tebakan lebih sering meleset daripada tepat. */
    autoMdrEnabled: isAutoMdrEnabled(c),
    mdrQrisPct: c?.mdrQrisPct ?? DEFAULT_MDR_QRIS_PCT,
    mdrEdcBcaPct: c?.mdrEdcBcaPct ?? DEFAULT_MDR_EDC_BCA_PCT,
    mdrEdcBniPct: c?.mdrEdcBniPct ?? DEFAULT_MDR_EDC_BNI_PCT,
    mdrEdcBriPct: c?.mdrEdcBriPct ?? DEFAULT_MDR_EDC_BRI_PCT,
    mdrEdcOtherPct: c?.mdrEdcOtherPct ?? DEFAULT_MDR_EDC_OTHER_PCT,
    bankAccountByChannel: c?.bankAccountByChannel ?? {},
  };
}

/** Enumerate tanggal WIB inclusive from..to (cap by caller). */
export function enumerateDatesIso(from: string, to: string): string[] {
  const out: string[] = [];
  let cur = from;
  while (cur <= to) {
    out.push(cur);
    const d = new Date(`${cur}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    cur = d.toISOString().slice(0, 10);
  }
  return out;
}

/**
 * Fire auto-journal hook untuk satu settlement row. Resolve bankAccountCode
 * (kalau ada), entryDate, lalu fireJournalHook (fire-and-forget). Channel-aware
 * mapping ada di postJournalForAggregatorSettlement: QRIS/EDC clear piutang,
 * aggregator recognize revenue. No-op kalau auto-journal outlet OFF.
 */
/**
 * Sesi AE-250 — argumen jurnal settlement, dipisah dari cara memanggilnya.
 *
 * Aturan di dalam sini mahal didapat (rekening mengikuti pengaturan outlet,
 * entry_date dari bankCreditedAt via jakartaDateOf, bukan hari ini), jadi
 * jalur apa pun yang membuat jurnal settlement WAJIB lewat sini — termasuk
 * tombol posting ulang. Menyalinnya ke pemanggil kedua adalah cara tercepat
 * membuat dua jalur yang diam-diam berbeda.
 */
export async function resolveSettlementJournalArgs(
  row: AggregatorSettlement,
  actorId: string,
  outletId: string,
) {
  let explicitCode: string | null = null;
  if (row.bankAccountId) {
    const [bankAcc] = await db
      .select({ code: chartOfAccounts.code })
      .from(chartOfAccounts)
      .where(eq(chartOfAccounts.id, row.bankAccountId))
      .limit(1);
    explicitCode = bankAcc?.code ?? null;
  }
  /* Sesi AE-219 — rekening tujuan mengikuti pengaturan outlet, bukan tebakan
   * dari nama channel. Baris settlement yang menyimpan rekeningnya sendiri
   * tetap menang (kasus khusus satu pencairan). */
  const [outletRow] = await db
    .select({ settings: outlets.settings })
    .from(outlets)
    .where(eq(outlets.id, outletId))
    .limit(1);
  const bankAccountCode = resolveSettlementBankCode(
    row.channel as AggregatorChannel,
    outletRow?.settings?.cashless?.bankAccountByChannel,
    explicitCode,
  );
  /* Sesi AE-182 — fallback ke periodTo (hari settlement-nya), BUKAN hari ini.
   * Dulu pakai `new Date()`: untuk cron harian itu wajar (uang masuk bank
   * H+1), tapi begitu dipakai untuk mengejar backlog, settlement bulan Mei
   * mendarat di bulan berjalan dan merusak laporan DUA bulan sekaligus.
   * Bukti: backfill 2026-08-04 sempat menempatkan 46 jurnal settlement
   * (Rp 25,2jt) di Agustus padahal periodenya Mei–Juli. Aturan sekarang sama
   * persis dengan yang dipakai sapuan otomatis di accounting/auto-retry.ts. */
  /* Audit AE-186 — jakartaDateOf, bukan slice UTC: uang masuk bank jam
   * 00:00–06:59 WIB akan tercatat H-1 (di batas bulan malah salah periode). */
  const entryDate = row.bankCreditedAt
    ? jakartaDateOf(new Date(row.bankCreditedAt))
    : String(row.periodTo);
  return {
    outletId,
    settlementId: row.id,
    channel: row.channel as AggregatorChannel,
    grossAmount: Number(row.grossAmount),
    feeAmount: Number(row.feeAmount),
    netAmount: Number(row.netAmount),
    bankAccountCode,
    periodFrom: String(row.periodFrom),
    periodTo: String(row.periodTo),
    entryDate,
    referenceNo: row.referenceNo,
    actorId,
  };
}

export async function fireSettlementJournalHook(
  row: AggregatorSettlement,
  actorId: string,
  outletId: string,
): Promise<void> {
  const { fireJournalHook, postJournalForAggregatorSettlement } = await import(
    "@/features/accounting/hooks"
  );
  const args = await resolveSettlementJournalArgs(row, actorId, outletId);
  fireJournalHook(
    () => postJournalForAggregatorSettlement(args),
    "aggregator_settlement",
  );
}

type PosCashlessChannel = GenerateCashlessResult["created"][number]["channel"];

const CHANNEL_TO_METHOD = {
  qris: "qris",
  edc_bca: "card_bca",
  edc_bni: "card_bni",
  edc_bri: "card_bri",
  edc_mandiri: "card_mandiri",
  edc_other: "card_other",
} as const satisfies Record<PosCashlessChannel, string>;

/**
 * Sesi AE-270 — samakan settlement otomatis dengan POS setelah ada koreksi
 * yang menyusul. Aturannya di `settlement-resync-pure.ts`.
 *
 * Urutannya disengaja: balik jurnal lama → posting jurnal baru → baru ubah
 * barisnya. Kalau putus sebelum baris diubah, selisihnya masih terlihat dan
 * run berikutnya melaporkannya.
 */
async function reconcileAutoSettlement(args: {
  row: AggregatorSettlement;
  channel: PosCashlessChannel;
  posGross: number;
  fee: number;
  actorId: string;
}): Promise<
  | { action: "none" }
  | { action: "resync" }
  | { action: "attention"; reason: string }
> {
  const { row, posGross, fee } = args;
  if (row.source !== "auto_pos" || row.grossAmount === posGross) {
    return { action: "none" };
  }
  const { outletId } = row;
  const date = row.periodFrom;
  const method = CHANNEL_TO_METHOD[args.channel];
  const day = wibDayRangeUtc(date);

  const bankLines = await db
    .select({ code: chartOfAccounts.code })
    .from(journalEntries)
    .innerJoin(journalLines, eq(journalLines.entryId, journalEntries.id))
    .innerJoin(chartOfAccounts, eq(chartOfAccounts.id, journalLines.accountId))
    .where(
      and(
        eq(journalEntries.outletId, outletId),
        eq(journalEntries.sourceType, "aggregator_settlement"),
        eq(journalEntries.sourceId, row.id),
        eq(journalEntries.status, "posted"),
        sql`${journalLines.debit} > 0`,
        sql`${chartOfAccounts.code} like '11%'`,
      ),
    );
  const [revision] = await db
    .select({ id: settlementRevisions.id })
    .from(settlementRevisions)
    .where(
      and(
        eq(settlementRevisions.settlementId, row.id),
        eq(settlementRevisions.status, "posted"),
      ),
    )
    .limit(1);
  const [reclass] = await db
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.outletId, outletId),
        eq(journalEntries.sourceType, "settlement_reclass"),
        eq(journalEntries.status, "posted"),
        sql`${journalEntries.metadata} -> 'settlement_reclass' ->> 'channel' = ${row.channel}`,
        sql`${journalEntries.metadata} -> 'settlement_reclass' ->> 'month' = ${date.slice(0, 7)}`,
      ),
    )
    .limit(1);
  const [partialRefund] = await db
    .select({ id: transactions.id })
    .from(transactions)
    .leftJoin(splitPayments, eq(splitPayments.transactionId, transactions.id))
    .where(
      and(
        eq(transactions.outletId, outletId),
        eq(transactions.status, "partially_refunded"),
        gte(transactions.createdAt, new Date(day.from)),
        lte(transactions.createdAt, new Date(day.to)),
        sql`(${transactions.paymentMethod} = ${method} or ${splitPayments.paymentMethod} = ${method})`,
      ),
    )
    .limit(1);

  const updated: AggregatorSettlement = {
    ...row,
    grossAmount: posGross,
    feeAmount: fee,
    netAmount: posGross - fee,
  };
  const journalArgs = await resolveSettlementJournalArgs(
    updated,
    args.actorId,
    outletId,
  );
  const decision = decideSettlementResync({
    source: row.source,
    singleDay: row.periodFrom === row.periodTo,
    settlementGross: row.grossAmount,
    posGross,
    hasPostedJournal: bankLines.length > 0,
    hasActiveRevision: Boolean(revision),
    reclassed: Boolean(reclass),
    hasPartialRefund: Boolean(partialRefund),
    periodOpen: await isAccountingPeriodOpen(outletId, journalArgs.entryDate),
  });
  if (decision.action !== "resync") return decision;

  await pairVoidJournalForSource({
    outletId,
    sourceType: "aggregator_settlement",
    voidSourceType: "aggregator_settlement_void",
    sourceId: row.id,
    actorId: args.actorId,
    reason: "Transaksi POS hari itu dikoreksi — settlement disesuaikan",
  });
  if (posGross > 0) {
    const { postJournalForAggregatorSettlement } = await import(
      "@/features/accounting/hooks"
    );
    await postJournalForAggregatorSettlement({
      ...journalArgs,
      /* Rekeningnya tetap yang dipakai jurnal lama: pengaturan channel bisa
       * sudah berubah, dan yang dibetulkan di sini cuma nominalnya. */
      bankAccountCode: bankLines[0]?.code ?? journalArgs.bankAccountCode,
    });
  }
  await db
    .update(aggregatorSettlements)
    .set({
      grossAmount: updated.grossAmount,
      feeAmount: updated.feeAmount,
      netAmount: updated.netAmount,
      updatedAt: new Date(),
    })
    .where(eq(aggregatorSettlements.id, row.id));
  return decision;
}

/**
 * Core (no-session) — generate settlement QRIS & EDC BCA harian dari POS untuk
 * satu outlet + rentang tanggal. Dedup OVERLAP (skip hari yang sudah punya
 * settlement channel itu — termasuk CSV rentang). Fee = round(gross × MDR%).
 * Net = gross − fee. Insert source='auto_pos' + fire journal hook.
 *
 * IDEMPOTEN: aman dijalankan ulang (manual + cron) — hari yang sudah ada
 * settlement tidak dibuat lagi; kalau angkanya beda karena koreksi POS yang
 * menyusul, disesuaikan (lihat reconcileAutoSettlement).
 */
export async function generateCashlessForOutlet(params: {
  outletId: string;
  createdBy: string;
  actorRole: string;
  from: string;
  to: string;
}): Promise<GenerateCashlessResult> {
  const { outletId, createdBy, actorRole, from, to } = params;
  const mdr = await resolveMdrConfig(outletId);
  const dates = enumerateDatesIso(from, to);
  /* Sesi AE-182 — semua mesin EDC ikut di-settle otomatis, bukan cuma BCA.
   * Sebelumnya piutang EDC BNI/BRI/Lainnya menumpuk tanpa pernah di-clear. */
  const channels: Array<{
    channel:
      | "qris"
      | "edc_bca"
      | "edc_bni"
      | "edc_bri"
      | "edc_mandiri"
      | "edc_other";
    pct: number;
    pick: (g: PosCashlessGross) => number;
  }> = [
    { channel: "qris", pct: mdr.mdrQrisPct, pick: (g) => g.qris },
    { channel: "edc_bca", pct: mdr.mdrEdcBcaPct, pick: (g) => g.cardBca },
    { channel: "edc_bni", pct: mdr.mdrEdcBniPct, pick: (g) => g.cardBni },
    { channel: "edc_bri", pct: mdr.mdrEdcBriPct, pick: (g) => g.cardBri },
    /* Sesi AE-254 — Mandiri punya channel sendiri supaya settlement-nya
     * membersihkan 1126, akun yang memang dipakai POS. Tarif MDR-nya ikut
     * "EDC Lainnya": sejak AE-248 potongan otomatis dimatikan, jadi
     * menambah satu pengaturan tarif lagi hanya menambah isian yang tak
     * pernah dipakai. */
    {
      channel: "edc_mandiri",
      pct: mdr.mdrEdcOtherPct,
      pick: (g) => g.cardMandiri,
    },
    {
      channel: "edc_other",
      pct: mdr.mdrEdcOtherPct,
      pick: (g) => g.cardOther,
    },
  ];

  const result: GenerateCashlessResult = {
    created: [],
    resynced: [],
    attention: [],
    skipped: 0,
    daysScanned: dates.length,
  };
  if (dates.length === 0) return result;

  /* Satu query untuk seluruh rentang, bukan satu per (hari × channel). */
  const existingRows = await db
    .select()
    .from(aggregatorSettlements)
    .where(
      and(
        eq(aggregatorSettlements.outletId, outletId),
        inArray(
          aggregatorSettlements.channel,
          channels.map((c) => c.channel),
        ),
        lte(aggregatorSettlements.periodFrom, to),
        gte(aggregatorSettlements.periodTo, from),
      ),
    );

  for (const date of dates) {
    const gross = await getPosCashlessGrossByDay(outletId, date);
    for (const ch of channels) {
      const grossAmt = ch.pick(gross);
      /* Sesi AE-248 — saat saklar MDR otomatis mati, net = gross apa adanya.
       * Potongan yang BENAR-BENAR terjadi dicatat belakangan per tanggal
       * lewat Revisi Settlement, dari mutasi m-banking. */
      const fee = settlementFee({
        autoMdrEnabled: mdr.autoMdrEnabled,
        pct: ch.pct,
        gross: grossAmt,
      });
      /* Overlap, bukan exact-match: CSV rentang sebulan juga menutup hari ini
       * → jangan dobel-clear piutang. */
      const existing = existingRows.find(
        (r) =>
          r.channel === ch.channel &&
          r.periodFrom <= date &&
          r.periodTo >= date,
      );
      if (existing) {
        const outcome = await reconcileAutoSettlement({
          row: existing,
          channel: ch.channel,
          posGross: grossAmt,
          fee,
          actorId: createdBy,
        });
        if (outcome.action === "resync") {
          result.resynced.push({
            channel: ch.channel,
            date,
            from: existing.grossAmount,
            to: grossAmt,
          });
          logAudit({
            eventType: "aggregator_settlement.resync",
            userId: createdBy,
            entityType: "aggregator_settlement",
            entityId: existing.id,
            payload: {
              summary: `Settlement ${CHANNEL_LABEL[ch.channel] ?? ch.channel} ${date} mengikuti koreksi POS: Rp ${existing.grossAmount.toLocaleString("id-ID")} → Rp ${grossAmt.toLocaleString("id-ID")}`,
              before: { grossAmount: existing.grossAmount },
              after: { grossAmount: grossAmt, feeAmount: fee },
            },
            metadata: { outletId, actorRole },
          }).catch((e) =>
            console.error("[audit aggregator_settlement.resync]", e),
          );
        } else if (outcome.action === "attention") {
          result.attention.push({
            channel: ch.channel,
            date,
            settlement: existing.grossAmount,
            pos: grossAmt,
            reason: outcome.reason,
          });
        } else {
          result.skipped += 1;
        }
        continue;
      }
      if (grossAmt <= 0) continue; // tidak ada transaksi channel ini hari itu
      const net = grossAmt - fee;
      /* Audit AE-186 — onConflictDoNothing pada unique
       * (outlet, channel, periodFrom, periodTo): kalau cron & klik manual
       * berbarengan sama-sama lolos hasSettlementForDay, yang kalah race
       * tidak menghasilkan baris (inserted undefined) → di-skip, tidak ada
       * settlement dobel / jurnal dobel-clear piutang. */
      const [inserted] = await db
        .insert(aggregatorSettlements)
        .values({
          outletId,
          channel: ch.channel,
          periodFrom: date,
          periodTo: date,
          grossAmount: grossAmt,
          feeAmount: fee,
          netAmount: net,
          source: "auto_pos",
          notes: `Auto dari POS (${CHANNEL_LABEL[ch.channel]})`,
          createdBy,
        })
        .onConflictDoNothing({
          target: [
            aggregatorSettlements.outletId,
            aggregatorSettlements.channel,
            aggregatorSettlements.periodFrom,
            aggregatorSettlements.periodTo,
          ],
        })
        .returning();
      if (!inserted) {
        result.skipped += 1;
        continue;
      }

      logAudit({
        eventType: "aggregator_settlement.auto_generate",
        userId: createdBy,
        entityType: "aggregator_settlement",
        entityId: inserted.id,
        payload: {
          summary: `Auto-settlement ${ch.channel} ${date}: gross Rp ${grossAmt.toLocaleString("id-ID")}, fee Rp ${fee.toLocaleString("id-ID")}`,
          after: inserted,
        },
        metadata: { outletId, actorRole },
      }).catch((e) =>
        console.error("[audit aggregator_settlement.auto_generate]", e),
      );

      await fireSettlementJournalHook(inserted, createdBy, outletId);
      result.created.push({
        channel: ch.channel,
        date,
        gross: grossAmt,
        fee,
        net,
      });
    }
  }
  return result;
}
