"use server";

import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  capitalMovements,
  creditors,
  investorClosings,
  investors,
} from "@/db/schema";
import { auth, hasPermission } from "@/lib/auth";
import { logAudit } from "@/lib/audit/logger";
import { logAndSanitize } from "@/lib/server-error";
import { todayJakarta } from "@/lib/tz";
import { lockInvestors, lockOutletDividenAdvisory } from "@/lib/db/locking";
import { recordJournal } from "@/features/accounting/posting";
import { fail, ok, type ApiResult } from "@/features/investors/types";
import { buildClosingLines, debtAmount, saldoAkhir } from "./closing-pure";
import type { InvestorClosingRow, SaveInvestorClosingInput } from "./types";

/**
 * Sesi AE-268 — penutupan Mahakan (investor saja; kreditur & pengelola
 * tidak ikut). Lihat closing-pure.ts untuk rumus & jurnalnya.
 */

async function requireSession() {
  const session = await auth();
  if (!session) throw new Error("UNAUTHORIZED");
  return session;
}

export async function listInvestorClosings(): Promise<ApiResult<InvestorClosingRow[]>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "investor.view")) {
    return fail("FORBIDDEN", "Tidak punya hak lihat investor");
  }
  const outletId = session.user.outletId;
  const closings = await db
    .select()
    .from(investorClosings)
    .where(and(eq(investorClosings.outletId, outletId), isNull(investorClosings.deletedAt)));
  const byInvestor = new Map(closings.map((c) => [c.investorId, c]));
  const closedIds = closings.filter((c) => c.processedAt).map((c) => c.investorId);

  const invs = await db
    .select({
      id: investors.id,
      fullName: investors.fullName,
      status: investors.status,
      modalDisetor: investors.modalDisetor,
      sharePct: investors.sharePct,
    })
    .from(investors)
    .where(
      and(
        eq(investors.outletId, outletId),
        isNull(investors.deletedAt),
        closedIds.length > 0
          ? or(eq(investors.status, "active"), inArray(investors.id, closedIds))
          : eq(investors.status, "active"),
      ),
    )
    .orderBy(investors.fullName);

  return ok(
    invs.map((i) => {
      const c = byInvestor.get(i.id);
      const modal = c?.processedAt ? (c.modalAtProcess ?? 0) : i.modalDisetor;
      const bagiHasil = c?.bagiHasilAmount ?? 0;
      const debtOverride = c?.debtAmountOverride ?? null;
      return {
        investorId: i.id,
        fullName: i.fullName,
        investorStatus: i.status,
        modal,
        sharePct: Number(i.sharePct),
        bagiHasil,
        decision: c?.decision ?? "pending",
        debtOverride,
        notes: c?.notes ?? null,
        saldoAkhir: saldoAkhir(modal, bagiHasil),
        debt: debtAmount(modal, bagiHasil, debtOverride),
        processedAt: c?.processedAt ? c.processedAt.toISOString() : null,
        creditorId: c?.creditorId ?? null,
      };
    }),
  );
}

const saveSchema = z.object({
  investorId: z.uuid("Investor tidak valid"),
  bagiHasil: z.number().int("Bagi hasil harus rupiah bulat").min(0, "Bagi hasil tidak boleh minus"),
  decision: z.enum(["pending", "ikhlas", "hutang", "owner"]),
  debtOverride: z.number().int("Nominal hutang harus rupiah bulat").min(0).nullish(),
  notes: z.string().trim().max(500, "Catatan maksimal 500 huruf").nullish(),
});

