import { auth } from "@/lib/auth";
import { logAudit } from "@/lib/audit/logger";
import { hasPermission } from "@/lib/auth/rbac";
import { downloadDriveFile } from "@/lib/google-drive/uploader";
import { fetchPartyDocumentById } from "@/features/party-documents/queries";

/**
 * GET /api/v1/party-documents/{id}/file — sesi AE-264.
 * File kontrak/KTP privat di Drive, disajikan lewat server setelah cek
 * owner. ?download=1 → unduh, selain itu tampil di tab browser.
 */
export async function GET(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const session = await auth();
  if (!session) return new Response("Login dulu", { status: 401 });
  if (!hasPermission(session.user.role, "party_document.manage")) {
    return new Response("Dokumen kontrak hanya untuk Owner", { status: 403 });
  }
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response("Tidak ditemukan", { status: 404 });
  const doc = await fetchPartyDocumentById(session.user.outletId, id);
  if (!doc) return new Response("Tidak ditemukan", { status: 404 });
  let data: Buffer;
  try {
    data = await downloadDriveFile(doc.driveFileId);
  } catch (e) {
    console.error("[party_document.file] Drive gagal", e);
    return new Response("File tidak bisa diambil dari Google Drive", { status: 502 });
  }
  const download = new URL(request.url).searchParams.get("download") === "1";
  /* Sesi AE-268 — KTP & kontrak berisi data pribadi: setiap buka/unduh
   * dicatat, supaya kalau dokumen bocor bisa ditelusuri siapa yang membuka. */
  await logAudit({
    eventType: "party_document.view",
    userId: session.user.id,
    entityType: "party_document",
    entityId: doc.id,
    payload: {
      summary: `${download ? "Unduh" : "Buka"} dokumen "${doc.title}" (${doc.fileName})`,
      context: { partyType: doc.partyType, partyId: doc.partyId, docType: doc.docType, download },
    },
    metadata: { outletId: session.user.outletId, actorRole: session.user.role },
  });
  return new Response(new Uint8Array(data), {
    headers: {
      "Content-Type": doc.mimeType,
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(doc.fileName)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
