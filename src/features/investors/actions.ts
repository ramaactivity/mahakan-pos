"use server";

import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { capitalMovements, investors, pengelola } from "@/db/schema";
import { auth, hasPermission } from "@/lib/auth";
import { logAudit } from "@/lib/audit/logger";
import { errorChainIncludes, logAndSanitize } from "@/lib/server-error";
import {
  bulkImportInvestorsSchema,
  createInvestorSchema,
  listInvestorsSchema,
  updateInvestorSchema,
} from "./schemas";
import {
  fetchInvestorById,
  fetchInvestors,
  fetchTotalModalInvestors,
} from "./queries";
import {
  fail,
  ok,
  type ApiResult,
  type BulkImportInvestorsInput,
  type BulkImportInvestorsResult,
  type CreateInvestorInput,
  type HolderMovementRow,
  type Investor,
  type InvestorWithStats,
  type ListInvestorsOptions,
  type Paginated,
  type UpdateInvestorInput,
} from "./types";

async function requireSession() {
  const session = await auth();
  if (!session) throw new Error("UNAUTHORIZED");
  return session;
}

// ---------- Reads ----------

export async function listInvestors(
  opts: ListInvestorsOptions = {},
): Promise<ApiResult<Paginated<InvestorWithStats> & { statsError: boolean }>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "investor.view")) {
    return fail("FORBIDDEN", "Tidak punya hak lihat investor");
  }
  const parsed = listInvestorsSchema.safeParse(opts);
  if (!parsed.success) {
    return fail(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Filter tidak valid",
    );
  }
  return ok(await fetchInvestors(session.user.outletId, parsed.data));
}

/**
 * Sesi AE-268 — riwayat modal satu orang (investor/pengelola) untuk halaman
 * profil: setoran, bagi hasil, pencairan, pindah saham, koreksi. Baca saja.
 */
export async function fetchHolderMovements(input: {
  holderType: "investor" | "pengelola";
  holderId: string;
}): Promise<ApiResult<HolderMovementRow[]>> {
  const session = await requireSession();
  const perm = input.holderType === "pengelola" ? "pengelola.view" : "investor.view";
  if (!hasPermission(session.user.role, perm)) {
    return fail("FORBIDDEN", "Tidak punya hak lihat riwayat modal");
  }
  if (
    (input.holderType !== "investor" && input.holderType !== "pengelola") ||
    !/^[0-9a-f-]{36}$/i.test(input.holderId ?? "")
  ) {
    return fail("VALIDATION_ERROR", "Data orang tidak valid");
  }
  const rows = await db
    .select({
      id: capitalMovements.id,
      kind: capitalMovements.kind,
      amount: capitalMovements.amount,
      occurredAt: capitalMovements.occurredAt,
      description: capitalMovements.description,
      reversedAt: capitalMovements.reversedAt,
    })
    .from(capitalMovements)
    .where(
      and(
        eq(capitalMovements.outletId, session.user.outletId),
        eq(capitalMovements.holderType, input.holderType),
        eq(capitalMovements.holderId, input.holderId),
      ),
    )
    .orderBy(desc(capitalMovements.occurredAt), desc(capitalMovements.createdAt))
    .limit(500); // ponytail: 500 newest rows; paginate if one person ever exceeds it
  return ok(
    rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      amount: Number(r.amount),
      occurredAt: r.occurredAt.toISOString(),
      description: r.description,
      reversed: r.reversedAt !== null,
    })),
  );
}

export async function getInvestor(
  id: string,
): Promise<ApiResult<Investor>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "investor.view")) {
    return fail("FORBIDDEN", "Tidak punya hak lihat investor");
  }
  const row = await fetchInvestorById(session.user.outletId, id);
  if (!row) return fail("NOT_FOUND", "Investor tidak ditemukan");
  return ok(row);
}

export async function getTotalModalInvestors(): Promise<
  ApiResult<{ total: number; count: number }>
> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "investor.view")) {
    return fail("FORBIDDEN", "Tidak punya hak lihat investor");
  }
  return ok(await fetchTotalModalInvestors(session.user.outletId));
}

// ---------- Mutations ----------

