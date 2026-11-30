import { describe, expect, it } from "vitest";
import { buildClosingLines, debtAmount, saldoAkhir } from "@/features/investor-closing/closing-pure";

const sum = (lines: ReturnType<typeof buildClosingLines>, k: "debit" | "credit") =>
  lines.reduce((s, l) => s + l[k], 0);

describe("investor closing", () => {
  it("saldo akhir = modal + bagi hasil (contoh owner: 5jt + 150rb)", () => {
    expect(saldoAkhir(5_000_000, 150_000)).toBe(5_150_000);
    expect(debtAmount(5_000_000, 150_000, null)).toBe(5_150_000);
    expect(debtAmount(5_000_000, 150_000, 4_000_000)).toBe(4_000_000);
  });

  it("jadi hutang default: Dr 3101 modal + Dr 3201 bagi hasil / Cr 2150 saldo akhir", () => {
    const l = buildClosingLines({ decision: "hutang", investorName: "A", modal: 5_000_000, bagiHasil: 150_000, debtOverride: null });
    expect(l.map((x) => [x.accountCode, x.debit, x.credit])).toEqual([
      ["3101", 5_000_000, 0],
      ["3201", 150_000, 0],
      ["2150", 0, 5_150_000],
    ]);
    expect(sum(l, "debit")).toBe(sum(l, "credit"));
  });

  it("hutang lebih kecil dari modal: selisih dilepas ke 3301, tetap seimbang", () => {
    const l = buildClosingLines({ decision: "hutang", investorName: "A", modal: 5_000_000, bagiHasil: 150_000, debtOverride: 3_000_000 });
    expect(l.find((x) => x.accountCode === "3201")).toBeUndefined();
    expect(l.find((x) => x.accountCode === "3301")?.credit).toBe(2_000_000);
    expect(sum(l, "debit")).toBe(sum(l, "credit"));
  });

  it("diikhlaskan: Dr 3101 / Cr 3301 sebesar modal, bagi hasil tidak dijurnal", () => {
    const l = buildClosingLines({ decision: "ikhlas", investorName: "A", modal: 500_000, bagiHasil: 20_000, debtOverride: null });
    expect(l.map((x) => [x.accountCode, x.debit, x.credit])).toEqual([
      ["3101", 500_000, 0],
      ["3301", 0, 500_000],
    ]);
  });

  it("modal 0 & diikhlaskan → tanpa jurnal", () => {
    expect(buildClosingLines({ decision: "ikhlas", investorName: "A", modal: 0, bagiHasil: 0, debtOverride: null })).toEqual([]);
  });
});

import { matchPastedBagiHasil, parseRupiahText } from "@/features/investor-closing/closing-pure";

describe("tempel bagi hasil dari spreadsheet", () => {
  it("membaca format rupiah umum", () => {
    expect(parseRupiahText("Rp 150.000")).toBe(150_000);
    expect(parseRupiahText("150,000")).toBe(150_000);
    expect(parseRupiahText("1.234.567,00")).toBe(1_234_567);
    expect(parseRupiahText("Bagi hasil")).toBeNull();
  });

  it("cocok persis, lewati header, tidak menebak nama kembar", () => {
    const people = [
      { investorId: "a", fullName: "Aina Noor Ade Faradilla" },
      { investorId: "b", fullName: "Devi Damayanti" },
      { investorId: "c1", fullName: "Dian" },
      { investorId: "c2", fullName: "DIAN" },
    ];
    const text = ["Nama\tBagi hasil 2024", "aina noor ade faradilla\tRp 150.000", "Devi Damayanti\t75000", "Dian\t10.000", "Orang Lain\t5.000"].join("\n");
    const r = matchPastedBagiHasil(text, people);
    expect(r.map((x) => [x.status, x.investorId, x.amount])).toEqual([
      ["matched", "a", 150_000],
      ["matched", "b", 75_000],
      ["ambiguous", null, 10_000],
      ["not_found", null, 5_000],
    ]);
  });
});
