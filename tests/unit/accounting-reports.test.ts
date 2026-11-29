import { describe, it, expect } from "vitest";
import {
  computeOpeningBalanceTotals,
  mapOpeningBalance,
  mapPeriodClose,
} from "@/features/accounting/mapping";
import {
  buildBalanceSheet,
  buildGeneralLedger,
  buildIncomeStatement,
  buildTrialBalance,
  buildValidationReport,
  type AccountBalanceRow,
} from "@/features/accounting/reports";

function sumDr(lines: Array<{ debit?: number; credit?: number }>) {
  return lines.reduce((s, l) => s + (l.debit ?? 0), 0);
}
function sumCr(lines: Array<{ debit?: number; credit?: number }>) {
  return lines.reduce((s, l) => s + (l.credit ?? 0), 0);
}

const baseInput = {
  outletId: "o-1",
  entryDate: "2026-05-31",
  kasDrawer: 0,
  kasBrankas: 0,
  bankBca: 0,
  bankBri: 0,
  bankLain: 0,
  piutangQris: 0,
  piutangEdcBca: 0,
  piutangGofood: 0,
  piutangGrabfood: 0,
  piutangShopeefood: 0,
  biayaDibayarDimuka: 0,
  persediaanKitchen: 0,
  persediaanBar: 0,
  persediaanPendukung: 0,
  hutangDagang: 0,
  modalOwner: 0,
  saldoLaba: 0,
};

// ============================================================
// mapOpeningBalance
// ============================================================

describe("mapOpeningBalance", () => {
  it("simple balanced: kas + modal", () => {
    const lines = mapOpeningBalance({
      ...baseInput,
      kasDrawer: 5_000_000,
      modalOwner: 5_000_000,
    });
    expect(sumDr(lines)).toBe(5_000_000);
    expect(sumCr(lines)).toBe(5_000_000);
    expect(lines.find((l) => l.accountCode === "1101")?.debit).toBe(5000000);
    expect(lines.find((l) => l.accountCode === "3101")?.credit).toBe(5000000);
  });

  it("complex: kas + bank + persediaan vs modal + saldo laba", () => {
    const lines = mapOpeningBalance({
      ...baseInput,
      kasDrawer: 1_000_000,
      bankBca: 10_000_000,
      bankBri: 5_000_000,
      persediaanKitchen: 3_000_000,
      persediaanBar: 2_000_000,
      modalOwner: 18_000_000,
      saldoLaba: 3_000_000,
    });
    expect(sumDr(lines)).toBe(21_000_000);
    expect(sumCr(lines)).toBe(21_000_000);
  });

  it("with hutang dagang: balance still correct", () => {
    const lines = mapOpeningBalance({
      ...baseInput,
      bankBca: 5_000_000,
      persediaanKitchen: 2_000_000,
      hutangDagang: 1_000_000,
      modalOwner: 6_000_000,
    });
    expect(sumDr(lines)).toBe(sumCr(lines));
  });

  it("imbalanced throws", () => {
    expect(() =>
      mapOpeningBalance({
        ...baseInput,
        kasDrawer: 1_000,
        modalOwner: 999,
      }),
    ).toThrow(/IMBALANCED/);
  });

  it("zero everywhere throws TOO_FEW_LINES", () => {
    expect(() => mapOpeningBalance(baseInput)).toThrow(/TOO_FEW_LINES/);
  });

  it("skips zero amounts (no Dr 0 lines)", () => {
    const lines = mapOpeningBalance({
      ...baseInput,
      kasDrawer: 100_000,
      modalOwner: 100_000,
    });
    // Only 2 lines: kas + modal. No persediaan/bank/dll.
    expect(lines.length).toBe(2);
  });
});

describe("computeOpeningBalanceTotals", () => {
  it("computes diff correctly", () => {
    const totals = computeOpeningBalanceTotals({
      ...baseInput,
      kasDrawer: 1000,
      modalOwner: 800,
    });
    expect(totals.totalDebit).toBe(1000);
    expect(totals.totalCredit).toBe(800);
    expect(totals.diff).toBe(200);
  });
});

// ============================================================
// mapPeriodClose
// ============================================================