export async function saveInvestorClosing(
  input: SaveInvestorClosingInput,
): Promise<ApiResult<{ investorId: string }>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "investor.manage")) {
    return fail("FORBIDDEN", "Hanya Owner yang dapat mengatur penutupan investor");
  }
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) {
    return fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Isian tidak valid");
  }
  const v = parsed.data;
  const outletId = session.user.outletId;
  try {
    const [inv] = await db
      .select({ id: investors.id, fullName: investors.fullName, status: investors.status })
      .from(investors)
      .where(and(eq(investors.id, v.investorId), eq(investors.outletId, outletId), isNull(investors.deletedAt)))
      .limit(1);
    if (!inv) return fail("NOT_FOUND", "Investor tidak ditemukan");

    const [existing] = await db
      .select()
      .from(investorClosings)
      .where(and(eq(investorClosings.investorId, v.investorId), isNull(investorClosings.deletedAt)))
      .limit(1);
    if (existing?.processedAt) {
      return fail("INVALID_STATE", "Penutupan investor ini sudah diproses dan tidak bisa diubah");
    }
    const values = {
      bagiHasilAmount: v.bagiHasil,
      decision: v.decision,
      debtAmountOverride: v.decision === "hutang" ? (v.debtOverride ?? null) : null,
      notes: v.notes || null,
      updatedBy: session.user.id,
    };
    if (existing) {
      await db.update(investorClosings).set(values).where(eq(investorClosings.id, existing.id));
    } else {
      await db.insert(investorClosings).values({
        ...values,
        outletId,
        investorId: v.investorId,
        createdBy: session.user.id,
      });
    }
    await logAudit({
      eventType: "investor_closing.save",
      userId: session.user.id,
      entityType: "investor",
      entityId: v.investorId,
      payload: {
        summary: `Penutupan ${inv.fullName}: bagi hasil Rp ${v.bagiHasil.toLocaleString("id-ID")}, keputusan ${v.decision}`,
        before: existing
          ? { bagiHasil: existing.bagiHasilAmount, decision: existing.decision, debtOverride: existing.debtAmountOverride }
          : null,
        after: { bagiHasil: v.bagiHasil, decision: v.decision, debtOverride: values.debtAmountOverride },
      },
      metadata: { outletId, actorRole: session.user.role },
    });
    return ok({ investorId: v.investorId });
  } catch (e) {
    return fail("DB_ERROR", logAndSanitize(e, "investorClosing.save", "Gagal menyimpan penutupan"));
  }
}

const bulkSchema = z
  .array(
    z.object({
      investorId: z.uuid("Investor tidak valid"),
      bagiHasil: z.number().int("Bagi hasil harus rupiah bulat").min(0, "Bagi hasil tidak boleh minus"),
    }),
  )
  .min(1, "Tidak ada baris untuk disimpan")
  .max(500, "Maksimal 500 baris sekali simpan");

/**
 * Sesi AE-268 — isi bagi hasil (data akhir 2024) banyak investor sekaligus
 * dari tempelan spreadsheet. Hanya mengubah angka bagi hasil; keputusan
 * tidak disentuh, baris yang sudah diproses dilewati.
 */
export async function bulkSetClosingBagiHasil(
  items: Array<{ investorId: string; bagiHasil: number }>,
): Promise<ApiResult<{ updated: number; skippedProcessed: number }>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "investor.manage")) {
    return fail("FORBIDDEN", "Hanya Owner yang dapat mengatur penutupan investor");
  }
  const parsed = bulkSchema.safeParse(items);
  if (!parsed.success) {
    return fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Isian tidak valid");
  }
  const outletId = session.user.outletId;
  const ids = parsed.data.map((i) => i.investorId);
  try {
    const result = await db.transaction(async (tx) => {
      const valid = await tx
        .select({ id: investors.id })
        .from(investors)
        .where(and(eq(investors.outletId, outletId), inArray(investors.id, ids), isNull(investors.deletedAt)));
      const validIds = new Set(valid.map((v) => v.id));
      const existing = await tx
        .select()
        .from(investorClosings)
        .where(and(inArray(investorClosings.investorId, ids), isNull(investorClosings.deletedAt)));
      const byInvestor = new Map(existing.map((e) => [e.investorId, e]));
      let updated = 0;
      let skippedProcessed = 0;
      for (const it of parsed.data) {
        if (!validIds.has(it.investorId)) continue;
        const ex = byInvestor.get(it.investorId);
        if (ex?.processedAt) {
          skippedProcessed += 1;
          continue;
        }
        if (ex) {
          await tx
            .update(investorClosings)
            .set({ bagiHasilAmount: it.bagiHasil, updatedBy: session.user.id })
            .where(eq(investorClosings.id, ex.id));
        } else {
          await tx.insert(investorClosings).values({
            outletId,
            investorId: it.investorId,
            bagiHasilAmount: it.bagiHasil,
            createdBy: session.user.id,
            updatedBy: session.user.id,
          });
        }
        updated += 1;
      }
      return { updated, skippedProcessed };
    });
    await logAudit({
      eventType: "investor_closing.save",
      userId: session.user.id,
      entityType: "investor",
      entityId: null,
      payload: {
        summary: `Isi bagi hasil (s.d. akhir 2024) dari tempelan spreadsheet: ${result.updated} investor`,
        context: { items: parsed.data, skippedProcessed: result.skippedProcessed },
      },
      metadata: { outletId, actorRole: session.user.role },
    });
    return ok(result);
  } catch (e) {
    return fail("DB_ERROR", logAndSanitize(e, "investorClosing.bulk", "Gagal menyimpan bagi hasil"));
  }
}

