import { describe, expect, it } from "vitest";
import {
  decideSettlementResync,
  type ResyncFacts,
} from "@/features/finance/settlement-resync-pure";
import { paymentsMatchPosted } from "@/features/accounting/daily-sales-pure";

/* 28 Nov 2026: settlement QRIS 512.000 dibuat 01:46, koreksi QRIS → Tunai
 * Rp 59.000 baru disetujui 12:16. POS tinggal 453.000. */
const facts = (over: Partial<ResyncFacts> = {}): ResyncFacts => ({
  source: "auto_pos",
  singleDay: true,
  settlementGross: 512_000,
  posGross: 453_000,
  hasPostedJournal: true,
  hasActiveRevision: false,
  reclassed: false,
  hasPartialRefund: false,
  periodOpen: true,
  ...over,
});

describe("decideSettlementResync (AE-270)", () => {
  it("koreksi POS yang menyusul → settlement disamakan", () => {
    expect(decideSettlementResync(facts()).action).toBe("resync");
  });

  it("angka sama → tidak disentuh", () => {
    expect(decideSettlementResync(facts({ posGross: 512_000 })).action).toBe(
      "none",
    );
  });

  it("CSV / manual / rentang banyak hari tidak pernah disentuh", () => {
    for (const over of [
      { source: "csv" as const },
      { source: "manual" as const },
      { singleDay: false },
    ]) {
      expect(decideSettlementResync(facts(over)).action).toBe("none");
    }
  });

  it("keadaan yang butuh manusia dilaporkan, bukan diubah", () => {
    for (const over of [
      { hasActiveRevision: true },
      { reclassed: true },
      { hasPartialRefund: true },
      { periodOpen: false },
      { hasPostedJournal: false },
    ]) {
      expect(decideSettlementResync(facts(over)).action).toBe("attention");
    }
  });

  it("satu-satunya transaksi EDC dikoreksi → nol, lalu boleh terisi lagi", () => {
    expect(decideSettlementResync(facts({ posGross: 0 })).action).toBe("resync");
    expect(
      decideSettlementResync(
        facts({ settlementGross: 0, hasPostedJournal: false }),
      ).action,
    ).toBe("resync");
  });
});

describe("paymentsMatchPosted (AE-270)", () => {
  /* 7 Des 2026 — total sama, pembagiannya beda Rp 73.000. */
  const pos = [
    { paymentMethod: "cash" as const, amount: 142_000 },
    { paymentMethod: "qris" as const, amount: 1_030_000 },
  ];

  it("koreksi Tunai → QRIS terdeteksi walau totalnya tidak berubah", () => {
    const posted = new Map([
      ["1101", 215_000],
      ["1120", 957_000],
      ["4101", -179_000],
    ]);
    expect(paymentsMatchPosted(pos, posted)).toBe(false);
  });

  it("jurnal yang sudah benar tidak diposting ulang", () => {
    const posted = new Map([
      ["1101", 142_000],
      ["1120", 1_030_000],
      ["4101", -179_000],
    ]);
    expect(paymentsMatchPosted(pos, posted)).toBe(true);
  });

  it("metode yang hilang sama sekali dari POS ikut terdeteksi", () => {
    const posted = new Map([
      ["1101", 142_000],
      ["1120", 1_030_000],
      ["1121", 50_000],
    ]);
    expect(paymentsMatchPosted(pos, posted)).toBe(false);
  });
});