describe("mapPeriodClose", () => {
  const base = {
    outletId: "o-1",
    entryDate: "2026-06-30",
    periodLabel: "2026-06",
  };

  it("pure profit period: revenue closed, transferred ke 3301", () => {
    const lines = mapPeriodClose({
      ...base,
      balances: [
        {
          code: "4101",
          type: "revenue",
          balance: 10_000_000,
          accountId: "rev-1",
        },
        {
          code: "5101",
          type: "cogs",
          balance: 3_000_000,
          accountId: "cogs-1",
        },
        {
          code: "6101",
          type: "expense",
          balance: 2_000_000,
          accountId: "exp-1",
        },
      ],
    });
    expect(sumDr(lines)).toBe(sumCr(lines));
    // Net profit = 10M - 3M - 2M = 5M ke 3301
    expect(
      lines.find((l) => l.accountCode === "3301" && l.credit)?.credit,
    ).toBe(5_000_000);
  });

  it("pure loss period: expense > revenue, transferred from 3301", () => {
    const lines = mapPeriodClose({
      ...base,
      balances: [
        { code: "4101", type: "revenue", balance: 1_000_000, accountId: "r1" },
        { code: "6101", type: "expense", balance: 3_000_000, accountId: "e1" },
      ],
    });
    expect(sumDr(lines)).toBe(sumCr(lines));
    // Net loss = 2M, Dr 3301
    expect(
      lines.find((l) => l.accountCode === "3301" && l.debit)?.debit,
    ).toBe(2_000_000);
  });

  it("zero net (revenue = expense): no 3301 transfer", () => {
    const lines = mapPeriodClose({
      ...base,
      balances: [
        { code: "4101", type: "revenue", balance: 5_000_000, accountId: "r1" },
        { code: "6101", type: "expense", balance: 5_000_000, accountId: "e1" },
      ],
    });
    expect(sumDr(lines)).toBe(sumCr(lines));
    expect(lines.find((l) => l.accountCode === "3301")).toBeUndefined();
  });

  it("contra-revenue (4110 Diskon) handled correctly", () => {
    const lines = mapPeriodClose({
      ...base,
      balances: [
        { code: "4101", type: "revenue", balance: 10_000_000, accountId: "r1" },
        { code: "4110", type: "revenue", balance: 1_000_000, accountId: "r2" }, // contra Dr balance
      ],
    });
    expect(sumDr(lines)).toBe(sumCr(lines));
    // Net to 3301 = 10M - 1M = 9M profit
    expect(
      lines.find((l) => l.accountCode === "3301" && l.credit)?.credit,
    ).toBe(9_000_000);
  });

  it("skips asset/liability/equity accounts (carry forward)", () => {
    const lines = mapPeriodClose({
      ...base,
      balances: [
        { code: "1101", type: "asset", balance: 5_000_000, accountId: "a1" },
        { code: "2101", type: "liability", balance: 1_000_000, accountId: "l1" },
        { code: "4101", type: "revenue", balance: 2_000_000, accountId: "r1" },
      ],
    });
    expect(lines.find((l) => l.accountCode === "1101")).toBeUndefined();
    expect(lines.find((l) => l.accountCode === "2101")).toBeUndefined();
    expect(lines.find((l) => l.accountCode === "4101")).toBeDefined();
  });
});

// ============================================================
// buildTrialBalance
// ============================================================

describe("buildTrialBalance", () => {
  it("balances debit-normal asset (kas drawer Rp 5jt)", () => {
    const balances: AccountBalanceRow[] = [
      {
        accountId: "a1",
        code: "1101",
        name: "Kas Tunai",
        type: "asset",
        normalBalance: "debit",
        isContra: false,
        parentCode: null,
        debitTotal: 5_000_000,
        creditTotal: 0,
      },
      {
        accountId: "a2",
        code: "3101",
        name: "Modal",
        type: "equity",
        normalBalance: "credit",
        isContra: false,
        parentCode: null,
        debitTotal: 0,
        creditTotal: 5_000_000,
      },
    ];
    const tb = buildTrialBalance(balances);
    expect(tb.balanced).toBe(true);
    expect(tb.totalDebit).toBe(5_000_000);
    expect(tb.totalCredit).toBe(5_000_000);
    expect(tb.rows[0].code).toBe("1101");
    expect(tb.rows[0].debit).toBe(5_000_000);
    expect(tb.rows[1].credit).toBe(5_000_000);
  });

  it("skips zero-balance rows", () => {
    const balances: AccountBalanceRow[] = [
      {
        accountId: "a1",
        code: "9999",
        name: "Empty",
        type: "asset",
        normalBalance: "debit",
        isContra: false,
        parentCode: null,
        debitTotal: 0,
        creditTotal: 0,
      },
    ];
    expect(buildTrialBalance(balances).rows.length).toBe(0);
  });
});

