"use client";

import { opDependsOn, opEntityId, type PosOp } from "@/features/pos/offline/ops";
import { reportUnreachable } from "./connection";
import { offlineDb, pruneSent, unsentOps } from "./queue";

const SEND_TIMEOUT_MS = 10_000;
const REPLAY_TIMEOUT_MS = 25_000;
/** Server errors in a row before a person is asked to look. */
const MAX_SERVER_ERRORS = 5;

export type SendResult =
  | { kind: "ok"; data: unknown }
  | { kind: "refused"; code: string; message: string }
  | { kind: "unreachable" }
  | { kind: "server_error" }
  | { kind: "unauthorized" };

/** ISO strings from JSON back to the Date objects server actions return. */
const revive = (key: string, value: unknown) =>
  key.endsWith("At") && typeof value === "string" ? new Date(value) : value;

/** `occurredAt` only for ops that waited in the queue. */
export async function sendOp(
  op: PosOp,
  occurredAt: number | null,
  retry = false,
): Promise<SendResult> {
  try {
    const res = await fetch("/api/v1/pos/ops", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        op,
        occurredAt: occurredAt === null ? null : new Date(occurredAt).toISOString(),
        retry,
      }),
      signal: AbortSignal.timeout(occurredAt === null ? SEND_TIMEOUT_MS : REPLAY_TIMEOUT_MS),
    });
    if (res.status === 401) return { kind: "unauthorized" };
    if (res.status >= 500) return { kind: "server_error" };
    const body = JSON.parse(await res.text(), revive) as
      | { success: true; data: unknown }
      | { success: false; error: { code: string; message: string } };
    if (body.success) return { kind: "ok", data: body.data };
    return { kind: "refused", ...body.error };
  } catch {
    reportUnreachable();
    return { kind: "unreachable" };
  }
}

export interface SyncSummary {
  sent: number;
  refused: number;
  /** The login expired; the queue stays put until someone logs in. */
  needsLogin: boolean;
}

let inFlight: Promise<SyncSummary> | null = null;

/**
 * Send what is waiting, oldest first. One pass at a time, also across tabs.
 * `retryRefused` includes ops that need attention (the "Kirim ulang" button).
 */
export function syncQueue(opts: { retryRefused?: boolean } = {}): Promise<SyncSummary> {
  if (inFlight) return inFlight;
  const all = opts.retryRefused === true;
  const pass = async (): Promise<SyncSummary> => {
    if (!navigator.locks) return run(all);
    return navigator.locks.request(
      "mahakan-pos-sync",
      { ifAvailable: true },
      async (lock) => (lock ? run(all) : { sent: 0, refused: 0, needsLogin: false }),
    );
  };
  inFlight = pass().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function run(retryRefused: boolean): Promise<SyncSummary> {
  const { ops } = offlineDb();
  const summary: SyncSummary = { sent: 0, refused: 0, needsLogin: false };
  /* Bills/shifts with an op that did not make it. Later ops on the same bill
   * wait behind it; every other bill carries on. */
  const stuck = new Set<string>();

  for (const row of await unsentOps()) {
    const entity = opEntityId(row.op);
    if (
      (row.state === "attention" && !retryRefused) ||
      opDependsOn(row.op).some((d) => stuck.has(d))
    ) {
      stuck.add(entity);
      continue;
    }

    const res = await sendOp(row.op, row.occurredAt, row.state === "attention");
    if (res.kind === "ok") {
      const data = res.data as { transactionNumber?: string } | null;
      await ops.update(row.seq!, {
        state: "sent",
        sentAt: Date.now(),
        lastError: null,
        serverNumber: data?.transactionNumber ?? null,
      });
      if (row.op.type !== "prep") summary.sent += 1;
      continue;
    }
    // No line or no login: nothing else will get through either.
    if (res.kind === "unreachable" || res.kind === "unauthorized") {
      summary.needsLogin = res.kind === "unauthorized";
      break;
    }

    const transient = res.kind === "server_error" || res.code === "DB_ERROR";
    const attempts = row.attempts + 1;
    if (row.op.type === "prep" && !transient) {
      // A kitchen tick for an order that is gone: nothing worth keeping.
      await ops.delete(row.seq!);
      continue;
    }
    stuck.add(entity);
    const giveUp = !transient || attempts >= MAX_SERVER_ERRORS;
    await ops.update(row.seq!, {
      attempts,
      state: giveUp ? "attention" : "queued",
      lastError: res.kind === "refused" ? res.message : "Server sedang bermasalah",
    });
    if (giveUp) summary.refused += 1;
  }
  await pruneSent();
  return summary;
}
