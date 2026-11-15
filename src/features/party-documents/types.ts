/**
 * Sesi AE-264 — dokumen kontrak & identitas investor / pengelola / kreditur.
 * Konstanta & tipe di modul biasa (bukan file "use server").
 */

export type PartyType = "investor" | "pengelola" | "creditor";
export type PartyDocType =
  | "kontrak"
  | "ktp"
  | "npwp"
  | "bukti_transfer"
  | "lainnya";

export const PARTY_TYPES: readonly PartyType[] = ["investor", "pengelola", "creditor"];
export const PARTY_DOC_TYPES: readonly PartyDocType[] = [
  "kontrak",
  "ktp",
  "npwp",
  "bukti_transfer",
  "lainnya",
];

export const PARTY_DOC_TYPE_LABELS: Record<PartyDocType, string> = {
  kontrak: "Kontrak",
  ktp: "KTP",
  npwp: "NPWP",
  bukti_transfer: "Bukti transfer",
  lainnya: "Lainnya",
};

/** Nama subfolder Drive per jenis pihak. */
export const PARTY_GROUP_LABELS: Record<PartyType, string> = {
  investor: "Investor",
  pengelola: "Pengelola",
  creditor: "Kreditur",
};

export const PARTY_DOC_MAX_BYTES = 10 * 1024 * 1024;
export const PARTY_DOC_ACCEPT = "application/pdf,image/jpeg,image/png,image/webp";

export interface PartyDocument {
  id: string;
  partyType: PartyType;
  partyId: string;
  docType: PartyDocType;
  title: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  expiresAt: string | null;
  notes: string | null;
  createdAt: string;
  uploaderName: string | null;
}

export type ApiResult<T> =
  | { success: true; data: T }
  | {
      success: false;
      error: { code: string; message: string; field?: string };
    };

export function ok<T>(data: T): ApiResult<T> {
  return { success: true, data };
}

export function fail(
  code: string,
  message: string,
  field?: string,
): ApiResult<never> {
  return { success: false, error: { code, message, field } };
}

export function isOk<T>(
  res: ApiResult<T>,
): res is { success: true; data: T } {
  return res.success === true;
}