// ============================================================
// buildIncomeStatement
// ============================================================

describe("buildIncomeStatement", () => {
  it("computes net income correctly", () => {
    const balances: AccountBalanceRow[] = [
      {
        accountId: "r1",
        code: "4101",
        name: "Penjualan Makanan",
        type: "revenue",
        normalBalance: "credit",
        isContra: false,
        parentCode: null,
        debitTotal: 0,
        creditTotal: 5_000_000,
      },
      {
        accountId: "r2",
        code: "4110",
        name: "Diskon",
        type: "revenue",
        normalBalance: "debit",
        isContra: true,
        parentCode: null,
        debitTotal: 200_000,
        creditTotal: 0,
      },
      {
        accountId: "c1",
        code: "5101",
        name: "HPP",
        type: "cogs",
        normalBalance: "debit",
        isContra: false,
        parentCode: null,
        debitTotal: 1_500_000,
        creditTotal: 0,
      },
      {
        accountId: "e1",
        code: "6101",
        name: "Gaji",
        type: "expense",
        normalBalance: "debit",
        isContra: false,
        parentCode: null,
        debitTotal: 1_000_000,
        creditTotal: 0,
      },
    ];
    const is = buildIncomeStatement(balances, "Juni 2026");
    expect(is.revenue.subtotal).toBe(5_000_000);
    expect(is.revenueContra.subtotal).toBe(200_000);
    expect(is.netRevenue).toBe(4_800_000);
    expect(is.cogs.subtotal).toBe(1_500_000);
    expect(is.grossProfit).toBe(3_300_000);
    expect(is.expenses.subtotal).toBe(1_000_000);
    expect(is.netIncome).toBe(2_300_000);
  });
});

// ============================================================
// buildBalanceSheet
// ============================================================

