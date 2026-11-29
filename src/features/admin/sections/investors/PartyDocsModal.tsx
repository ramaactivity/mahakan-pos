"use client";

import { useEffect, useRef, useState } from "react";
import { Download, Eye, FileText, Image as ImageIcon, Trash2, Upload, X } from "lucide-react";
import { Badge, Button, DatePicker, Input, Modal, Spinner, toast } from "@/components/ui";
import {
  deletePartyDocument,
  isOk,
  listPartyDocuments,
  PARTY_DOC_ACCEPT,
  PARTY_DOC_MAX_BYTES,
  PARTY_DOC_TYPE_LABELS,
  PARTY_DOC_TYPES,
  type PartyDocType,
  type PartyDocument,
  type PartyType,
} from "@/features/party-documents";
import { formatIndonesianDateTime } from "@/lib/date";
import { todayJakarta } from "@/lib/tz";
import { cn } from "@/lib/utils";

/**
 * Sesi AE-264 — dokumen kontrak / KTP / NPWP per investor, pengelola,
 * kreditur. File disimpan privat di Google Drive dan dibuka lewat server
 * (owner saja), bukan link publik.
 */

const PARTY_NOUN: Record<PartyType, string> = {
  investor: "investor",
  pengelola: "pengelola",
  creditor: "kreditur",
};

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

interface PartyDocsModalProps {
  open: boolean;
  partyType: PartyType;
  party: { id: string; fullName: string } | null;
  onClose: () => void;
  onChanged?: () => void;
}

