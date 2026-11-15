"use server";

import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { partyDocuments } from "@/db/schema";
import { auth, hasPermission } from "@/lib/auth";
import { logAudit } from "@/lib/audit/logger";
import {
  ensureContractRootShared,
  isDriveOAuthConfigured,
  trashDriveFile,
} from "@/lib/google-drive/uploader";
import {
  fetchActiveOwnerEmails,
  fetchPartyDocumentById,
  fetchPartyDocumentCounts,
  fetchPartyDocuments,
} from "./queries";
import {
  fail,
  ok,
  PARTY_TYPES,
  type ApiResult,
  type PartyDocument,
  type PartyType,
} from "./types";

async function requireDocSession() {
  const session = await auth();
  if (!session) return null;
  if (!hasPermission(session.user.role, "party_document.manage")) return null;
  return session;
}

export async function listPartyDocuments(
  partyType: PartyType,
  partyId: string,
): Promise<ApiResult<PartyDocument[]>> {
  const session = await requireDocSession();
  if (!session) return fail("FORBIDDEN", "Dokumen kontrak hanya untuk Owner");
  if (!PARTY_TYPES.includes(partyType)) return fail("VALIDATION", "Jenis pihak tidak dikenal");
  return ok(await fetchPartyDocuments(session.user.outletId, partyType, partyId));
}

export async function countPartyDocuments(
  partyType: PartyType,
): Promise<ApiResult<Record<string, number>>> {
  const session = await requireDocSession();
  if (!session) return fail("FORBIDDEN", "Dokumen kontrak hanya untuk Owner");
  if (!PARTY_TYPES.includes(partyType)) return fail("VALIDATION", "Jenis pihak tidak dikenal");
  return ok(await fetchPartyDocumentCounts(session.user.outletId, partyType));
}

/** Hapus = sembunyikan dari daftar + pindahkan file ke Sampah Drive (30 hari). */
export async function deletePartyDocument(
  id: string,
): Promise<ApiResult<{ id: string }>> {
  const session = await requireDocSession();
  if (!session) return fail("FORBIDDEN", "Dokumen kontrak hanya untuk Owner");
  const doc = await fetchPartyDocumentById(session.user.outletId, id);
  if (!doc) return fail("NOT_FOUND", "Dokumen tidak ditemukan");
  const now = new Date();
  const [row] = await db
    .update(partyDocuments)
    .set({ deletedAt: now, deletedBy: session.user.id, updatedAt: now, updatedBy: session.user.id })
    .where(and(eq(partyDocuments.id, id), isNull(partyDocuments.deletedAt)))
    .returning({ id: partyDocuments.id });
  if (!row) return fail("NOT_FOUND", "Dokumen sudah dihapus");
  let trashed = true;
  try {
    await trashDriveFile(doc.driveFileId);
  } catch (e) {
    trashed = false;
    console.error("[party_document.delete] trash Drive gagal", e);
  }
  await logAudit({
    eventType: "party_document.delete",
    userId: session.user.id,
    entityType: "party_document",
    entityId: id,
    payload: {
      summary: `Hapus dokumen ${doc.title} (${doc.partyType})`,
      before: { title: doc.title, docType: doc.docType, partyType: doc.partyType, partyId: doc.partyId, fileName: doc.fileName },
      context: { driveTrashed: trashed },
    },
    metadata: { outletId: session.user.outletId, actorRole: session.user.role },
  });
  return ok({ id });
}

/**
 * Link folder semua kontrak. Folder dibagikan (lihat saja, tanpa email
 * pemberitahuan) ke email semua owner aktif setiap kali link diminta,
 * supaya owner baru otomatis ikut punya akses.
 */
export async function getContractsFolderLink(): Promise<ApiResult<{ url: string }>> {
  const session = await requireDocSession();
  if (!session) return fail("FORBIDDEN", "Dokumen kontrak hanya untuk Owner");
  if (!isDriveOAuthConfigured()) return fail("DRIVE_NOT_CONFIGURED", "Google Drive belum terhubung");
  const emails = await fetchActiveOwnerEmails(session.user.outletId);
  const { url } = await ensureContractRootShared(emails);
  return ok({ url });
}
