/**
 * Sesi AE-270 — settlement otomatis vs penjualan POS hari yang sama.
 *
 * Settlement harian dibuat lewat tengah malam, sedangkan koreksi metode bayar
 * masih boleh disetujui sampai 24 jam setelah shift ditutup. Koreksi yang
 * menyusul membuat jurnal penjualan ikut berubah tapi settlement-nya tidak,
 * dan selisihnya menetap di piutang (25 Sep Rp 105.000, 28 Nov Rp 59.000 —
 * dua-duanya lalu direvisi seolah potongan bank).
 *
 * Fungsi ini hanya MEMUTUSKAN; dipisah dari DB supaya bisa diuji.
 */
export type ResyncFacts = {
  source: "csv" | "auto_pos" | "manual";
  singleDay: boolean;
  settlementGross: number;
  posGross: number;
  hasPostedJournal: boolean;
  hasActiveRevision: boolean;
  /** Bulan + channel ini sudah pernah lewat Pindah Rekening. */
  reclassed: boolean;
  /** Ada transaksi channel ini yang direfund sebagian pada hari itu. */
  hasPartialRefund: boolean;
  periodOpen: boolean;
};

export type ResyncDecision =
  | { action: "none" }
  | { action: "resync" }
  | { action: "attention"; reason: string };

export function decideSettlementResync(f: ResyncFacts): ResyncDecision {
  /* CSV & input manual = angka dari bank, bukan turunan POS. */
  if (f.source !== "auto_pos" || !f.singleDay) return { action: "none" };
  if (f.settlementGross === f.posGross) return { action: "none" };

  const attention = (reason: string): ResyncDecision => ({
    action: "attention",
    reason,
  });
  if (f.hasActiveRevision) {
    return attention(
      "sudah direvisi manual — batalkan revisinya, klik Generate dari POS, lalu revisi ulang kalau masih perlu",
    );
  }
  if (f.reclassed) {
    return attention("bulan ini sudah lewat Pindah Rekening");
  }
  if (f.hasPartialRefund) {
    return attention("ada refund sebagian di hari itu");
  }
  if (!f.periodOpen) {
    return attention("pembukuan bulannya sudah ditutup");
  }
  /* Jurnal yang sengaja dibatalkan owner tidak boleh hidup lagi sendiri.
   * Gross 0 = pernah dinolkan oleh penyesuaian ini, jadi aman diisi lagi. */
  if (!f.hasPostedJournal && f.settlementGross > 0) {
    return attention("jurnal pencairannya sudah dibatalkan");
  }
  return { action: "resync" };
}