export function PartyDocsModal({ open, partyType, party, onClose, onChanged }: PartyDocsModalProps) {
  const [docs, setDocs] = useState<PartyDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [docType, setDocType] = useState<PartyDocType>("kontrak");
  const [title, setTitle] = useState("");
  const [titleTouched, setTitleTouched] = useState(false);
  const [expiresAt, setExpiresAt] = useState("");
  const [notes, setNotes] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open || !party) return;
    let cancelled = false;
    /* eslint-disable react-hooks/set-state-in-effect */
    setLoading(true);
    setConfirmDeleteId(null);
    /* eslint-enable react-hooks/set-state-in-effect */
    void (async () => {
      const res = await listPartyDocuments(partyType, party.id);
      if (cancelled) return;
      if (isOk(res)) setDocs(res.data);
      else toast.error(res.error.message);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, party, partyType, refreshKey]);

  useEffect(() => {
    if (!open || !party) return;
    /* eslint-disable react-hooks/set-state-in-effect */
    setDocType("kontrak");
    setTitle(`Kontrak ${party.fullName}`);
    setTitleTouched(false);
    setExpiresAt("");
    setNotes("");
    setFile(null);
    setError(null);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [open, party]);

  function pickType(t: PartyDocType) {
    setDocType(t);
    if (!titleTouched && party) setTitle(`${PARTY_DOC_TYPE_LABELS[t]} ${party.fullName}`);
    if (t !== "kontrak") setExpiresAt("");
  }

  function acceptFile(f: File | undefined) {
    if (!f) return;
    setError(null);
    if (f.size > PARTY_DOC_MAX_BYTES) {
      setError("Ukuran file maksimal 10 MB");
      return;
    }
    if (!PARTY_DOC_ACCEPT.split(",").includes(f.type)) {
      setError("File harus PDF, JPG, PNG, atau WebP");
      return;
    }
    setFile(f);
  }

  async function handleUpload() {
    if (!party || !file || submitting) return;
    if (title.trim().length === 0) {
      setError("Judul dokumen wajib diisi");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("partyType", partyType);
      fd.append("partyId", party.id);
      fd.append("docType", docType);
      fd.append("title", title.trim());
      if (expiresAt) fd.append("expiresAt", expiresAt);
      if (notes.trim()) fd.append("notes", notes.trim());
      const res = await fetch("/api/v1/party-documents/upload", { method: "POST", body: fd });
      const json = (await res.json()) as
        | { success: true; data: { doc: PartyDocument; folderPath: string } }
        | { success: false; error: { message: string } };
      if (!json.success) {
        setError(json.error.message);
        return;
      }
      toast.success(`${PARTY_DOC_TYPE_LABELS[docType]} tersimpan`);
      setFile(null);
      setNotes("");
      setExpiresAt("");
      setTitleTouched(false);
      setTitle(`${PARTY_DOC_TYPE_LABELS[docType]} ${party.fullName}`);
      setRefreshKey((k) => k + 1);
      onChanged?.();
    } catch {
      setError("Upload gagal. Cek koneksi lalu coba lagi.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(doc: PartyDocument) {
    setDeletingId(doc.id);
    const res = await deletePartyDocument(doc.id);
    setDeletingId(null);
    setConfirmDeleteId(null);
    if (!isOk(res)) {
      toast.error(res.error.message);
      return;
    }
    toast.success(`${doc.title} dihapus`);
    setRefreshKey((k) => k + 1);
    onChanged?.();
  }

  if (!party) return null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Dokumen ${party.fullName}`}
      description={`Kontrak, KTP, dan dokumen penting ${PARTY_NOUN[partyType]} ini. Tersimpan privat di Google Drive, hanya Owner yang bisa membuka.`}
      size="lg"
      footer={
        <Button variant="ghost" onClick={onClose}>
          Tutup
        </Button>
      }
    >
      <div className="space-y-5">
        <section className="rounded-2xl border border-neutral-200 bg-white p-4">
          <h3 className="text-sm font-semibold text-neutral-900">Unggah dokumen</h3>

          <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label="Jenis dokumen">
            {PARTY_DOC_TYPES.map((t) => (
              <button
                key={t}
                type="button"
                role="radio"
                aria-checked={docType === t}
                onClick={() => pickType(t)}
                disabled={submitting}
                className={cn(
                  "min-h-9 rounded-full border px-3.5 text-sm font-medium transition-colors",
                  docType === t
                    ? "border-mahakan-green-700 bg-mahakan-green-700 text-white"
                    : "border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50",
                )}
              >
                {PARTY_DOC_TYPE_LABELS[t]}
              </button>
            ))}
          </div>

          <div className={cn("mt-3 grid gap-3", docType === "kontrak" ? "sm:grid-cols-[minmax(0,1fr)_220px]" : "")}>
            <Input
              label="Judul"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value.slice(0, 200));
                setTitleTouched(true);
              }}
              disabled={submitting}
            />
            {docType === "kontrak" ? (
              <DatePicker
                label="Berlaku sampai (opsional)"
                value={expiresAt || null}
                onChange={(v) => setExpiresAt(v ?? "")}
                disabled={submitting}
              />
            ) : null}
          </div>

          <div
            className={cn(
              "mt-3 rounded-xl border border-dashed p-4 transition-colors",
              dragging ? "border-mahakan-green-700 bg-mahakan-green-50" : "border-neutral-300 bg-neutral-50",
            )}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              acceptFile(e.dataTransfer.files?.[0]);
            }}
          >
            {file ? (
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2">
                  {file.type === "application/pdf" ? (
                    <FileText className="size-5 shrink-0 text-mahakan-green-700" aria-hidden />
                  ) : (
                    <ImageIcon className="size-5 shrink-0 text-mahakan-green-700" aria-hidden />
                  )}
                  <span className="truncate text-sm font-medium text-neutral-900">{file.name}</span>
                  <span className="shrink-0 text-xs text-neutral-500">{formatSize(file.size)}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setFile(null)}
                  disabled={submitting}
                  aria-label="Batal pilih file"
                  className="rounded-md p-1.5 text-neutral-500 hover:bg-neutral-200 hover:text-neutral-900"
                >
                  <X className="size-4" aria-hidden />
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <Button type="button" variant="secondary" onClick={() => fileInputRef.current?.click()} disabled={submitting}>
                  <Upload className="size-4" aria-hidden /> Pilih file
                </Button>
                <p className="text-xs text-neutral-500">atau tarik file ke sini. PDF, JPG, PNG, WebP, maksimal 10 MB.</p>
              </div>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept={PARTY_DOC_ACCEPT}
              className="hidden"
              onChange={(e) => {
                acceptFile(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </div>

          <Input
            label="Catatan (opsional)"
            value={notes}
            onChange={(e) => setNotes(e.target.value.slice(0, 500))}
            disabled={submitting}
            className="mt-3"
          />

          {error ? (
            <p role="alert" className="mt-3 text-sm font-medium text-danger-500">
              {error}
            </p>
          ) : null}

          <Button onClick={handleUpload} loading={submitting} disabled={!file} className="mt-3">
            <Upload className="size-4" aria-hidden /> Unggah {PARTY_DOC_TYPE_LABELS[docType]}
          </Button>
        </section>

        <section>
          <h3 className="mb-2 text-sm font-semibold text-neutral-900">
            Tersimpan{docs.length > 0 ? ` (${docs.length})` : ""}
          </h3>
          {loading ? (
            <div className="flex h-20 items-center justify-center">
              <Spinner className="size-5 text-mahakan-green-700" />
            </div>
          ) : docs.length === 0 ? (
            <p className="rounded-xl border border-dashed border-neutral-300 bg-neutral-50 p-4 text-center text-sm text-neutral-500">
              Belum ada dokumen untuk {PARTY_NOUN[partyType]} ini.
            </p>
          ) : (
            <ul className="space-y-2">
              {docs.map((d) => {
                const expired = d.expiresAt ? d.expiresAt < todayJakarta() : false;
                return (
                  <li key={d.id} className="rounded-xl border border-neutral-200 bg-white p-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-2.5">
                        {d.mimeType === "application/pdf" ? (
                          <FileText className="mt-0.5 size-4 shrink-0 text-neutral-500" aria-hidden />
                        ) : (
                          <ImageIcon className="mt-0.5 size-4 shrink-0 text-neutral-500" aria-hidden />
                        )}
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-neutral-900">{d.title}</span>
                            <Badge variant="neutral">{PARTY_DOC_TYPE_LABELS[d.docType]}</Badge>
                            {d.expiresAt ? (
                              <Badge variant={expired ? "warning" : "success"}>
                                {expired ? "Kedaluwarsa" : "Berlaku"} s.d. {d.expiresAt.split("-").reverse().join("/")}
                              </Badge>
                            ) : null}
                          </div>
                          <p className="mt-0.5 text-xs text-neutral-500">
                            {formatIndonesianDateTime(d.createdAt)}
                            {d.uploaderName ? ` · ${d.uploaderName}` : ""} · {formatSize(d.sizeBytes)}
                          </p>
                          {d.notes ? <p className="mt-1 text-xs text-neutral-700">{d.notes}</p> : null}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {confirmDeleteId === d.id ? (
                          <>
                            <span className="mr-1 text-xs text-neutral-700">Hapus dokumen ini?</span>
                            <Button size="sm" variant="ghost" onClick={() => setConfirmDeleteId(null)} disabled={deletingId === d.id}>
                              Batal
                            </Button>
                            <Button size="sm" variant="destructive" onClick={() => handleDelete(d)} loading={deletingId === d.id}>
                              Ya, hapus
                            </Button>
                          </>
                        ) : (
                          <>
                            <a
                              href={`/api/v1/party-documents/${d.id}/file`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-sm text-neutral-700 hover:bg-neutral-100 touch:h-11"
                            >
                              <Eye className="size-3.5" aria-hidden /> Lihat
                            </a>
                            <a
                              href={`/api/v1/party-documents/${d.id}/file?download=1`}
                              className="inline-flex h-8 items-center rounded-md px-2.5 text-neutral-700 hover:bg-neutral-100 touch:h-11"
                              aria-label={`Unduh ${d.title}`}
                              title="Unduh"
                            >
                              <Download className="size-3.5" aria-hidden />
                            </a>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setConfirmDeleteId(d.id)}
                              className="text-danger-600 hover:bg-danger-100"
                              aria-label={`Hapus ${d.title}`}
                              title="Hapus"
                            >
                              <Trash2 className="size-3.5" aria-hidden />
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </Modal>
  );
}

/** Tombol "Dokumen" di baris tabel; angka = jumlah dokumen tersimpan. */
export function PartyDocsButton({ count, onClick, name }: { count: number; onClick: () => void; name: string }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={onClick}
      title={count > 0 ? `${count} dokumen` : "Belum ada dokumen"}
      aria-label={`Dokumen ${name} (${count})`}
      className={count > 0 ? "text-mahakan-green-700" : "text-neutral-400"}
    >
      <FileText className="size-3.5" aria-hidden />
      <span className="text-xs tabular-nums">{count}</span>
    </Button>
  );
}