/** Sesi AE-266 — "dibawa oleh" must be a live pengelola of the same outlet. */
async function pengelolaInOutlet(outletId: string, id: string): Promise<boolean> {
  const [row] = await db
    .select({ id: pengelola.id })
    .from(pengelola)
    .where(
      and(
        eq(pengelola.id, id),
        eq(pengelola.outletId, outletId),
        isNull(pengelola.deletedAt),
      ),
    )
    .limit(1);
  return !!row;
}

export async function createInvestor(
  input: CreateInvestorInput,
): Promise<ApiResult<Investor>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "investor.manage")) {
    return fail("FORBIDDEN", "Tidak punya hak buat investor");
  }
  const parsed = createInvestorSchema.safeParse(input);
  if (!parsed.success) {
    return fail(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Input tidak valid",
    );
  }
  const v = parsed.data;
  if (
    v.referredByPengelolaId &&
    !(await pengelolaInOutlet(session.user.outletId, v.referredByPengelolaId))
  ) {
    return fail("VALIDATION_ERROR", "Pengelola tidak ditemukan", "referredByPengelolaId");
  }

  try {
    const [row] = await db
      .insert(investors)
      .values({
        outletId: session.user.outletId,
        fullName: v.fullName,
        nickname: v.nickname,
        nik: v.nik,
        email: v.email,
        phone: v.phone,
        address: v.address,
        dateOfBirth: v.dateOfBirth,
        occupation: v.occupation,
        igHandle: v.igHandle,
        referredByPengelolaId: v.referredByPengelolaId ?? null,
        bankName: v.bankName,
        bankAccountNumber: v.bankAccountNumber,
        bankAccountHolderName: v.bankAccountHolderName,
        modalDisetor: v.modalDisetor,
        status: v.status ?? "active",
        notes: v.notes,
        createdBy: session.user.id,
        updatedBy: session.user.id,
      })
      .returning();

    await logAudit({
      eventType: "investor.create",
      userId: session.user.id,
      entityType: "investor",
      entityId: row.id,
      payload: {
        summary: `Tambah investor: ${row.fullName} (Rp ${row.modalDisetor.toLocaleString("id-ID")})`,
        context: { modalDisetor: row.modalDisetor, status: row.status },
      },
      metadata: {
        outletId: session.user.outletId,
        actorRole: session.user.role,
      },
    }).catch((e) => console.error("[audit investor.create]", e));

    return ok(row);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "DB error";
    if (errorChainIncludes(e, "ux_investors_outlet_nik")) {
      return fail("DUPLICATE_NIK", "NIK sudah dipakai investor lain", "nik");
    }
    if (errorChainIncludes(e, "ux_investors_outlet_email")) {
      return fail(
        "DUPLICATE_EMAIL",
        "Email sudah dipakai investor lain",
        "email",
      );
    }
    return fail(
      "DB_ERROR",
      logAndSanitize(e, "investors.create", "Operasi database gagal"),
    );
  }
}

export async function updateInvestor(
  id: string,
  input: UpdateInvestorInput,
): Promise<ApiResult<Investor>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "investor.manage")) {
    return fail("FORBIDDEN", "Tidak punya hak edit investor");
  }
  const parsed = updateInvestorSchema.safeParse(input);
  if (!parsed.success) {
    return fail(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Input tidak valid",
    );
  }
  const existing = await fetchInvestorById(session.user.outletId, id);
  if (!existing) return fail("NOT_FOUND", "Investor tidak ditemukan");

  const v = parsed.data;
  if (
    v.referredByPengelolaId &&
    !(await pengelolaInOutlet(session.user.outletId, v.referredByPengelolaId))
  ) {
    return fail("VALIDATION_ERROR", "Pengelola tidak ditemukan", "referredByPengelolaId");
  }
  /* Exit semantics: kalau status='exited' & exitedAt belum di-set,
   * server stamp current time. */
  const exitedAt =
    v.status === "exited" && !existing.exitedAt
      ? new Date()
      : v.status && v.status !== "exited"
        ? null
        : existing.exitedAt;

  try {
    const [row] = await db
      .update(investors)
      .set({
        ...v,
        exitedAt,
        updatedAt: new Date(),
        updatedBy: session.user.id,
      })
      /* Sesi AE-63 audit P0 — outlet-scope di WHERE clause (defense-in-depth).
       * Pre-check fetchInvestorById sudah validate, tapi mutation WAJIB
       * ulang verify supaya race condition / pre-check bypass aman. */
      .where(
        and(
          eq(investors.id, id),
          eq(investors.outletId, session.user.outletId),
        ),
      )
      .returning();

    if (!row) {
      return fail("NOT_FOUND", "Investor tidak ditemukan / outlet mismatch");
    }

    await logAudit({
      eventType: "investor.update",
      userId: session.user.id,
      entityType: "investor",
      entityId: id,
      payload: {
        summary: `Update investor: ${row.fullName}`,
        before: {
          modalDisetor: existing.modalDisetor,
          status: existing.status,
          referredByPengelolaId: existing.referredByPengelolaId,
        },
        after: {
          modalDisetor: row.modalDisetor,
          status: row.status,
          referredByPengelolaId: row.referredByPengelolaId,
        },
      },
      metadata: {
        outletId: session.user.outletId,
        actorRole: session.user.role,
      },
    }).catch((e) => console.error("[audit investor.update]", e));

    return ok(row);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "DB error";
    if (errorChainIncludes(e, "ux_investors_outlet_nik")) {
      return fail("DUPLICATE_NIK", "NIK sudah dipakai investor lain", "nik");
    }
    if (errorChainIncludes(e, "ux_investors_outlet_email")) {
      return fail(
        "DUPLICATE_EMAIL",
        "Email sudah dipakai investor lain",
        "email",
      );
    }
    return fail(
      "DB_ERROR",
      logAndSanitize(e, "investors.update", "Operasi database gagal"),
    );
  }
}