describe("buildBalanceSheet", () => {
  it("balances: assets = liab + equity", () => {
    const balances: AccountBalanceRow[] = [
      {
        accountId: "a1",
        code: "1101",
        name: "Kas",
        type: "asset",
        normalBalance: "debit",
        isContra: false,
        parentCode: null,
        debitTotal: 10_000_000,
        creditTotal: 0,
      },
      {
        accountId: "l1",
        code: "2101",
        name: "Hutang",
        type: "liability",
        normalBalance: "credit",
        isContra: false,
        parentCode: null,
        debitTotal: 0,
        creditTotal: 3_000_000,
      },
      {
        accountId: "e1",
        code: "3101",
        name: "Modal",
        type: "equity",
        normalBalance: "credit",
        isContra: false,
        parentCode: null,
        debitTotal: 0,
        creditTotal: 7_000_000,
      },
    ];
    const bs = buildBalanceSheet(balances, "2026-06-30");
    expect(bs.totalAssets).toBe(10_000_000);
    expect(bs.totalLiabilities).toBe(3_000_000);
    expect(bs.totalEquity).toBe(7_000_000);
    expect(bs.balanced).toBe(true);
  });

  it("with current period net income added to 3302", () => {
    const balances: AccountBalanceRow[] = [
      {
        accountId: "a1",
        code: "1101",
        name: "Kas",
        type: "asset",
        normalBalance: "debit",
        isContra: false,
        parentCode: null,
        debitTotal: 5_000_000,
        creditTotal: 0,
      },
      {
        accountId: "e1",
        code: "3101",
        name: "Modal",
        type: "equity",
        normalBalance: "credit",
        isContra: false,
        parentCode: null,
        debitTotal: 0,
        creditTotal: 3_000_000,
      },
    ];
    const bs = buildBalanceSheet(balances, "2026-06-30", 2_000_000);
    // 3302 added with net income 2M. Total equity = 3M + 2M = 5M = total assets.
    expect(bs.totalEquity).toBe(5_000_000);
    expect(bs.balanced).toBe(true);
  });

  /* Sesi AE-63 phase4 — regression test untuk bug "Neraca tidak balance
   * karena laba rugi berjalan 0". Replicate scenario real production:
   * period belum di-close, revenue + cogs + expense punya running balance
   * dari journal entries POS sale + purchase + payroll. 3302 belum
   * di-bump di ledger (no closing entry).
   *
   * Pre-fix: fetchBalanceSheet pass `0` → 3302 hilang dari Neraca →
   * totalEquity terlalu kecil → assets ≠ liab+equity, balanced=false.
   * Post-fix: caller compute netIncome via buildIncomeStatement(balances)
   * lalu pass ke buildBalanceSheet → 3302 ter-supplement → balanced. */
  it("regression: pre-close running revenue + expense → Neraca tetap balance via netIncome injection", () => {
    const balances: AccountBalanceRow[] = [
      /* Asset: cash hasil POS sales. */
      {
        accountId: "a1",
        code: "1101",
        name: "Kas",
        type: "asset",
        normalBalance: "debit",
        isContra: false,
        parentCode: null,
        debitTotal: 10_000_000,
        creditTotal: 0,
      },
      /* Equity awal (modal owner). */
      {
        accountId: "e1",
        code: "3101",
        name: "Modal Owner",
        type: "equity",
        normalBalance: "credit",
        isContra: false,
        parentCode: null,
        debitTotal: 0,
        creditTotal: 7_000_000,
      },
      /* Revenue running (period open). */
      {
        accountId: "r1",
        code: "4101",
        name: "Pendapatan Penjualan",
        type: "revenue",
        normalBalance: "credit",
        isContra: false,
        parentCode: null,
        debitTotal: 0,
        creditTotal: 5_000_000,
      },
      /* COGS running. */
      {
        accountId: "c1",
        code: "5101",
        name: "HPP Penjualan",
        type: "cogs",
        normalBalance: "debit",
        isContra: false,
        parentCode: null,
        debitTotal: 1_500_000,
        creditTotal: 0,
      },
      /* Expense running. */
      {
        accountId: "x1",
        code: "6101",
        name: "Beban Operasional",
        type: "expense",
        normalBalance: "debit",
        isContra: false,
        parentCode: null,
        debitTotal: 500_000,
        creditTotal: 0,
      },
    ];
    /* Step 1: compute Income Statement netIncome from running balances. */
    const is = buildIncomeStatement(balances, "current");
    expect(is.netIncome).toBe(3_000_000); // 5M - 1.5M - 0.5M

    /* Step 2: Build Balance Sheet WITHOUT netIncome injection (pre-fix bug). */
    const bsBuggy = buildBalanceSheet(balances, "2026-06-30", 0);
    /* totalEquity = 7M (Modal). Assets = 10M. → tidak balance. */
    expect(bsBuggy.totalEquity).toBe(7_000_000);
    expect(bsBuggy.balanced).toBe(false);

    /* Step 3: Build Balance Sheet WITH netIncome injection (post-fix). */
    const bsFixed = buildBalanceSheet(balances, "2026-06-30", is.netIncome);
    /* totalEquity = 7M + 3M (3302) = 10M = totalAssets. ✓ balanced. */
    expect(bsFixed.totalEquity).toBe(10_000_000);
    expect(bsFixed.balanced).toBe(true);
    /* 3302 Laba Rugi Berjalan harus muncul di equity section. */
    const labaRugi = bsFixed.equity.find((e) => e.code === "3302");
    expect(labaRugi).toBeDefined();
    expect(labaRugi?.amount).toBe(3_000_000);
  });

  /* Sesi AE-106 — regression test untuk bug ditemukan via E2E spec
   * `balance-sheet-verify.spec.ts` (AE-105). Pre-fix: contra equity
   * Prive Owner di-store dengan amount positive tapi `totalEquity`
   * tidak negate, sehingga total kewajiban+ekuitas over-stated. Result:
   * Neraca tidak balance (drift = 2 × prive amount).
   *
   * Post-fix: totalEquity reduce respect `isContra` flag → kontra
   * equity di-subtract dari total, accounting equation holds.
   */
  it("regression AE-106: contra equity (Prive Owner) subtracted from totalEquity", () => {
    const balances: AccountBalanceRow[] = [
      /* Asset: Rp 10M */
      {
        accountId: "a1",
        code: "1101",
        name: "Kas",
        type: "asset",
        normalBalance: "debit",
        isContra: false,
        parentCode: null,
        debitTotal: 10_000_000,
        creditTotal: 0,
      },
      /* Equity normal: Modal Owner Rp 12M */
      {
        accountId: "e1",
        code: "3101",
        name: "Modal Owner",
        type: "equity",
        normalBalance: "credit",
        isContra: false,
        parentCode: null,
        debitTotal: 0,
        creditTotal: 12_000_000,
      },
      /* Contra equity: Prive Owner Rp 2M (owner ngambil duit) */
      {
        accountId: "e2",
        code: "3201",
        name: "Prive Owner",
        type: "equity",
        normalBalance: "debit",
        isContra: true,
        parentCode: null,
        debitTotal: 2_000_000,
        creditTotal: 0,
      },
    ];
    const bs = buildBalanceSheet(balances, "2026-06-30");

    /* Equity items breakdown:
     *   3101 Modal: amount = 12M (positive, normal)
     *   3201 Prive: amount = 2M (positive stored, isContra=true)
     */
    const modal = bs.equity.find((e) => e.code === "3101");
    const prive = bs.equity.find((e) => e.code === "3201");
    expect(modal?.amount).toBe(12_000_000);
    expect(prive?.amount).toBe(2_000_000);
    expect(prive?.isContra).toBe(true);

    /* CRITICAL: totalEquity HARUS net out contra. Modal - Prive = 10M. */
    expect(
      bs.totalEquity,
      `totalEquity HARUS subtract contra equity (Prive 2M). Pre-fix: 14M, Post-fix: 10M.`,
    ).toBe(10_000_000);

    /* Accounting equation HOLDS: Assets 10M = Liab 0 + Equity 10M */
    expect(bs.balanced).toBe(true);
    expect(bs.totalAssets).toBe(10_000_000);
    expect(bs.totalLiabilities).toBe(0);
  });
});

