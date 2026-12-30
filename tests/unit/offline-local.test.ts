import { describe, expect, it, vi } from "vitest";
import type { CartLineItem, Draft } from "@/features/pos/types";
import type { TransactionWithItems } from "@/features/transactions/types";
import type { QueuedOp } from "@/lib/offline/queue";

vi.mock("@/features/transactions/actions", () => ({ getSplitBreakdown: vi.fn() }));

const {
  applyPrep,
  localSplit,
  localTransaction,
  overlayTransactions,
  pendingLocalShift,
  splitBreakdownOf,
  toItemInputs,
  withLineIds,
} = await import("@/features/pos/offline/local");
const { onlineOnlyReason, opDependsOn } = await import("@/features/pos/offline/ops");
const { resolveOccurredAt, isOfflineNumber } = await import("@/features/transactions/helpers");
const { draftsToKeep } = await import("@/features/pos/cartStore");

const line: CartLineItem = {
  cartItemId: "c1",
  menuItemId: "m1",
  name: "Es Kopi",
  categoryId: "k",
  categoryName: "Coffee",
  variant: "iced",
  quantity: 2,
  unitPrice: 20_000,
  modifiersPriceDelta: 5_000,
  subtotal: 50_000,
  note: null,
  openPriceNote: null,
  modifiers: [{ modifierSlug: "extra-shot", selectedValue: "yes", priceDelta: 5_000 }],
} as CartLineItem;

const sale = (over: object = {}) => {
  const lines = withLineIds([line]);
  return localTransaction({
    id: "0191aaaa-bbbb-4ccc-8ddd-eeeeffff0001",
    outletId: "o",
    lines,
    payload: {
      shiftId: "s",
      cashierId: "u",
      pagerNumber: 4,
      orderType: "dine_in",
      customerName: "Ayu",
      items: toItemInputs(lines),
      subtotal: 50_000,
      discountType: null,
      discountValue: null,
      discountAmount: 0,
      discountReason: null,
      total: 50_000,
      paymentMethod: "cash",
      cashReceived: 100_000,
      cashChange: 50_000,
      ...over,
    } as never,
  });
};

describe("bills made on the tablet", () => {
  it("shows a paid sale with an OFF number and line ids the server will reuse", () => {
    const t = sale();
    expect(t.status).toBe("paid");
    expect(isOfflineNumber(t.transactionNumber)).toBe(true);
    expect(t.items[0]).toMatchObject({ quantity: 2, subtotal: 50_000, prepStatus: "pending" });
    expect(t.items[0]!.modifiers).toHaveLength(1);
  });

  it("knows what is left after partial payments", () => {
    const t = { ...sale({ paymentMethod: undefined }) };
    expect(t.status).toBe("open");
    const s = localSplit(
      "x",
      t,
      {
        amount: 25_000,
        paymentMethod: "qris",
        cashReceived: null,
        cashChange: null,
        splitKind: "per_menu",
        items: [{ transactionItemId: t.items[0]!.id, quantity: 1 }],
      },
      new Date(),
    );
    expect(splitBreakdownOf({ ...t, splits: [s] })).toMatchObject({
      totalPaid: 25_000,
      remainingAmount: 25_000,
      paidQuantityByTrxItemId: { [t.items[0]!.id]: 1 },
    });
  });

  it("ticks one line or the whole order", () => {
    const t = sale();
    expect(
      applyPrep(t, { transactionId: t.id, itemId: "other", status: "done" }).items[0]!.prepStatus,
    ).toBe("pending");
    expect(applyPrep(t, { transactionId: t.id, status: "done" }).items[0]!.prepStatus).toBe("done");
    expect(applyPrep(t, { transactionId: t.id, status: "served" }).servedAt).toBeInstanceOf(Date);
  });
});

const row = (trx: TransactionWithItems, over: Partial<QueuedOp>) =>
  ({ trx, shift: null, state: "queued", sentAt: null, ...over }) as QueuedOp;

describe("server list plus the tablet's own work", () => {
  it("prefers the tablet while unsent and until the list is newer than the send", () => {
    const server = { ...sale(), status: "open" as const };
    const paid = { ...server, status: "paid" as const };
    const status = (rows: QueuedOp[], at = 1_000) =>
      overlayTransactions([server], at, rows).map((t) => t.status);
    expect(status([])).toEqual(["open"]);
    expect(status([row(paid, {})])).toEqual(["paid"]);
    expect(status([row(paid, { state: "sent", sentAt: 2_000 })])).toEqual(["paid"]);
    expect(status([row(paid, { state: "sent", sentAt: 500 })])).toEqual(["open"]);
  });

  it("uses a shift opened offline until the server knows it", () => {
    const shift = { id: "s1" } as QueuedOp["shift"];
    const r = (over: Partial<QueuedOp>) => ({ ...row(null as never, over), shift }) as QueuedOp;
    expect(pendingLocalShift([r({})], 0)?.id).toBe("s1");
    expect(pendingLocalShift([r({ state: "sent", sentAt: 5 })], 10)).toBeNull();
  });
});

describe("rules that hold offline", () => {
  it("refuses only what needs a live check", () => {
    const op = (payload: object) => ({ type: "sale", id: "a", payload }) as never;
    expect(onlineOnlyReason(op({}))).toBeNull();
    expect(onlineOnlyReason(op({ complimentPin: "1234" }))).toMatch(/internet/);
    expect(onlineOnlyReason(op({ loyaltyPointsRedeemed: 10 }))).toMatch(/internet/);
    expect(onlineOnlyReason(op({ discountApproverToken: "t" }))).toMatch(/internet/);
  });

  it("ties a sale to its shift", () => {
    expect(opDependsOn({ type: "sale", id: "a", payload: { shiftId: "s" } } as never)).toEqual([
      "a",
      "s",
    ]);
  });

  it("never trusts a tablet clock outside the shift", () => {
    const open = new Date("2026-12-30T07:00:00Z");
    const now = new Date("2026-12-30T12:00:00Z");
    const at = (iso: string) => resolveOccurredAt(new Date(iso), open, now).toISOString();
    expect(at("2026-12-30T09:00:00Z")).toBe("2026-12-30T09:00:00.000Z");
    expect(at("2020-01-01T00:00:00Z")).toBe(open.toISOString());
    expect(at("2030-01-01T00:00:00Z")).toBe(now.toISOString());
  });
});

describe("carts kept over a reload", () => {
  const draft = (over: Partial<Draft>) =>
    ({
      id: "d",
      items: [line],
      createdAt: new Date().toISOString(),
      discount: { type: "fixed", value: 50_000 },
      discountReason: "x",
      discountApproverId: null,
      discountApproverToken: null,
      complimentPin: null,
      promoId: null,
      ...over,
    }) as Draft;

  it("drops PINs with their discount, empty carts and yesterday's carts", () => {
    const kept = draftsToKeep({
      plain: draft({}),
      pin: draft({ complimentPin: "9999" }),
      empty: draft({ items: [] }),
      old: draft({ createdAt: new Date(Date.now() - 25 * 3_600_000).toISOString() }),
    });
    expect(Object.keys(kept)).toEqual(["plain", "pin"]);
    expect(kept.plain!.discount).not.toBeNull();
    expect(kept.pin).toMatchObject({ discount: null, complimentPin: null });
  });
});
