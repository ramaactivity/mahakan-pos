"use client";

import { useEffect, useState } from "react";
import { Printer, WifiOff } from "lucide-react";
import { Button, useConfirm } from "@/components/ui";
import { useSession } from "@/features/auth/SessionProvider";
import type { Outlet } from "@/features/outlets";
import { readSnapshot } from "@/lib/offline/snapshots";
import { outletToReceiptConfig, type ReceiptConfig } from "@/lib/printer/print-transaction";
import type { PosOp } from "@/features/pos/offline/ops";
import { formatIndonesianTime } from "@/lib/date";
import { formatRupiah } from "@/lib/format";
import { isMoneyOp, removeOp, useQueuedOps, type QueuedOp } from "@/lib/offline/queue";
import { PostActionPrintModal } from "./PostActionPrintModal";

/** Shown instead of a screen that only has server figures. */
export function OnlineOnly({ what }: { what: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
      <WifiOff className="size-8 text-neutral-400" aria-hidden />
      <p className="text-base font-semibold text-neutral-900">{what} butuh internet</p>
      <p className="max-w-sm text-sm text-neutral-600">
        Halaman ini terbuka sendiri begitu internet kembali. Jualan tetap bisa lewat tab Kasir.
      </p>
    </div>
  );
}

/** Riwayat while offline: only what this tablet recorded itself. */
export function OfflineHistory() {
  return (
    <div className="flex h-full flex-col overflow-hidden">
      <header className="border-b border-neutral-200 bg-white px-4 py-3">
        <h2 className="text-lg font-semibold text-neutral-900">Riwayat saat offline</h2>
        <p className="text-sm text-neutral-600">
          Transaksi dari tablet ini. Riwayat lengkap muncul lagi setelah internet kembali.
        </p>
      </header>
      <div className="flex-1 overflow-y-auto p-4">
        <OfflineList />
      </div>
    </div>
  );
}

const OP_LABEL: Record<PosOp["type"], string> = {
  open_shift: "Buka shift",
  sale: "Penjualan",
  open_bill: "Simpan bill",
  edit_bill: "Ubah bill",
  close_bill: "Bayar bill",
  split_bill: "Bayar sebagian",
  prep: "Status pesanan",
};

const amountOf = ({ op, trx }: QueuedOp): number =>
  op.type === "split_bill"
    ? op.payload.amount
    : op.type === "open_shift"
      ? op.payload.openingCash
      : (trx?.total ?? ("total" in op.payload ? op.payload.total : 0));

export function OfflineList() {
  const { session } = useSession();
  /** Owner/manager may drop a refused entry after recording it another way. */
  const canRemove = session?.user.role === "owner" || session?.user.role === "manager";
  const [receiptConfig, setReceiptConfig] = useState<ReceiptConfig | null>(null);
  useEffect(() => {
    void readSnapshot<Outlet>("outlet").then((o) => o && setReceiptConfig(outletToReceiptConfig(o)));
  }, []);
  const rows = useQueuedOps().filter(isMoneyOp).toReversed();
  const [printing, setPrinting] = useState<QueuedOp | null>(null);
  const { confirm, dialog } = useConfirm();

  const groups = [
    { state: "attention", title: "Perlu dicek" },
    { state: "queued", title: "Menunggu internet" },
    { state: "sent", title: "Sudah terkirim" },
  ] as const;

  async function handleRemove(r: QueuedOp) {
    const yes = await confirm({
      title: "Hapus dari daftar?",
      rows: [
        [OP_LABEL[r.op.type], r.trx?.transactionNumber ?? "-"],
        ["Nominal", formatRupiah(amountOf(r))],
      ],
      note: "Transaksi ini tidak akan masuk laporan. Hapus hanya kalau sudah dicatat dengan cara lain.",
      confirmLabel: "Hapus",
      tone: "danger",
    });
    if (yes) await removeOp(r.seq!);
  }

  if (rows.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-neutral-600">
        Tidak ada transaksi offline di tablet ini.
      </p>
    );
  }

  return (
    <div className="space-y-6">
      {groups.map(({ state, title }) => {
        const list = rows.filter((r) => r.state === state);
        if (list.length === 0) return null;
        return (
          <section key={state}>
            <h3
              className={
                state === "attention"
                  ? "mb-2 text-sm font-semibold text-danger-700"
                  : "mb-2 text-sm font-semibold text-neutral-700"
              }
            >
              {title} ({list.length})
            </h3>
            <ul className="divide-y divide-neutral-100 rounded-2xl border border-neutral-200 bg-white">
              {list.map((r) => (
                <li key={r.seq} className="flex items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-neutral-900">
                      {OP_LABEL[r.op.type]}
                      <span className="ml-2 font-normal tabular-nums text-neutral-600">
                        {formatIndonesianTime(new Date(r.occurredAt))}
                      </span>
                    </p>
                    <p className="flex flex-wrap gap-x-1.5 text-sm text-neutral-600">
                      <span className="whitespace-nowrap">{r.trx?.transactionNumber}</span>
                      {r.serverNumber && r.serverNumber !== r.trx?.transactionNumber ? (
                        <span className="whitespace-nowrap">→ {r.serverNumber}</span>
                      ) : null}
                      {r.trx?.customerName ? <span>· {r.trx.customerName}</span> : null}
                    </p>
                    {state === "attention" && r.lastError ? (
                      <p className="mt-1 text-sm text-danger-700">{r.lastError}</p>
                    ) : null}
                  </div>
                  <span className="shrink-0 text-sm font-semibold tabular-nums text-neutral-900">
                    {formatRupiah(amountOf(r))}
                  </span>
                  {r.trx ? (
                    <Button
                      variant="outline"
                      size="md"
                      className="min-h-11 shrink-0"
                      aria-label="Cetak"
                      onClick={() => setPrinting(r)}
                    >
                      <Printer className="size-4" aria-hidden />
                      <span className="max-sm:hidden">Cetak</span>
                    </Button>
                  ) : null}
                  {state === "attention" && canRemove ? (
                    <Button
                      variant="ghost"
                      size="md"
                      className="min-h-11 shrink-0 text-danger-700"
                      onClick={() => void handleRemove(r)}
                    >
                      Hapus
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <PostActionPrintModal
        open={printing !== null}
        trx={printing?.trx ?? null}
        cashierName={session?.user.name ?? "Kasir"}
        receiptConfig={receiptConfig}
        title="Cetak ulang"
        onClose={() => setPrinting(null)}
      />
      {dialog}
    </div>
  );
}