// ============================================================
// buildGeneralLedger
// ============================================================

describe("buildGeneralLedger", () => {
  it("computes running balance for debit-normal account", () => {
    const report = buildGeneralLedger({
      accountCode: "1101",
      accountName: "Kas",
      accountType: "asset",
      normalBalance: "debit",
      openingBalance: 1_000_000,
      entries: [
        {
          lineId: "line-JE-1",
          entryNumber: "JE-1",
          entryDate: "2026-06-01",
          entryDescription: "Sale",
          lineDescription: null,
          debit: 50_000,
          credit: 0,
          bankChecked: false,
        },
        {
          lineId: "line-JE-2",
          entryNumber: "JE-2",
          entryDate: "2026-06-02",
          entryDescription: "Setoran",
          lineDescription: null,
          debit: 0,
          credit: 200_000,
          bankChecked: false,
        },
      ],
    });
    expect(report.entries[0].balanceAfter).toBe(1_050_000);
    expect(report.entries[1].balanceAfter).toBe(850_000);
    expect(report.closingBalance).toBe(850_000);
  });

  it("running balance for credit-normal account flips sign", () => {
    const report = buildGeneralLedger({
      accountCode: "4101",
      accountName: "Revenue",
      accountType: "revenue",
      normalBalance: "credit",
      openingBalance: 0,
      entries: [
        {
          lineId: "line-JE-1",
          entryNumber: "JE-1",
          entryDate: "2026-06-01",
          entryDescription: "Sale",
          lineDescription: null,
          debit: 0,
          credit: 100_000,
          bankChecked: false,
        },
        {
          lineId: "line-JE-2",
          entryNumber: "JE-2",
          entryDate: "2026-06-02",
          entryDescription: "Refund",
          lineDescription: null,
          debit: 20_000,
          credit: 0,
          bankChecked: false,
        },
      ],
    });
    expect(report.entries[0].balanceAfter).toBe(100_000);
    expect(report.entries[1].balanceAfter).toBe(80_000);
  });
});

// ============================================================
// buildValidationReport (Sesi W field validation)
// ============================================================

