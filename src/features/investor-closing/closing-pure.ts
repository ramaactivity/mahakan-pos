/**
 * Sesi AE-268 — rumus penutupan investor (tanpa DB, bisa dites).
 *
 * Saldo akhir = modal + bagi hasil yang sudah didapat.
 *
 * Jurnal saat diproses:
 *  - Diikhlaskan: Dr 3101 Modal / Cr 3301 Saldo Laba Ditahan sebesar modal.
 *    Bagi hasil yang belum pernah dibukukan tidak dijurnal (tidak dibayar).
 *  - Jadi hutang sebesar D (default = saldo akhir):
 *      Dr 3101 Modal          modal
 *      Dr 3201 Prive Owner    D − modal   (bagian bagi hasil; akun yang sama
 *                                          dengan jurnal distribusi lama)
 *        Cr 2150 Hutang Kreditur  D
 *    Kalau D < modal (kesepakatan lebih kecil), selisihnya dilepas:
 *        Cr 3301 Saldo Laba Ditahan  modal − D
 */

export type ClosingDecision = "pending" | "ikhlas" | "hutang" | "owner";

export interface ClosingLine {
  accountCode: "3101" | "3201" | "3301" | "2150";
  debit: number;
  credit: number;
  description: string;
}

export function saldoAkhir(modal: number, bagiHasil: number): number {
  return Math.max(0, Math.floor(modal)) + Math.max(0, Math.floor(bagiHasil));
}

/** Nominal hutang yang dipakai: kesepakatan kalau diisi, kalau tidak saldo akhir. */
export function debtAmount(modal: number, bagiHasil: number, override: number | null): number {
  return override != null ? Math.max(0, Math.floor(override)) : saldoAkhir(modal, bagiHasil);
}

export function buildClosingLines(input: {
  decision: "ikhlas" | "hutang";
  investorName: string;
  modal: number;
  bagiHasil: number;
  debtOverride: number | null;
}): ClosingLine[] {
  const modal = Math.max(0, Math.floor(input.modal));
  const name = input.investorName;
  if (input.decision === "ikhlas") {
    if (modal === 0) return [];
    return [
      { accountCode: "3101", debit: modal, credit: 0, description: `Modal ${name} diikhlaskan` },
      { accountCode: "3301", debit: 0, credit: modal, description: `Modal ${name} dilepas saat penutupan` },
    ];
  }
  const debt = debtAmount(modal, input.bagiHasil, input.debtOverride);
  const lines: ClosingLine[] = [];
  if (modal > 0) lines.push({ accountCode: "3101", debit: modal, credit: 0, description: `Modal ${name} dipindah jadi hutang` });
  if (debt > modal) {
    lines.push({ accountCode: "3201", debit: debt - modal, credit: 0, description: `Bagi hasil ${name} yang belum dibayar` });
  }
  if (debt > 0) lines.push({ accountCode: "2150", debit: 0, credit: debt, description: `Hutang kreditur ${name} (penutupan)` });
  if (debt < modal) {
    lines.push({ accountCode: "3301", debit: 0, credit: modal - debt, description: `Sisa modal ${name} dilepas (kesepakatan)` });
  }
  return lines;
}
