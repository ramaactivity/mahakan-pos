"use client";

import { useMemo } from "react";
import { create } from "zustand";
import {
  getTransactionsByIds,
  isOk,
  listTransactionSummaries,
  type TransactionWithItems,
} from "@/features/transactions";
import { todayWibRangeUtc } from "@/lib/date";
import { useQueuedOps } from "@/lib/offline/queue";
import { loadOrSnapshot, readSnapshot } from "@/lib/offline/snapshots";
import { overlayTransactions } from "./local";

/** open = tab Bill Aktif, orders = tab Pesanan (paid today). */
export type BillList = "open" | "orders";

interface Loaded {
  bills: TransactionWithItems[];
  /** When the server was asked; the tablet's own newer work goes on top. */
  at: number;
}

const useStore = create<Record<BillList, Loaded | null>>(() => ({ open: null, orders: null }));

/** Full bills by id, so a poll only downloads the ones that changed. */
const known = new Map<string, TransactionWithItems>();
const askedNo: Record<BillList, number> = { open: 0, orders: 0 };

async function fetchBills(list: BillList) {
  const at = Date.now();
  const res = await listTransactionSummaries(
    list === "open"
      ? { status: "open", limit: 100 }
      : { ...todayWibRangeUtc(), status: ["paid", "partially_refunded"], limit: 100 },
  );
  if (!isOk(res)) return res;
  const changed = res.data.items
    .filter((s) => known.get(s.id)?.updatedAt.getTime() !== s.updatedAt.getTime())
    .map((s) => s.id);
  if (changed.length > 0) {
    const full = await getTransactionsByIds(changed);
    if (!isOk(full)) return full;
    for (const t of full.data) known.set(t.id, t);
  }
  const bills = res.data.items.flatMap((s) => known.get(s.id) ?? []);
  return { success: true as const, data: { bills, at } };
}

/** Refresh from the server, or from the tablet's copy when it is unreachable. */
export async function refreshBills(list: BillList): Promise<void> {
  const no = ++askedNo[list];
  const key = `bills:${list}`;
  if (!useStore.getState()[list]) {
    // Show the last known list at once; the fresh one replaces it below.
    const last = await readSnapshot<Loaded>(key);
    if (last && !useStore.getState()[list]) useStore.setState({ [list]: last });
  }
  const loaded = await loadOrSnapshot<Loaded>(key, () => fetchBills(list));
  if (no !== askedNo[list]) return; // a newer refresh is on its way
  useStore.setState({ [list]: loaded?.data ?? useStore.getState()[list] ?? { bills: [], at: 0 } });
}

/** Put a changed bill on screen without waiting for the next refresh. */
export function patchBill(trx: TransactionWithItems): void {
  known.set(trx.id, trx);
  const swap = (l: Loaded | null) =>
    l && { ...l, bills: l.bills.map((b) => (b.id === trx.id ? trx : b)) };
  useStore.setState((s) => ({ open: swap(s.open), orders: swap(s.orders) }));
}

/** Oldest first, including what this tablet did while offline. */
export function useBills(list: BillList): { bills: TransactionWithItems[]; loading: boolean } {
  const loaded = useStore((s) => s[list]);
  const rows = useQueuedOps();
  const bills = useMemo(() => {
    const all = overlayTransactions(loaded?.bills ?? [], loaded?.at ?? 0, rows);
    if (list === "open") return all.filter((t) => t.status === "open");
    const { from, to } = todayWibRangeUtc();
    return all.filter((t) => {
      const at = new Date(t.createdAt).toISOString();
      return (t.status === "paid" || t.status === "partially_refunded") && at >= from && at <= to;
    });
  }, [loaded, rows, list]);
  return { bills, loading: loaded === null };
}