export async function deleteInvestor(
  id: string,
): Promise<ApiResult<{ id: string }>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "investor.manage")) {
    return fail("FORBIDDEN", "Tidak punya hak hapus investor");
  }
  const existing = await fetchInvestorById(session.user.outletId, id);
  if (!existing) return fail("NOT_FOUND", "Investor tidak ditemukan");
  /* Sesi AE-268 — deleting a holder who still owns money/shares silently
   * changes everyone's split and orphans the balance in the ledger. */
  if (existing.dividendBalance > 0) {
    return fail("INVALID_STATE", `Investor masih punya saldo bagi hasil Rp ${existing.dividendBalance.toLocaleString("id-ID")}. Cairkan dulu di tab Saldo.`);
  }
  if (existing.status === "active" && (existing.modalDisetor > 0 || Number(existing.sharePct) > 0)) {
    return fail("INVALID_STATE", "Investor masih aktif dengan modal/saham. Selesaikan lewat Buyback atau Ubah jadi Kreditur, baru bisa dihapus.");
  }

  /* Soft-delete supaya history dividen tetap consistent.
   * Sesi AE-63 audit P0 — outlet-scope di WHERE. */
  await db
    .update(investors)
    .set({ deletedAt: new Date(), updatedBy: session.user.id })
    .where(
      and(
        eq(investors.id, id),
        eq(investors.outletId, session.user.outletId),
      ),
    );

  await logAudit({
    eventType: "investor.delete",
    userId: session.user.id,
    entityType: "investor",
    entityId: id,
    payload: { summary: `Hapus investor: ${existing.fullName}` },
    metadata: {
      outletId: session.user.outletId,
      actorRole: session.user.role,
    },
  }).catch((e) => console.error("[audit investor.delete]", e));

  return ok({ id });
}

// ---------- Bulk Import ----------

/**
 * Bulk insert investors dari CSV (max 500 row per call). Idempotent
 * via dedup pada (outletId, fullName) untuk row tanpa NIK, atau
 * (outletId, NIK) untuk row dengan NIK. Duplicates dilewati, dihitung
 * di hasil response.
 *
 * Untuk Mahakan migration dari Sheets: 110 investor row.
 */
