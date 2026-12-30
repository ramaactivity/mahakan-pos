import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PosOp } from "@/features/pos/offline/ops";

type Row = {
  seq: number;
  op: PosOp;
  state: "queued" | "attention" | "sent";
  occurredAt: number;
  attempts: number;
  lastError: string | null;
  sentAt: number | null;
  serverNumber: string | null;
};
let rows: Row[] = [];

vi.mock("@/lib/offline/queue", () => ({
  offlineDb: () => ({
    ops: {
      update: async (seq: number, patch: Partial<Row>) =>
        void Object.assign(rows.find((r) => r.seq === seq)!, patch),
      delete: async (seq: number) => void (rows = rows.filter((r) => r.seq !== seq)),
    },
  }),
  unsentOps: async () => rows.filter((r) => r.state !== "sent"),
  pruneSent: async () => {},
}));
const reportUnreachable = vi.fn();
vi.mock("@/lib/offline/connection", () => ({ reportUnreachable }));
vi.stubGlobal("navigator", {});

type Answer = { status?: number; body?: unknown } | "dead";
let answer: (op: PosOp, body: { retry: boolean; occurredAt: string }) => Answer;
const calls: string[] = [];
vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
  const body = JSON.parse(init.body);
  calls.push(body.op.id);
  const a = answer(body.op, body);
  if (a === "dead") throw new TypeError("Failed to fetch");
  return new Response(JSON.stringify(a.body ?? {}), { status: a.status ?? 200 });
});

const { syncQueue } = await import("@/lib/offline/sync");

const ok = (data: unknown = { transactionNumber: "TRX-1" }) => ({ body: { success: true, data } });
const refused = (code: string) => ({
  body: { success: false, error: { code, message: `ditolak ${code}` } },
});
const add = (op: { type: PosOp["type"]; id: string; payload?: object }) =>
  rows.push({
    seq: rows.length + 1,
    op: { payload: {}, ...op } as unknown as PosOp,
    state: "queued",
    occurredAt: Date.parse("2026-12-30T10:00:00Z"),
    attempts: 0,
    lastError: null,
    sentAt: null,
    serverNumber: null,
  });
const states = () => rows.map((r) => r.state);

beforeEach(() => {
  rows = [];
  calls.length = 0;
  answer = () => ok();
});

describe("syncQueue", () => {
  it("sends oldest first and keeps the TRX number", async () => {
    add({ type: "open_shift", id: "s1" });
    add({ type: "sale", id: "a", payload: { shiftId: "s1" } });
    add({ type: "close_bill", id: "c", payload: { transactionId: "a" } });
    expect(await syncQueue()).toEqual({ sent: 3, refused: 0, needsLogin: false });
    expect(calls).toEqual(["s1", "a", "c"]);
    expect(rows[1]!.serverNumber).toBe("TRX-1");
  });

  it("stops at a dead line without losing or marking anything", async () => {
    add({ type: "sale", id: "a", payload: { shiftId: "s" } });
    add({ type: "sale", id: "b", payload: { shiftId: "s" } });
    answer = () => "dead";
    expect(await syncQueue()).toMatchObject({ sent: 0, refused: 0 });
    expect(calls).toEqual(["a"]);
    expect(states()).toEqual(["queued", "queued"]);
    expect(reportUnreachable).toHaveBeenCalled();
  });

  it("keeps everything when the login expired", async () => {
    add({ type: "sale", id: "a", payload: { shiftId: "s" } });
    answer = () => ({ status: 401 });
    expect(await syncQueue()).toEqual({ sent: 0, refused: 0, needsLogin: true });
    expect(states()).toEqual(["queued"]);
  });

  it("holds back later steps of a refused bill, lets other bills through", async () => {
    add({ type: "open_bill", id: "a", payload: { shiftId: "s" } });
    add({ type: "close_bill", id: "pay-a", payload: { transactionId: "a" } });
    add({ type: "sale", id: "b", payload: { shiftId: "s" } });
    answer = (op) => (op.id === "a" ? refused("VALIDATION_ERROR") : ok());
    expect(await syncQueue()).toMatchObject({ sent: 1, refused: 1 });
    expect(calls).toEqual(["a", "b"]);
    expect(states()).toEqual(["attention", "queued", "sent"]);
    expect(rows[0]!.lastError).toContain("ditolak");
  });

  it("holds back sales of a shift that was refused", async () => {
    add({ type: "open_shift", id: "s1" });
    add({ type: "sale", id: "a", payload: { shiftId: "s1" } });
    answer = () => refused("DAILY_LIMIT");
    await syncQueue();
    expect(calls).toEqual(["s1"]);
    expect(states()).toEqual(["attention", "queued"]);
  });

  it("sends refused ops again only when a person asks, and says so", async () => {
    add({ type: "sale", id: "a", payload: { shiftId: "s" } });
    answer = () => refused("SHIFT_CLOSED");
    await syncQueue();
    calls.length = 0;
    await syncQueue();
    expect(calls).toEqual([]);
    answer = (_op, body) => (body.retry ? ok() : refused("SHIFT_CLOSED"));
    expect(await syncQueue({ retryRefused: true })).toMatchObject({ sent: 1 });
    expect(states()).toEqual(["sent"]);
  });

  it("retries server trouble a few times before asking for help", async () => {
    add({ type: "sale", id: "a", payload: { shiftId: "s" } });
    answer = () => ({ status: 503 });
    for (let i = 0; i < 4; i++) await syncQueue();
    expect(states()).toEqual(["queued"]);
    await syncQueue();
    expect(states()).toEqual(["attention"]);
  });

  it("only ever drops kitchen ticks", async () => {
    add({ type: "prep", id: "p", payload: { transactionId: "x", status: "done" } });
    add({ type: "sale", id: "a", payload: { shiftId: "s" } });
    answer = () => refused("NOT_FOUND");
    await syncQueue();
    expect(rows.map((r) => r.op.type)).toEqual(["sale"]);
  });
});