describe("buildValidationReport", () => {
  const ASOF = "2026-06-15";

  const baseLedger = (over: Partial<Parameters<typeof buildValidationReport>[0]["ledger"]> = {}) => ({
    kasTunai: 1_000_000,
    persediaanKitchen: 2_000_000,
    persediaanBar: 1_500_000,
    persediaanPendukung: 500_000,
    hutangDagang: 2_000_000,
    ...over,
  });
  const baseSource = (over: Partial<Parameters<typeof buildValidationReport>[0]["source"]> = {}) => ({
    cashOnHand: 1_000_000,
    persediaanKitchen: 2_000_000,
    persediaanBar: 1_500_000,
    persediaanPendukung: 500_000,
    hutangDagangPending: 2_000_000,
    ...over,
  });

  /* Sesi AE-268 — Modal & Dividen subledger rows. */
  it("hutang kreditur/talangan drift muncul sebagai baris merah", () => {
    const r = buildValidationReport({
      asOfDate: ASOF,
      ledger: baseLedger({ hutangKreditur: 19_600_000, hutangDividen: 0, hutangInternal: 41_308_356 }),
      source: baseSource({ krediturOutstanding: 22_000_000, saldoBagiHasil: 0, internalOutstanding: 49_789_428 }),
    });
    const kreditur = r.rows.find((x) => x.accountCodes[0] === "2150");
    const internal = r.rows.find((x) => x.accountCodes[0] === "2170");
    expect(kreditur?.diff).toBe(-2_400_000);
    expect(internal?.diff).toBe(-8_481_072);
    expect(kreditur?.status).toBe("critical");
    expect(r.rows.some((x) => x.accountCodes[0] === "2160")).toBe(false); // both zero → hidden
    expect(r.allClean).toBe(false);
  });

  it("all clean: ledger matches source exactly", () => {
    const r = buildValidationReport({
      asOfDate: ASOF,
      ledger: baseLedger(),
      source: baseSource(),
    });
    expect(r.allClean).toBe(true);
    expect(r.rows.every((row) => row.status === "ok")).toBe(true);
    expect(r.rows.every((row) => row.diff === 0)).toBe(true);
  });

  /* Sesi AE-209b — baris validasi Piutang Kasbon (1155). */
  it("tanpa data kasbon: baris Piutang Kasbon tidak muncul", () => {
    const r = buildValidationReport({
      asOfDate: ASOF,
      ledger: baseLedger(),
      source: baseSource(),
    });
    expect(
      r.rows.find((row) => row.label === "Piutang Kasbon Karyawan"),
    ).toBeUndefined();
  });

  it("saldo 1155 cocok dengan sisa kasbon → ok", () => {
    const r = buildValidationReport({
      asOfDate: ASOF,
      ledger: baseLedger({ piutangKasbon: 600_000 }),
      source: baseSource({ kasbonOutstanding: 600_000 }),
    });
    const row = r.rows.find(
      (x) => x.label === "Piutang Kasbon Karyawan",
    )!;
    expect(row.status).toBe("ok");
    expect(row.accountCodes).toEqual(["1155"]);
    expect(r.allClean).toBe(true);
  });

  it("kasbon lunas tapi 1155 masih nyangkut → critical", () => {
    /* Skenario nyata kalau ada jalur pelunasan yang lupa kredit 1155. */
    const r = buildValidationReport({
      asOfDate: ASOF,
      ledger: baseLedger({ piutangKasbon: 600_000 }),
      source: baseSource({ kasbonOutstanding: 0 }),
    });
    const row = r.rows.find(
      (x) => x.label === "Piutang Kasbon Karyawan",
    )!;
    expect(row.status).toBe("critical");
    expect(row.diff).toBe(600_000);
    expect(row.note).toMatch(/kredit 1155/);
  });

  it("saldo 1155 minus (kredit tanpa debit) ketangkap sebagai drift", () => {
    const r = buildValidationReport({
      asOfDate: ASOF,
      ledger: baseLedger({ piutangKasbon: -200_000 }),
      source: baseSource({ kasbonOutstanding: 0 }),
    });
    const row = r.rows.find(
      (x) => x.label === "Piutang Kasbon Karyawan",
    )!;
    expect(row.status).toBe("critical");
    expect(row.diff).toBe(-200_000);
  });

  it("warning level (≤ 1% drift)", () => {
    const r = buildValidationReport({
      asOfDate: ASOF,
      ledger: baseLedger(),
      source: baseSource({ cashOnHand: 1_005_000 }), // 0.5% diff
    });
    expect(r.allClean).toBe(false);
    const cashRow = r.rows.find((row) => row.label === "Kas Tunai")!;
    expect(cashRow.status).toBe("warning");
    expect(cashRow.diff).toBe(-5000);
  });

  it("critical level (> 1% drift)", () => {
    const r = buildValidationReport({
      asOfDate: ASOF,
      ledger: baseLedger(),
      source: baseSource({ cashOnHand: 800_000 }), // 25% diff
    });
    const cashRow = r.rows.find((row) => row.label === "Kas Tunai")!;
    expect(cashRow.status).toBe("critical");
    expect(cashRow.note).toMatch(/Drift signifikan/);
  });

  it("zero ledger and zero source: ok", () => {
    const r = buildValidationReport({
      asOfDate: ASOF,
      ledger: {
        kasTunai: 0,
        persediaanKitchen: 0,
        persediaanBar: 0,
        persediaanPendukung: 0,
        hutangDagang: 0,
      },
      source: {
        cashOnHand: 0,
        persediaanKitchen: 0,
        persediaanBar: 0,
        persediaanPendukung: 0,
        hutangDagangPending: 0,
      },
    });
    expect(r.allClean).toBe(true);
  });

  it("zero ledger but non-zero source: critical (no rounding refuge)", () => {
    const r = buildValidationReport({
      asOfDate: ASOF,
      ledger: {
        kasTunai: 0,
        persediaanKitchen: 0,
        persediaanBar: 0,
        persediaanPendukung: 0,
        hutangDagang: 0,
      },
      source: {
        cashOnHand: 100_000,
        persediaanKitchen: 0,
        persediaanBar: 0,
        persediaanPendukung: 0,
        hutangDagangPending: 0,
      },
    });
    expect(r.allClean).toBe(false);
    const cashRow = r.rows.find((row) => row.label === "Kas Tunai")!;
    expect(cashRow.status).toBe("critical");
  });

  it("returns 5 rows: kas + 3 persediaan + hutang dagang", () => {
    const r = buildValidationReport({
      asOfDate: ASOF,
      ledger: baseLedger({
        kasTunai: 1,
        persediaanKitchen: 1,
        persediaanBar: 1,
        persediaanPendukung: 1,
        hutangDagang: 1,
      }),
      source: baseSource({
        cashOnHand: 1,
        persediaanKitchen: 1,
        persediaanBar: 1,
        persediaanPendukung: 1,
        hutangDagangPending: 1,
      }),
    });
    expect(r.rows.length).toBe(5);
    expect(r.rows.map((row) => row.label)).toEqual([
      "Kas Tunai",
      "Persediaan Kitchen",
      "Persediaan Bar",
      "Persediaan Pendukung",
      "Hutang Dagang (TOP)",
    ]);
  });

  it("isolates drift to specific persediaan section", () => {
    const r = buildValidationReport({
      asOfDate: ASOF,
      ledger: baseLedger(),
      source: baseSource({ persediaanBar: 100_000 }), // bar drift but kitchen/pendukung OK
    });
    const kitchen = r.rows.find((row) => row.label === "Persediaan Kitchen")!;
    const bar = r.rows.find((row) => row.label === "Persediaan Bar")!;
    const pendukung = r.rows.find(
      (row) => row.label === "Persediaan Pendukung",
    )!;
    expect(kitchen.status).toBe("ok");
    expect(bar.status).toBe("critical");
    expect(pendukung.status).toBe("ok");
  });
});