export async function bulkImportInvestors(
  input: BulkImportInvestorsInput,
): Promise<ApiResult<BulkImportInvestorsResult>> {
  const session = await requireSession();
  if (!hasPermission(session.user.role, "investor.import")) {
    return fail("FORBIDDEN", "Tidak punya hak import investor");
  }
  const parsed = bulkImportInvestorsSchema.safeParse(input);
  if (!parsed.success) {
    return fail(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Input tidak valid",
    );
  }
  const { rows, mode } = parsed.data;

  /* Pre-fetch existing untuk dedup di app-side (no FK conflicts).
   * Pakai partial unique index sebagai final guard kalau ada race.
   *
   * Sesi AE-80 follow-up — fetch dividendBalance juga supaya kita bisa
   * compute delta untuk capital_movement adjustment trail saat upsert. */
  const existing = await db
    .select({
      id: investors.id,
      fullName: investors.fullName,
      nik: investors.nik,
      dividendBalance: investors.dividendBalance,
      modalDisetor: investors.modalDisetor,
      sharePct: investors.sharePct,
      status: investors.status,
    })
    .from(investors)
    .where(
      and(
        eq(investors.outletId, session.user.outletId),
        isNull(investors.deletedAt),
      ),
    );
  const existingByNik = new Map<string, string>();
  const existingByName = new Map<string, string>();
  const existingById = new Map<string, { dividendBalance: number; modalDisetor: number; sharePct: string; status: string }>();
  for (const r of existing) {
    if (r.nik) existingByNik.set(r.nik, r.id);
    existingByName.set(r.fullName.trim().toLowerCase(), r.id);
    existingById.set(r.id, { dividendBalance: r.dividendBalance, modalDisetor: r.modalDisetor, sharePct: r.sharePct, status: r.status });
  }

  const result: BulkImportInvestorsResult = {
    totalRows: rows.length,
    inserted: 0,
    updated: 0,
    skippedDuplicate: 0,
    errors: [],
  };

  /* Sesi AE-63 audit P1.5 — batch insert. Pre-fix: 1 INSERT per row =
   * 500 round-trips ke DB (jaringan Vercel↔Neon Singapore). Sekarang:
   * 1. Filter dup di app-side (dari pre-fetch existing map).
   * 2. INSERT batch all non-dup rows dengan onConflictDoNothing.
   * 3. Kalau mode='upsert', update existing rows untuk dup detected.
   *
   * Sesi AE-68 — mode='upsert' bikin re-upload CSV dengan koreksi data
   * (mis. fix nominal Pocut yang awalnya 0) jadi UPDATE field-nya, bukan
   * silent skip. */
  const dedupedRows: Array<{
    rowIdx: number;
    values: typeof investors.$inferInsert;
  }> = [];
  const upsertTargets: Array<{
    rowIdx: number;
    existingId: string;
    values: Partial<typeof investors.$inferInsert>;
  }> = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const nikMatchId = r.nik ? existingByNik.get(r.nik) : null;
    const nameMatchId = existingByName.get(r.fullName.trim().toLowerCase());
    const matchedId = nikMatchId ?? nameMatchId;

    if (matchedId) {
      /* Sesi AE-268 — a second row for a person inserted earlier in THIS
       * file has no real id yet ("PENDING_INSERT"); updating it used to send
       * `WHERE id='PENDING_INSERT'` to the DB. Treat it as a duplicate. */
      if (matchedId === "PENDING_INSERT") {
        result.skippedDuplicate += 1;
        continue;
      }
      if (mode === "upsert") {
        /* Sesi AE-178 — PARTIAL UPSERT: hanya update field yang ada nilai di
         * CSV. Field null/kosong DI-SKIP supaya re-upload CSV (mis. owner
         * upload ulang untuk koreksi nama doang) tidak nimpa phone/email/bank
         * existing dengan null. Field wajib (fullName, modalDisetor) selalu
         * di-update karena schema enforce non-null. */
        /* Sesi AE-268 — money/ownership fields (modal, share %, dividend
         * balance, status) are NOT overwritten for an existing investor:
         * they carry journals (talangan top-ups, buyback, dividends) and a
         * re-uploaded old file silently undid them. Only profile data is
         * refreshed; differences are reported back to the owner. */
        const ex = existingById.get(matchedId);
        const diffs: string[] = [];
        if (ex && r.modalDisetor !== ex.modalDisetor) diffs.push("modal");
        if (ex && r.sharePct != null && r.sharePct.toFixed(4) !== Number(ex.sharePct).toFixed(4)) diffs.push("persen saham");
        if (ex && r.dividendBalance != null && r.dividendBalance !== ex.dividendBalance) diffs.push("saldo bagi hasil");
        if (ex && r.status && r.status !== ex.status) diffs.push("status");
        if (diffs.length > 0) {
          result.errors.push({
            row: i + 1,
            reason: `${r.fullName}: data diri diperbarui, tapi ${diffs.join(", ")} TIDAK diubah. Angka uang & saham hanya bisa diubah lewat menu transaksinya supaya tercatat di pembukuan.`,
          });
        }
        const updateVals: Partial<typeof investors.$inferInsert> = {
          fullName: r.fullName,
          updatedBy: session.user.id,
          updatedAt: new Date(),
        };
        if (r.nik != null) updateVals.nik = r.nik;
        if (r.email != null) updateVals.email = r.email;
        if (r.phone != null) updateVals.phone = r.phone;
        if (r.address != null) updateVals.address = r.address;
        if (r.dateOfBirth != null) updateVals.dateOfBirth = r.dateOfBirth;
        if (r.occupation != null) updateVals.occupation = r.occupation;
        if (r.igHandle != null) updateVals.igHandle = r.igHandle;
        if (r.bankName != null) updateVals.bankName = r.bankName;
        if (r.bankAccountNumber != null)
          updateVals.bankAccountNumber = r.bankAccountNumber;
        if (r.bankAccountHolderName != null)
          updateVals.bankAccountHolderName = r.bankAccountHolderName;
        upsertTargets.push({
          rowIdx: i + 1,
          existingId: matchedId,
          values: updateVals,
        });
      } else {
        result.skippedDuplicate += 1;
      }
      continue;
    }
    /* Track di seen-maps supaya kalau import file punya dup internally
     * (mis. 2 row dengan NIK sama), row ke-2 di-skip atau collapsed. */
    if (r.nik) existingByNik.set(r.nik, "PENDING_INSERT");
    existingByName.set(r.fullName.trim().toLowerCase(), "PENDING_INSERT");
    const insertVals: typeof investors.$inferInsert = {
      outletId: session.user.outletId,
      fullName: r.fullName,
      nik: r.nik ?? null,
      email: r.email ?? null,
      phone: r.phone ?? null,
      address: r.address ?? null,
      dateOfBirth: r.dateOfBirth ?? null,
      occupation: r.occupation ?? null,
      igHandle: r.igHandle ?? null,
      bankName: r.bankName ?? null,
      bankAccountNumber: r.bankAccountNumber ?? null,
      bankAccountHolderName: r.bankAccountHolderName ?? null,
      modalDisetor: r.modalDisetor,
      status: r.status ?? "active",
      createdBy: session.user.id,
      updatedBy: session.user.id,
    };
    if (r.sharePct != null) insertVals.sharePct = r.sharePct.toFixed(4);
    if (r.dividendBalance != null) insertVals.dividendBalance = r.dividendBalance;
    if (r.status === "exited") {
      insertVals.exitedAt = new Date();
    }
    dedupedRows.push({ rowIdx: i + 1, values: insertVals });
  }

  /* Sesi AE-68 — Apply upsert updates per existing investor (single UPDATE
   * per row supaya partial unique index tetap respect outletId scope).
   *
   * Sesi AE-80 follow-up — kalau dividendBalance berubah, insert
   * capital_movements kind='adjustment' dengan delta (signed) sebagai trail
   * audit. Server tidak post journal — owner perlu post opening balance
   * journal terpisah untuk reflect ke akuntansi (Dr 3201 / Cr 3202). */
  const balanceAdjustments: Array<{
    investorId: string;
    delta: number;
    newBalance: number;
  }> = [];
  if (upsertTargets.length > 0) {
    for (const u of upsertTargets) {
      try {
        await db
          .update(investors)
          .set(u.values)
          .where(
            and(
              eq(investors.id, u.existingId),
              eq(investors.outletId, session.user.outletId),
            ),
          );
        result.updated += 1;
        const newBal = u.values.dividendBalance;
        if (typeof newBal === "number") {
          const oldBal = existingById.get(u.existingId)?.dividendBalance ?? 0;
          const delta = newBal - oldBal;
          if (delta !== 0) {
            balanceAdjustments.push({
              investorId: u.existingId,
              delta,
              newBalance: newBal,
            });
          }
        }
      } catch (e) {
        /* AE-268: never send raw DB text (it contains SQL) to the browser. */
        result.errors.push({ row: u.rowIdx, reason: `Update gagal: ${logAndSanitize(e, "investors.import", "operasi database gagal")}` });
      }
    }
  }

  /* Insert capital_movements untuk setiap balance adjustment. Best-effort —
   * kalau gagal, log tapi jangan fail seluruh import (data investor sudah
   * ke-update). */
  if (balanceAdjustments.length > 0) {
    try {
      await db.insert(capitalMovements).values(
        balanceAdjustments.map((b) => ({
          outletId: session.user.outletId,
          holderType: "investor" as const,
          holderId: b.investorId,
          kind: "adjustment" as const,
          amount: b.delta,
          description: `CSV import — saldo dividen di-set ke Rp ${b.newBalance.toLocaleString("id-ID")} (delta ${b.delta >= 0 ? "+" : ""}${b.delta.toLocaleString("id-ID")})`,
          createdBy: session.user.id,
        })),
      );
    } catch (e) {
      console.error("[bulkImportInvestors] capital_movement trail insert failed:", e);
    }
  }

  if (dedupedRows.length > 0) {
    try {
      /* Single batch INSERT — drastically faster than per-row loop.
       * onConflictDoNothing handles race kalau ada concurrent import,
       * partial unique index ux_investors_outlet_nik mengkacau. */
      const insertedIds = await db
        .insert(investors)
        .values(dedupedRows.map((d) => d.values))
        .onConflictDoNothing()
        .returning({ id: investors.id, fullName: investors.fullName });
      result.inserted = insertedIds.length;

      /* Sesi AE-80 follow-up — capital_movement trail untuk insert dengan
       * dividendBalance > 0. Match by fullName (order preserved by Drizzle
       * returning). */
      const dividendSeedRows: Array<{
        id: string;
        amount: number;
      }> = [];
      for (const d of dedupedRows) {
        const seedBalance = d.values.dividendBalance;
        if (typeof seedBalance === "number" && seedBalance > 0) {
          const inserted = insertedIds.find(
            (x) => x.fullName === d.values.fullName,
          );
          if (inserted) {
            dividendSeedRows.push({ id: inserted.id, amount: seedBalance });
          }
        }
      }
      if (dividendSeedRows.length > 0) {
        try {
          await db.insert(capitalMovements).values(
            dividendSeedRows.map((s) => ({
              outletId: session.user.outletId,
              holderType: "investor" as const,
              holderId: s.id,
              kind: "adjustment" as const,
              amount: s.amount,
              description: `CSV import — seed saldo dividen Rp ${s.amount.toLocaleString("id-ID")}`,
              createdBy: session.user.id,
            })),
          );
        } catch (e) {
          console.error("[bulkImportInvestors] insert seed capital_movement failed:", e);
        }
      }
      /* Beda antara dedupedRows.length dan insertedIds.length = race-conflict
       * baris (insert skipped diam-diam oleh onConflictDoNothing). Hitung
       * sebagai duplikat — owner sudah tahu Mahakan duplikat tidak di-insert. */
      const racedSkipped = dedupedRows.length - insertedIds.length;
      if (racedSkipped > 0) result.skippedDuplicate += racedSkipped;
    } catch (e) {
      /* Batch fail (rare — e.g., schema mismatch). Fallback ke per-row
       * loop supaya partial import + error detail jelas. */
      const msg = e instanceof Error ? e.message : "Batch insert error";
      console.error("[investor bulk import batch failed, falling back]", msg);
      for (const d of dedupedRows) {
        try {
          await db.insert(investors).values(d.values);
          result.inserted += 1;
        } catch (rowErr) {
          const rmsg =
            rowErr instanceof Error ? rowErr.message : "DB error";
          if (errorChainIncludes(rowErr, "ux_investors_outlet_nik") || errorChainIncludes(rowErr, "ux_investors_outlet_email")) {
            result.skippedDuplicate += 1;
          } else {
            result.errors.push({
              row: d.rowIdx,
              reason: logAndSanitize(rowErr, "investors.import", "DB error"),
            });
          }
        }
      }
    }
  }

  await logAudit({
    eventType: "investor.import",
    userId: session.user.id,
    entityType: "investor",
    entityId: null,
    payload: {
      summary: `Import investor: ${result.inserted} baru, ${result.skippedDuplicate} duplikat dilewati, ${result.errors.length} error`,
      context: {
        totalRows: result.totalRows,
        inserted: result.inserted,
        skippedDuplicate: result.skippedDuplicate,
        errorCount: result.errors.length,
      },
    },
    metadata: {
      outletId: session.user.outletId,
      actorRole: session.user.role,
    },
  }).catch((e) => console.error("[audit investor.import]", e));

  return ok(result);
}
