/**
 * POST /api/v1/pos/ops — one door for every money action on the till.
 *
 * A REST route instead of server actions because the POS must be able to give
 * up on a dead connection (server actions queue behind each other and cannot
 * be aborted) and because queued ops outlive deploys (server action ids do
 * not). All business rules stay in the actions this route calls.
 *
 * Body: { op: PosOp, occurredAt: ISO string | null, retry?: boolean }
 *   occurredAt is set only when the op comes from the device's offline queue.
 * 200 → ApiResult (also for business refusals), 401 → log in again,
 * 5xx → not processed, send again later.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import type { PosOp } from "@/features/pos/offline/ops";
import { openShift } from "@/features/shifts/actions";
import {
  addSplitPayment,
  closeOpenBill,
  createTransaction,
  editOpenBill,
  markAllItemsDone,
  markServed,
  saveAsOpenBill,
  updateItemPrepStatus,
} from "@/features/transactions/actions";
import { closeOpenBillSchema } from "@/features/transactions/schemas";

/* Each action validates its own payload; this only pins down the envelope. */
const bodySchema = z.object({
  op: z.object({
    type: z.enum([
      "open_shift",
      "sale",
      "open_bill",
      "edit_bill",
      "close_bill",
      "split_bill",
      "prep",
    ]),
    id: z.uuid(),
    payload: z.record(z.string(), z.unknown()),
  }),
  occurredAt: z.iso.datetime().nullable(),
  retry: z.boolean().optional(),
});

const prepSchema = z.object({
  transactionId: z.uuid(),
  itemId: z.uuid().optional(),
  status: z.enum(["pending", "in_progress", "done", "served"]),
});

const invalid = (message: string) => ({
  success: false as const,
  error: { code: "VALIDATION_ERROR", message },
});

const refuse = (code: string, message: string, status = 200) =>
  NextResponse.json({ success: false, error: { code, message } }, { status });

export async function POST(request: Request) {
  const session = await auth();
  if (!session) return refuse("UNAUTHORIZED", "Sesi berakhir. Masuk lagi.", 401);

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return refuse("VALIDATION_ERROR", "Data transaksi tidak lengkap");

  const op = parsed.data.op as unknown as PosOp;
  const occurredAt = parsed.data.occurredAt ? new Date(parsed.data.occurredAt) : null;

  try {
    return NextResponse.json(await run(op, occurredAt, parsed.data.retry === true));
  } catch (e) {
    console.error("[pos-ops]", op.type, op.id, e);
    return refuse("SERVER_ERROR", "Server sedang bermasalah", 503);
  }
}

function run(op: PosOp, occurredAt: Date | null, retry: boolean) {
  const ctx = { op: { occurredAt, retry } };
  switch (op.type) {
    case "open_shift":
      return openShift(op.payload, { op: { id: op.id, occurredAt } });
    case "sale":
      return createTransaction(
        { ...op.payload, clientRefId: op.id, fromOfflineQueue: occurredAt !== null },
        ctx,
      );
    case "open_bill":
      return saveAsOpenBill({ ...op.payload, clientRefId: op.id }, ctx);
    case "edit_bill":
      return editOpenBill(op.payload, ctx);
    case "close_bill": {
      const v = closeOpenBillSchema.safeParse(op.payload);
      if (!v.success) return invalid("Data pembayaran tidak lengkap");
      return closeOpenBill(v.data, ctx);
    }
    case "split_bill":
      return addSplitPayment(op.payload, { op: { occurredAt, splitId: op.id } });
    case "prep": {
      const v = prepSchema.safeParse(op.payload);
      if (!v.success) return invalid("Data pesanan tidak lengkap");
      const { transactionId, itemId, status } = v.data;
      if (status === "served") return markServed(transactionId);
      if (itemId) return updateItemPrepStatus({ itemId, status });
      return markAllItemsDone(transactionId);
    }
  }
}
