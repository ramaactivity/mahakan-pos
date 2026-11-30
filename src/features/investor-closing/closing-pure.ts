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

/* ── Tempel dari spreadsheet (bagi hasil s.d. akhir 2024) ── */

/** "Rp 150.000" / "150,000" / "1.234.567,00" → 150000 / 150000 / 1234567. null kalau bukan angka. */
export function parseRupiahText(raw: string): number | null {
  let t = raw.replace(/rp/gi, "").replace(/\s/g, "");
  // A cell with letters left (e.g. header "Bagi hasil 2024") is not an amount.
  if (!/\d/.test(t) || /[a-z]/i.test(t)) return null;
  // Drop 1–2 decimal digits after the LAST separator when another separator precedes it.
  if (/[.,]\d{1,2}$/.test(t) && /[.,].*[.,]\d{1,2}$/.test(t)) t = t.replace(/[.,]\d{1,2}$/, "");
  const digits = t.replace(/\D/g, "");
  return digits ? Number(digits) : null;
}

export function normalizeName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

export interface PasteMatch {
  line: number;
  name: string;
  amount: number;
  investorId: string | null;
  /** matched | not_found | ambiguous | no_amount */
  status: "matched" | "not_found" | "ambiguous" | "no_amount";
}

/**
 * Tiap baris: nama lalu nominal (dipisah tab dari Sheets, atau ; / ,
 * terakhir). Nama dicocokkan PERSIS setelah dinormalkan (huruf kecil, tanpa
 * tanda baca). Nama yang cocok ke >1 investor TIDAK ditebak.
 */
export function matchPastedBagiHasil(
  text: string,
  people: Array<{ investorId: string; fullName: string }>,
): PasteMatch[] {
  const index = new Map<string, string[]>();
  for (const p of people) {
    const k = normalizeName(p.fullName);
    index.set(k, [...(index.get(k) ?? []), p.investorId]);
  }
  const out: PasteMatch[] = [];
  text.split(/\r?\n/).forEach((rawLine, i) => {
    const line = rawLine.trim();
    if (!line) return;
    const cells = line.includes("\t") ? line.split("\t") : line.split(/;|\s{2,}/);
    const cleaned = cells.map((c) => c.trim()).filter(Boolean);
    if (cleaned.length < 2) {
      out.push({ line: i + 1, name: line, amount: 0, investorId: null, status: "no_amount" });
      return;
    }
    const amount = parseRupiahText(cleaned[cleaned.length - 1]);
    const name = cleaned.slice(0, -1).join(" ");
    if (amount === null) {
      // Header row ("Nama | Bagi hasil 2024") — the amount cell has words: skip silently.
      if (/[a-z]/i.test(cleaned[cleaned.length - 1].replace(/rp/gi, ""))) return;
      out.push({ line: i + 1, name, amount: 0, investorId: null, status: "no_amount" });
      return;
    }
    const hits = index.get(normalizeName(name)) ?? [];
    out.push({
      line: i + 1,
      name,
      amount,
      investorId: hits.length === 1 ? hits[0] : null,
      status: hits.length === 1 ? "matched" : hits.length > 1 ? "ambiguous" : "not_found",
    });
  });
  return out;
}
