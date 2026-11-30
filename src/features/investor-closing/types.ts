import type { ClosingDecision } from "./closing-pure";

export type { ClosingDecision } from "./closing-pure";

export interface InvestorClosingRow {
  investorId: string;
  fullName: string;
  investorStatus: "active" | "inactive" | "exited";
  /** Modal sekarang, atau modal saat diproses kalau sudah ditutup. */
  modal: number;
  sharePct: number;
  bagiHasil: number;
  decision: ClosingDecision;
  debtOverride: number | null;
  notes: string | null;
  saldoAkhir: number;
  /** Nominal hutang yang akan / sudah dicatat (kalau decision = hutang). */
  debt: number;
  processedAt: string | null;
  creditorId: string | null;
}

export interface SaveInvestorClosingInput {
  investorId: string;
  bagiHasil: number;
  decision: ClosingDecision;
  debtOverride?: number | null;
  notes?: string | null;
}
