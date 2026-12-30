import type {
  AddSplitPaymentInput,
  CloseOpenBillInput,
  CreateTransactionInput,
  EditOpenBillInput,
  SaveOpenBillInput,
} from "@/features/transactions/types";
import type { OpenShiftInput } from "@/features/shifts/types";

/**
 * One money action on the till. Online and offline take the same road: the
 * tablet picks the ids, sends the op to /api/v1/pos/ops, and keeps it in the
 * device queue when no answer comes back. Because the ids are fixed up front,
 * sending the same op twice can never record it twice.
 *
 * `id` = shift id / transaction id / split row id for the create ops, a random
 * id for edit_bill, close_bill and prep (the bill id sits in their payload).
 */
export type PosOp =
  | { type: "open_shift"; id: string; payload: OpenShiftInput }
  | { type: "sale"; id: string; payload: CreateTransactionInput }
  | { type: "open_bill"; id: string; payload: SaveOpenBillInput }
  | { type: "edit_bill"; id: string; payload: EditOpenBillInput }
  | { type: "close_bill"; id: string; payload: CloseOpenBillInput }
  | { type: "split_bill"; id: string; payload: AddSplitPaymentInput }
  | { type: "prep"; id: string; payload: PrepInput };

/** Kitchen progress (tab Pesanan). Without itemId it covers the whole order. */
export interface PrepInput {
  transactionId: string;
  itemId?: string;
  status: "pending" | "in_progress" | "done" | "served";
}

/** The bill or shift an op changes. Ops on the same entity must keep order. */
export function opEntityId(op: PosOp): string {
  switch (op.type) {
    case "open_shift":
    case "sale":
    case "open_bill":
      return op.id;
    default:
      return op.payload.transactionId;
  }
}

/** Everything that has to reach the server before this op can. */
export function opDependsOn(op: PosOp): string[] {
  const own = [opEntityId(op)];
  if (op.type === "sale" || op.type === "open_bill") own.push(op.payload.shiftId);
  return own;
}

/**
 * Ops that lean on something only the server can check right now. They are
 * refused offline instead of being queued and bounced hours later, when the
 * guest is long gone.
 */
export function onlineOnlyReason(op: PosOp): string | null {
  if (op.type !== "sale" && op.type !== "open_bill" && op.type !== "edit_bill") {
    return null;
  }
  if ("loyaltyPointsRedeemed" in op.payload && op.payload.loyaltyPointsRedeemed) {
    return "Tukar poin butuh internet. Hapus tukar poinnya untuk lanjut sekarang, atau tunggu internet kembali.";
  }
  if (op.payload.complimentPin) {
    return "Compliment butuh internet untuk memeriksa PIN. Hapus compliment untuk lanjut sekarang, atau tunggu internet kembali.";
  }
  if (op.payload.discountApproverToken) {
    return "Diskon dengan persetujuan butuh internet. Hapus diskonnya untuk lanjut sekarang, atau tunggu internet kembali.";
  }
  return null;
}
