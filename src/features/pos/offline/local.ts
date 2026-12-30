import type { Shift } from "@/features/shifts/types";
import { getSplitBreakdown } from "@/features/transactions/actions";
import { offlineNumber } from "@/features/transactions/helpers";
import { isOnline } from "@/lib/offline/connection";
import type {
  AddSplitPaymentInput,
  CreateTransactionInput,
  SaveOpenBillInput,
  SplitPaymentBreakdown,
  SplitPaymentWithItems,
  TransactionWithItems,
} from "@/features/transactions/types";
import type { CartLineItem } from "@/features/pos/types";
import type { QueuedOp } from "@/lib/offline/queue";
import type { PrepInput } from "./ops";

/**
 * What the tablet shows while the server has not answered yet. These mirror
 * the server's result for the same op; nothing here is ever sent.
 */

type Line = CartLineItem & { id: string };

/** Give every cart line the id it will have in transaction_items. */
export const withLineIds = (items: CartLineItem[]): Line[] =>
  items.map((i) => ({ ...i, id: crypto.randomUUID() }));

export const toItemInputs = (lines: Line[]) =>
  lines.map((i) => ({
    id: i.id,
    menuItemId: i.menuItemId,
    variant: i.variant,
    quantity: i.quantity,
    unitPrice: i.unitPrice,
    modifiersPriceDelta: i.modifiersPriceDelta,
    subtotal: i.subtotal,
    note: i.note,
    openPriceNote: i.openPriceNote,
    modifiers: i.modifiers.map((m) => ({
      modifierSlug: m.modifierSlug,
      selectedValue: m.selectedValue,
      priceDelta: m.priceDelta,
    })),
  }));

export function localItems(
  transactionId: string,
  lines: Line[],
  now: Date,
): TransactionWithItems["items"] {
  return lines.map((l) => ({
    id: l.id,
    transactionId,
    menuItemId: l.menuItemId,
    itemName: l.name,
    itemCategoryName: l.categoryName,
    variant: l.variant,
    unitPrice: l.unitPrice,
    quantity: l.quantity,
    modifiersPriceDelta: l.modifiersPriceDelta,
    subtotal: l.subtotal,
    cogs: null,
    note: l.note,
    openPriceNote: l.openPriceNote,
    prepStatus: "pending",
    prepStartedAt: null,
    prepDoneAt: null,
    refundedQuantity: 0,
    refundedAmount: 0,
    createdAt: now,
    modifiers: l.modifiers.map((m, i) => ({
      id: `${l.id}-${i}`,
      transactionItemId: l.id,
      modifierSlug: m.modifierSlug,
      selectedValue: m.selectedValue,
      priceDelta: m.priceDelta,
      createdAt: now,
    })),
  }));
}

export function localSplit(
  id: string,
  bill: { id: string; outletId: string; shiftId: string; cashierId: string },
  s: Pick<
    AddSplitPaymentInput,
    "amount" | "paymentMethod" | "cashReceived" | "cashChange" | "splitKind" | "items" | "crewId"
  >,
  now: Date,
): SplitPaymentWithItems {
  return {
    id,
    transactionId: bill.id,
    outletId: bill.outletId,
    shiftId: bill.shiftId,
    cashierId: bill.cashierId,
    amount: s.amount,
    paymentMethod: s.paymentMethod,
    cashReceived: s.cashReceived,
    cashChange: s.cashChange,
    splitKind: s.splitKind,
    crewId: s.crewId ?? null,
    createdAt: now,
    items: (s.items ?? []).map((i, n) => ({
      id: `${id}-${n}`,
      splitPaymentId: id,
      transactionItemId: i.transactionItemId,
      quantity: i.quantity,
      createdAt: now,
    })),
  };
}

