import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { hasPermission } from "@/lib/auth/rbac";
import { db } from "@/db";
import { partyDocuments } from "@/db/schema";
import { logAudit } from "@/lib/audit/logger";
import {
  buildFriendlyFilename,
  isDriveOAuthConfigured,
  trashDriveFile,
  uploadToDrive,
} from "@/lib/google-drive/uploader";
import { resolvePartyName } from "@/features/party-documents/queries";
import {
  PARTY_DOC_MAX_BYTES,
  PARTY_DOC_TYPE_LABELS,
  PARTY_DOC_TYPES,
  PARTY_GROUP_LABELS,
  PARTY_TYPES,
  type PartyDocument,
} from "@/features/party-documents/types";

/**
 * POST /api/v1/party-documents/upload — sesi AE-264.
 *
 * Kontrak / KTP / NPWP investor, pengelola, kreditur → Google Drive PRIVAT
 * (KONTRAK & DOKUMEN MAHAKAN/{Investor|Pengelola|Kreditur}/{Nama}/) lalu
 * dicatat di party_documents. Nama pihak dibaca dari DB, bukan dari klien.
 * Owner saja (party_document.manage).
 */

const ALLOWED_TYPES = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);

const fieldsSchema = z.object({
  partyType: z.enum(PARTY_TYPES as [string, ...string[]]),
  partyId: z.uuid(),
  docType: z.enum(PARTY_DOC_TYPES as [string, ...string[]]),
  title: z.string().trim().min(1, "Judul dokumen wajib diisi").max(200),
  expiresAt: z.iso.date().nullish(),
  notes: z.string().trim().max(500).nullish(),
});

function err(status: number, code: string, message: string) {
  return NextResponse.json({ success: false, error: { code, message } }, { status });
}

export async function POST(request: Request): Promise<NextResponse> {
  const session = await auth();
  if (!session) return err(401, "UNAUTHORIZED", "Login dulu");
  if (!hasPermission(session.user.role, "party_document.manage")) {
    return err(403, "FORBIDDEN", "Dokumen kontrak hanya untuk Owner");
  }
  if (!isDriveOAuthConfigured()) {
    return err(500, "DRIVE_NOT_CONFIGURED", "Google Drive belum terhubung");
  }

  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return err(400, "BAD_REQUEST", "File wajib dipilih");
  if (file.size > PARTY_DOC_MAX_BYTES) return err(400, "FILE_TOO_LARGE", "Ukuran maksimal 10 MB");
  if (!ALLOWED_TYPES.has(file.type)) {
    return err(400, "INVALID_TYPE", "File harus PDF, JPG, PNG, atau WebP");
  }
  const str = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" && v.length > 0 ? v : null;
  };
  const parsed = fieldsSchema.safeParse({
    partyType: str("partyType"),
    partyId: str("partyId"),
    docType: str("docType"),
    title: str("title"),
    expiresAt: str("expiresAt"),
    notes: str("notes"),
  });
  if (!parsed.success) {
    return err(400, "VALIDATION", parsed.error.issues[0]?.message ?? "Input tidak valid");
  }
  const v = parsed.data as z.infer<typeof fieldsSchema> & {
    partyType: (typeof PARTY_TYPES)[number];
    docType: (typeof PARTY_DOC_TYPES)[number];
  };

  const partyName = await resolvePartyName(session.user.outletId, v.partyType, v.partyId);
  if (!partyName) return err(404, "NOT_FOUND", "Data pihak tidak ditemukan");

  const customFilename = buildFriendlyFilename({
    label: PARTY_DOC_TYPE_LABELS[v.docType],
    parts: [partyName, v.title],
    uploaderName: session.user.name,
    originalName: file.name,
    contentType: file.type,
  });

  let uploaded: Awaited<ReturnType<typeof uploadToDrive>>;
  try {
    uploaded = await uploadToDrive({
      module: "contract",
      context: { partyGroup: PARTY_GROUP_LABELS[v.partyType], partyName, partyId: v.partyId },
      originalName: file.name,
      contentType: file.type,
      data: Buffer.from(await file.arrayBuffer()),
      customFilename,
      private: true,
    });
  } catch (e) {
    console.error("[party_document.upload] Drive gagal", e);
    return err(502, "UPLOAD_ERROR", "Upload ke Google Drive gagal, coba lagi");
  }

  try {
    const [row] = await db
      .insert(partyDocuments)
      .values({
        outletId: session.user.outletId,
        partyType: v.partyType,
        partyId: v.partyId,
        docType: v.docType,
        title: v.title,
        driveFileId: uploaded.fileId,
        driveFolderId: uploaded.folderId,
        fileName: customFilename,
        mimeType: file.type,
        sizeBytes: file.size,
        expiresAt: v.expiresAt ?? null,
        notes: v.notes ?? null,
        createdBy: session.user.id,
      })
      .returning();
    await logAudit({
      eventType: "party_document.upload",
      userId: session.user.id,
      entityType: "party_document",
      entityId: row.id,
      payload: {
        summary: `Upload ${PARTY_DOC_TYPE_LABELS[v.docType]} ${partyName}: ${v.title}`,
        after: { partyType: v.partyType, partyId: v.partyId, docType: v.docType, title: v.title, fileName: customFilename },
      },
      metadata: { outletId: session.user.outletId, actorRole: session.user.role },
    });
    const doc: PartyDocument = {
      id: row.id,
      partyType: row.partyType,
      partyId: row.partyId,
      docType: row.docType,
      title: row.title,
      fileName: row.fileName,
      mimeType: row.mimeType,
      sizeBytes: row.sizeBytes,
      expiresAt: row.expiresAt,
      notes: row.notes,
      createdAt: row.createdAt.toISOString(),
      uploaderName: session.user.name ?? null,
    };
    return NextResponse.json({ success: true, data: { doc, folderPath: uploaded.folderPath } });
  } catch (e) {
    // Jangan tinggalkan file yatim di Drive kalau catatannya gagal disimpan.
    await trashDriveFile(uploaded.fileId).catch(() => undefined);
    console.error("[party_document.upload] simpan DB gagal", e);
    return err(500, "DB_ERROR", "Gagal menyimpan catatan dokumen, coba lagi");
  }
}
