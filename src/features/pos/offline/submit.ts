"use client";

import type { Shift } from "@/features/shifts/types";
import type { TransactionWithItems } from "@/features/transactions/types";
import { isOnline } from "@/lib/offline/connection";
import { enqueueOp, unsentOps } from "@/lib/offline/queue";
import { sendOp } from "@/lib/offline/sync";
import { onlineOnlyReason, opDependsOn, opEntityId, type PosOp } from "./ops";

export type SubmitResult<T> =
  | { status: "sent"; data: T }
  /** Safe on the tablet; `data` is what the tablet itself worked out. */
  | { status: "queued"; data: T }
  | { status: "refused"; message: string };

/**
 * Record a money action. Never leaves the cashier waiting on a dead line:
 * no answer within a few seconds → kept on the tablet and sent later.
 */
export async function submitOp<T extends TransactionWithItems | Shift | null>(
  op: PosOp,
  local: T,
  /** Why this one cannot be kept for later, when only the caller can tell. */
  onlineOnly: string | null = null,
): Promise<SubmitResult<T>> {
  let behind = false;
  try {
    // An earlier step for the same bill/shift is still waiting: keep the order.
    const deps = opDependsOn(op);
    behind = (await unsentOps()).some((r) => deps.includes(opEntityId(r.op)));
  } catch {
    // Device storage unavailable: online still works, the enqueue below reports it.
  }

  if (isOnline() && !behind) {
    const res = await sendOp(op, null);
    if (res.kind === "ok") return { status: "sent", data: res.data as T };
    if (res.kind === "refused") return { status: "refused", message: res.message };
  }

  const blocked = onlineOnly ?? onlineOnlyReason(op);
  if (blocked) return { status: "refused", message: blocked };

  try {
    await enqueueOp(
      op,
      op.type === "open_shift" ? { shift: local as Shift } : { trx: local as TransactionWithItems },
    );
  } catch (e) {
    console.error("[pos-ops] enqueue", e);
    return {
      status: "refused",
      message: "Internet putus dan tablet gagal menyimpan transaksi ini. Pesanan masih di keranjang, coba lagi.",
    };
  }
  return { status: "queued", data: local };
}
