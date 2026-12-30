"use client";

import { useSyncExternalStore } from "react";
import Dexie, { liveQuery, type Table } from "dexie";
import type { PosOp } from "@/features/pos/offline/ops";
import type { Shift } from "@/features/shifts/types";
import type {
  CreateTransactionInput,
  TransactionWithItems,
} from "@/features/transactions/types";

/**
 * queued    — waiting for internet, sent automatically.
 * attention — the server refused it; a person has to look. Never deleted by
 *             the app: money may already have changed hands.
 * sent      — recorded; kept two days so the OFF- number on a printed receipt
 *             can be traced back to its TRX number.
 */
export type OpState = "queued" | "attention" | "sent";

export interface QueuedOp {
  /** Auto-increment: the order things happened on this tablet. */
  seq?: number;
  opId: string;
  op: PosOp;
  /** The bill as it looks after this op (receipt, Bill Aktif, Pesanan). */
  trx: TransactionWithItems | null;
  /** Set for open_shift. */
  shift: Shift | null;
  occurredAt: number;
  state: OpState;
  attempts: number;
  lastError: string | null;
  sentAt: number | null;
  /** TRX number handed out by the server. */
  serverNumber: string | null;
}

interface Snapshot {
  key: string;
  value: unknown;
  savedAt: number;
}

const SENT_KEEP_MS = 2 * 24 * 60 * 60 * 1000;

class OfflineDb extends Dexie {
  ops!: Table<QueuedOp, number>;
  snapshots!: Table<Snapshot, string>;

  constructor() {
    super("mahakan-pos-offline");
    this.version(1).stores({
      pendingTransactions:
        "++id, &clientRefId, state, createdAt, [state+createdAt]",
    });
    // v2: carry over sales still waiting in the old queue.
    this.version(2)
      .stores({ ops: "++seq, &opId, state", snapshots: "&key" })
      .upgrade(async (tx) => {
        const old = (await tx.table("pendingTransactions").toArray()) as Array<{
          clientRefId: string;
          payload: CreateTransactionInput;
          createdAt: number;
        }>;
        old.sort((a, b) => a.createdAt - b.createdAt);
        for (const r of old) {
          await tx.table("ops").add({
            ...newRow({ type: "sale", id: r.clientRefId, payload: r.payload }),
            occurredAt: r.createdAt,
          });
        }
        await tx.table("pendingTransactions").clear();
      });
  }
}

function newRow(op: PosOp): QueuedOp {
  return {
    opId: op.id,
    op,
    trx: null,
    shift: null,
    occurredAt: Date.now(),
    state: "queued",
    attempts: 0,
    lastError: null,
    sentAt: null,
    serverNumber: null,
  };
}

let _db: OfflineDb | null = null;
export const offlineDb = () => (_db ??= new OfflineDb());

export async function enqueueOp(
  op: PosOp,
  local: { trx?: TransactionWithItems; shift?: Shift },
): Promise<void> {
  // Ask the browser not to evict this data when storage runs low.
  void navigator.storage?.persist?.().catch(() => false);
  await offlineDb().ops.add({
    ...newRow(op),
    trx: local.trx ?? null,
    shift: local.shift ?? null,
  });
}

/** Everything not recorded by the server yet, oldest first. */
export async function unsentOps(): Promise<QueuedOp[]> {
  return offlineDb().ops.where("state").anyOf("queued", "attention").sortBy("seq");
}

/** Owner/manager only, after recording it another way (see OfflineList). */
export async function removeOp(seq: number): Promise<void> {
  await offlineDb().ops.delete(seq);
}

export async function pruneSent(): Promise<void> {
  const old = Date.now() - SENT_KEEP_MS;
  await offlineDb()
    .ops.where("state")
    .equals("sent")
    .and((r) => (r.sentAt ?? 0) < old)
    .delete();
}

// ---------- live view for React ----------

const EMPTY: QueuedOp[] = [];
let rows: QueuedOp[] = EMPTY;
let watching = false;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!watching) {
    watching = true;
    liveQuery(() => offlineDb().ops.orderBy("seq").toArray()).subscribe({
      next: (r) => {
        rows = r;
        for (const l of listeners) l();
      },
      error: (e) => {
        watching = false;
        console.error("[offline-queue]", e);
      },
    });
  }
  return () => {
    listeners.delete(listener);
  };
}

export function useQueuedOps(): QueuedOp[] {
  return useSyncExternalStore(subscribe, () => rows, () => EMPTY);
}

/** Kitchen status taps travel through the same queue but are not money. */
export const isMoneyOp = (r: QueuedOp) => r.op.type !== "prep";