// ============================================================
// buildCashFlowStatement (Sesi Y polish)
// ============================================================

import {
  buildCashFlowStatement,
  classifyCashFlowSourceType,
} from "@/features/accounting/reports";

describe("classifyCashFlowSourceType", () => {
  it("operating sources route to operating", () => {
    expect(classifyCashFlowSourceType("pos_sale")).toBe("operating");
    expect(classifyCashFlowSourceType("payroll_paid")).toBe("operating");
    expect(classifyCashFlowSourceType("expense_create")).toBe("operating");
    expect(classifyCashFlowSourceType("aggregator_settlement")).toBe(
      "operating",
    );
  });

  it("intra-cash and non-cash sources are skipped", () => {
    expect(classifyCashFlowSourceType("cash_deposit_verified")).toBe("skip");
    expect(classifyCashFlowSourceType("pos_compliment")).toBe("skip");
    expect(classifyCashFlowSourceType("opname_adjustment")).toBe("skip");
    expect(classifyCashFlowSourceType("opening_balance")).toBe("skip");
    expect(classifyCashFlowSourceType("period_close")).toBe("skip");
  });

  it("manual default to operating (caller sub-classifies)", () => {
    expect(classifyCashFlowSourceType("manual")).toBe("operating");
  });
});

describe("buildCashFlowStatement", () => {
  it("computes positive operating + matches actual closing", () => {
    const r = buildCashFlowStatement({
      periodLabel: "Juni 2026",
      openingCash: 5_000_000,
      closingCashActual: 7_000_000,
      entries: [
        {
          bucket: "operating",
          label: "POS Cash Sales",
          amount: 3_000_000,
          entryCount: 50,
        },
        {
          bucket: "operating",
          label: "Operating Expenses",
          amount: -1_000_000,
          entryCount: 5,
        },
      ],
    });
    expect(r.operating.netCash).toBe(2_000_000);
    expect(r.netChangeInCash).toBe(2_000_000);
    expect(r.closingCashComputed).toBe(7_000_000);
    expect(r.matchesActualClosing).toBe(true);
  });

  it("aggregates same-label items across multiple entries", () => {
    const r = buildCashFlowStatement({
      periodLabel: "Test",
      openingCash: 0,
      closingCashActual: 100_000,
      entries: [
        { bucket: "operating", label: "POS Cash Sales", amount: 60_000, entryCount: 1 },
        { bucket: "operating", label: "POS Cash Sales", amount: 40_000, entryCount: 2 },
      ],
    });
    expect(r.operating.items.length).toBe(1);
    expect(r.operating.items[0].amount).toBe(100_000);
    expect(r.operating.items[0].entryCount).toBe(3);
  });

  it("3-section breakdown", () => {
    const r = buildCashFlowStatement({
      periodLabel: "Test",
      openingCash: 10_000_000,
      closingCashActual: 12_000_000,
      entries: [
        { bucket: "operating", label: "POS", amount: 5_000_000, entryCount: 100 },
        {
          bucket: "investing",
          label: "Fixed Asset",
          amount: -10_000_000,
          entryCount: 1,
        },
        {
          bucket: "financing",
          label: "Modal",
          amount: 7_000_000,
          entryCount: 1,
        },
      ],
    });
    expect(r.operating.netCash).toBe(5_000_000);
    expect(r.investing.netCash).toBe(-10_000_000);
    expect(r.financing.netCash).toBe(7_000_000);
    expect(r.netChangeInCash).toBe(2_000_000);
    expect(r.matchesActualClosing).toBe(true);
  });

  it("flags drift kalau computed != actual", () => {
    const r = buildCashFlowStatement({
      periodLabel: "Test",
      openingCash: 1_000_000,
      closingCashActual: 5_000_000,
      entries: [
        { bucket: "operating", label: "POS", amount: 500_000, entryCount: 1 },
      ],
    });
    // Computed 1.5M vs actual 5M → drift 3.5M
    expect(r.closingCashComputed).toBe(1_500_000);
    expect(r.matchesActualClosing).toBe(false);
  });

  it("zero-amount items skipped", () => {
    const r = buildCashFlowStatement({
      periodLabel: "Test",
      openingCash: 0,
      closingCashActual: 0,
      entries: [
        { bucket: "operating", label: "Empty", amount: 0, entryCount: 5 },
      ],
    });
    expect(r.operating.items.length).toBe(0);
    expect(r.netChangeInCash).toBe(0);
  });

  it("items sorted by absolute amount descending", () => {
    const r = buildCashFlowStatement({
      periodLabel: "Test",
      openingCash: 0,
      closingCashActual: 4_000,
      entries: [
        { bucket: "operating", label: "Small", amount: 1_000, entryCount: 1 },
        { bucket: "operating", label: "Big", amount: 5_000, entryCount: 1 },
        { bucket: "operating", label: "Medium", amount: -2_000, entryCount: 1 },
      ],
    });
    expect(r.operating.items[0].label).toBe("Big");
    expect(r.operating.items[1].label).toBe("Medium");
    expect(r.operating.items[2].label).toBe("Small");
  });
});