const processSchema = z.object({
  investorId: z.uuid("Investor tidak valid"),
  entryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Tanggal tidak valid"),
});

/**
 * Jalankan keputusan: investor keluar, modal ditutup, jurnal diposting,
 * dan (kalau jadi hutang) kreditur baru dibuat. Satu transaksi.
 */
export async function processInvestorClosing(input: {
  investorId: string;
  entryDate: string;
}): Promise<ApiResult<{ journalEntryNumber: string | null; creditorId: string | null }>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "investor.manage")) {
    return fail("FORBIDDEN", "Hanya Owner yang dapat memproses penutupan investor");
  }
  const parsed = processSchema.safeParse(input);
  if (!parsed.success) {
    return fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Isian tidak valid");
  }
  const v = parsed.data;
  if (v.entryDate > todayJakarta()) return fail("VALIDATION_ERROR", "Tanggal tidak boleh di masa depan");
  const outletId = session.user.outletId;

  try {
    const result = await db.transaction(async (tx) => {
      await lockInvestors(tx, [v.investorId]);
      await lockOutletDividenAdvisory(tx, outletId);
      const [inv] = await tx
        .select()
        .from(investors)
        .where(and(eq(investors.id, v.investorId), eq(investors.outletId, outletId), isNull(investors.deletedAt)))
        .limit(1);
      if (!inv) throw new Error("NF:Investor tidak ditemukan");
      const [c] = await tx
        .select()
        .from(investorClosings)
        .where(and(eq(investorClosings.investorId, v.investorId), isNull(investorClosings.deletedAt)))
        .limit(1);
      if (!c) throw new Error("ST:Simpan dulu keputusan investor ini");
      if (c.processedAt) throw new Error("ST:Penutupan investor ini sudah diproses");
      if (c.decision !== "ikhlas" && c.decision !== "hutang") {
        throw new Error("ST:Pilih dulu Diikhlaskan atau Jadi hutang");
      }
      if (inv.status !== "active") throw new Error("ST:Investor ini sudah tidak aktif");
      if (inv.dividendBalance > 0) {
        throw new Error(`ST:Masih ada saldo bagi hasil di sistem Rp ${inv.dividendBalance.toLocaleString("id-ID")} — cairkan dulu`);
      }

      const modal = inv.modalDisetor;
      const debt = debtAmount(modal, c.bagiHasilAmount, c.debtAmountOverride);
      const lines = buildClosingLines({
        decision: c.decision,
        investorName: inv.fullName,
        modal,
        bagiHasil: c.bagiHasilAmount,
        debtOverride: c.debtAmountOverride,
      });

      let creditorId: string | null = null;
      if (c.decision === "hutang" && debt > 0) {
        const [cred] = await tx
          .insert(creditors)
          .values({
            outletId,
            fullName: inv.fullName,
            nickname: inv.nickname,
            nik: inv.nik,
            email: inv.email,
            phone: inv.phone,
            address: inv.address,
            bankName: inv.bankName,
            bankAccountNumber: inv.bankAccountNumber,
            bankAccountHolderName: inv.bankAccountHolderName,
            principalOriginal: debt,
            principalOutstanding: debt,
            interestRatePct: "0",
            interestPeriod: "monthly",
            startDate: v.entryDate,
            notes: `Penutupan Mahakan — modal Rp ${modal.toLocaleString("id-ID")} + bagi hasil Rp ${c.bagiHasilAmount.toLocaleString("id-ID")}`,
            status: "active",
            linkedInvestorId: inv.id,
            convertedFromInvestorAt: new Date(),
            createdBy: session.user.id,
            updatedBy: session.user.id,
          })
          .returning({ id: creditors.id });
        creditorId = cred.id;
      }

      const exitReason =
        c.decision === "ikhlas"
          ? "Penutupan Mahakan — modal diikhlaskan"
          : `Penutupan Mahakan — jadi hutang Rp ${debt.toLocaleString("id-ID")}`;
      await tx
        .update(investors)
        .set({
          status: "exited",
          sharePct: "0.0000",
          modalDisetor: 0,
          exitedAt: new Date(`${v.entryDate}T12:00:00+07:00`),
          exitReason,
          updatedAt: new Date(),
          updatedBy: session.user.id,
        })
        .where(eq(investors.id, inv.id));

      let movementId: string | null = null;
      if (modal > 0) {
        const [cm] = await tx
          .insert(capitalMovements)
          .values({
            outletId,
            holderType: "investor",
            holderId: inv.id,
            kind: "withdrawal",
            amount: modal,
            occurredAt: new Date(`${v.entryDate}T12:00:00+07:00`),
            description: exitReason,
            createdBy: session.user.id,
          })
          .returning({ id: capitalMovements.id });
        movementId = cm.id;
      }

      let journalEntryId: string | null = null;
      let journalEntryNumber: string | null = null;
      if (lines.length > 0) {
        const j = await recordJournal(
          {
            outletId,
            entryDate: v.entryDate,
            description: `Penutupan investor ${inv.fullName} — ${c.decision === "ikhlas" ? "diikhlaskan" : `jadi hutang Rp ${debt.toLocaleString("id-ID")}`}`,
            sourceType: "investor_closing",
            sourceId: c.id,
            lines,
            status: "posted",
            actorId: session.user.id,
            metadata: { investorId: inv.id, decision: c.decision, modal, bagiHasil: c.bagiHasilAmount, debt, creditorId },
          },
          { tx },
        );
        journalEntryId = j.entryId;
        journalEntryNumber = j.entryNumber;
        if (movementId) {
          await tx.update(capitalMovements).set({ journalEntryId }).where(eq(capitalMovements.id, movementId));
        }
      }

      await tx
        .update(investorClosings)
        .set({
          modalAtProcess: modal,
          processedAt: new Date(),
          processedBy: session.user.id,
          journalEntryId,
          creditorId,
          updatedBy: session.user.id,
        })
        .where(eq(investorClosings.id, c.id));

      return { journalEntryNumber, creditorId, fullName: inv.fullName, decision: c.decision, modal, debt, bagiHasil: c.bagiHasilAmount };
    });

    await logAudit({
      eventType: "investor_closing.process",
      userId: session.user.id,
      entityType: "investor",
      entityId: v.investorId,
      payload: {
        summary: `Penutupan ${result.fullName} diproses — ${result.decision === "ikhlas" ? "diikhlaskan" : `jadi hutang Rp ${result.debt.toLocaleString("id-ID")}`} (modal Rp ${result.modal.toLocaleString("id-ID")}, bagi hasil Rp ${result.bagiHasil.toLocaleString("id-ID")})`,
        context: { journalEntryNumber: result.journalEntryNumber, creditorId: result.creditorId, entryDate: v.entryDate },
      },
      metadata: { outletId, actorRole: session.user.role },
    });
    return ok({ journalEntryNumber: result.journalEntryNumber, creditorId: result.creditorId });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg.startsWith("NF:")) return fail("NOT_FOUND", msg.slice(3));
    if (msg.startsWith("ST:")) return fail("INVALID_STATE", msg.slice(3));
    return fail("DB_ERROR", logAndSanitize(e, "investorClosing.process", "Gagal memproses penutupan"));
  }
}