export function localTransaction(args: {
  id: string;
  outletId: string;
  lines: Line[];
  payload: CreateTransactionInput | (SaveOpenBillInput & { paymentMethod?: undefined });
  now?: Date;
}): TransactionWithItems {
  const { id, outletId, lines, payload: p } = args;
  const now = args.now ?? new Date();
  const paid = p.paymentMethod !== undefined;
  const trx: TransactionWithItems = {
    id,
    outletId,
    shiftId: p.shiftId,
    cashierId: p.cashierId,
    clientRefId: id,
    transactionNumber: offlineNumber(id),
    pagerNumber: p.pagerNumber,
    orderType: p.orderType,
    subtotal: p.subtotal,
    discountType: p.discountType,
    discountValue: p.discountValue,
    discountAmount: p.discountAmount,
    discountReason: p.discountReason,
    total: p.total,
    paymentMethod: paid ? p.paymentMethod : "cash",
    cashReceived: paid ? p.cashReceived : 0,
    cashChange: paid ? p.cashChange : 0,
    cogs: null,
    status: paid ? "paid" : "open",
    refundedAmount: 0,
    voidedAt: null,
    voidedBy: null,
    voidedApprover: null,
    voidReason: null,
    refundedAt: null,
    refundedBy: null,
    refundedApprover: null,
    refundReason: null,
    discountApprover: null,
    servedAt: null,
    customerName: p.customerName ?? null,
    note: p.note ?? null,
    customerId: null,
    loyaltyPointsEarned: null,
    loyaltyPointsRedeemed: null,
    promoId: p.promoId ?? null,
    stockDeductedAt: null,
    openedCrewId: p.crewId ?? null,
    paidCrewId: paid ? (p.crewId ?? null) : null,
    deferredAt: null,
    deferredBy: null,
    deferredCrewId: null,
    deferredGuarantor: null,
    deferredContact: null,
    deferredDueDate: null,
    deferredNote: null,
    createdAt: now,
    updatedAt: now,
    items: localItems(id, lines, now),
    member: null,
  };
  if (paid && p.splits?.length) {
    trx.splits = p.splits.map((s, i) =>
      localSplit(`${id}-${i}`, trx, { ...s, splitKind: "nominal", crewId: p.crewId }, now),
    );
  }
  return trx;
}

export function localShift(args: {
  id: string;
  outletId: string;
  userId: string;
  openingCash: number;
}): Shift {
  const now = new Date();
  return {
    ...args,
    status: "open",
    actualCash: null,
    variance: null,
    notes: null,
    handoverMessage: null,
    edcSettlement: null,
    gofoodSettlement: null,
    grabfoodSettlement: null,
    shopeefoodSettlement: null,
    qrisSettlement: null,
    cashSalesReported: null,
    openedAt: now,
    closedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

/** How much of a bill is already paid by earlier splits. */
export function splitBreakdownOf(bill: TransactionWithItems): SplitPaymentBreakdown {
  const splits = bill.splits ?? [];
  const totalPaid = splits.reduce((s, x) => s + x.amount, 0);
  const paidQuantityByTrxItemId: Record<string, number> = {};
  for (const s of splits) {
    for (const i of s.items) {
      paidQuantityByTrxItemId[i.transactionItemId] =
        (paidQuantityByTrxItemId[i.transactionItemId] ?? 0) + i.quantity;
    }
  }
  return {
    splits,
    totalPaid,
    remainingAmount: Math.max(0, bill.total - totalPaid),
    paidQuantityByTrxItemId,
  };
}

/** Ask the server; the bill itself carries the answer when it is unreachable. */
export async function loadBreakdown(bill: TransactionWithItems): Promise<SplitPaymentBreakdown> {
  const own = splitBreakdownOf(bill);
  if (!isOnline()) return own;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const res = await Promise.race([
      getSplitBreakdown(bill.id),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 5_000);
      }),
    ]);
    return res?.success ? res.data : own;
  } catch {
    return own;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Server list + what this tablet did since. A row counts while it is unsent,
 * and also when it was sent after the list was fetched (the list is older).
 */
export function overlayTransactions(
  server: TransactionWithItems[],
  fetchedAt: number,
  rows: QueuedOp[],
): TransactionWithItems[] {
  const byId = new Map(server.map((t) => [t.id, t]));
  for (const r of rows) {
    if (r.trx && (r.state !== "sent" || (r.sentAt ?? 0) > fetchedAt)) {
      byId.set(r.trx.id, r.trx);
    }
  }
  return [...byId.values()].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
}

/** Kitchen progress, worked out the way the server does it. */
export function applyPrep(trx: TransactionWithItems, p: PrepInput): TransactionWithItems {
  const now = new Date();
  if (p.status === "served") return { ...trx, servedAt: now };
  const status = p.status;
  return {
    ...trx,
    items: trx.items.map((i) =>
      p.itemId && i.id !== p.itemId
        ? i
        : {
            ...i,
            prepStatus: status,
            prepStartedAt: status === "in_progress" ? now : i.prepStartedAt,
            prepDoneAt: status === "done" ? now : null,
          },
    ),
  };
}

/** Shift opened on this tablet that the server's answer does not know yet. */
export function pendingLocalShift(rows: QueuedOp[], fetchedAt: number): Shift | null {
  const row = rows.findLast(
    (r) => r.shift && (r.state !== "sent" || (r.sentAt ?? 0) > fetchedAt),
  );
  return row?.shift ?? null;
}
