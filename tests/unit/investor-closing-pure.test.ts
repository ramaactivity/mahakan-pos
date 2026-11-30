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
