"use client";

import { useState } from "react";
import { AlertTriangle, WifiOff } from "lucide-react";
import { Button, Modal, Spinner, toast } from "@/components/ui";
import { isMoneyOp, useQueuedOps } from "@/lib/offline/queue";
import { syncQueue } from "@/lib/offline/sync";
import { useOnlineStatus } from "@/lib/useOnlineStatus";
import { cn } from "@/lib/utils";
import { OfflineList } from "./OfflinePanels";

/**
 * The one place that says whether the POS is online. Quiet while all is well,
 * loud only when it is not. Icon, wording and colour change together, so the
 * state never hangs on colour alone.
 */
export function ConnectionStatus() {
  const online = useOnlineStatus();
  const rows = useQueuedOps().filter(isMoneyOp);
  const waiting = rows.filter((r) => r.state === "queued").length;
  const attention = rows.filter((r) => r.state === "attention").length;
  const [open, setOpen] = useState(false);

  const state = !online ? "offline" : attention ? "attention" : waiting ? "sending" : "online";
  const label = {
    offline: waiting ? `Offline · ${waiting} tersimpan` : "Offline",
    attention: `${attention} perlu dicek`,
    sending: `Mengirim ${waiting}`,
    online: "Online",
  }[state];

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cn(
          "inline-flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-full px-3 text-sm font-semibold transition-colors",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mahakan-green-700 focus-visible:ring-offset-2",
          state === "offline" && "bg-warning-700 text-white",
          state === "attention" && "bg-danger-700 text-white",
          state === "sending" && "bg-neutral-100 text-neutral-900",
          state === "online" && "font-medium text-neutral-600 hover:bg-neutral-100",
        )}
      >
        {state === "offline" ? (
          <WifiOff className="size-4" aria-hidden />
        ) : state === "attention" ? (
          <AlertTriangle className="size-4" aria-hidden />
        ) : state === "sending" ? (
          <Spinner className="size-4" />
        ) : (
          <span className="size-2 rounded-full bg-success-500" aria-hidden />
        )}
        <span role="status">{label}</span>
      </button>
      {open ? <StatusModal onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function StatusModal({ onClose }: { onClose: () => void }) {
  const online = useOnlineStatus();
  const rows = useQueuedOps().filter(isMoneyOp);
  const waiting = rows.filter((r) => r.state === "queued").length;
  const attention = rows.filter((r) => r.state === "attention").length;
  const [sending, setSending] = useState(false);

  async function handleSend() {
    setSending(true);
    try {
      const { sent, refused } = await syncQueue({ retryRefused: true });
      if (sent > 0) toast.success(`${sent} transaksi sudah terkirim`);
      if (refused > 0) toast.error(`${refused} transaksi masih ditolak. Baca alasannya di daftar.`);
    } finally {
      setSending(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      size="xl"
      title={online ? "Internet tersambung" : "Internet terputus"}
      description={
        online
          ? "Transaksi langsung tercatat di server."
          : "Jualan jalan seperti biasa. Transaksi disimpan di tablet dan dikirim otomatis saat internet kembali."
      }
      footer={
        <>
          <Button variant="ghost" size="lg" onClick={onClose}>
            Tutup
          </Button>
          {online && waiting + attention > 0 ? (
            <Button size="lg" onClick={handleSend} loading={sending} disabled={sending}>
              {attention > 0 ? "Kirim ulang" : "Kirim sekarang"}
            </Button>
          ) : null}
        </>
      }
    >
      <div className="space-y-6">
        {!online ? (
          <p className="rounded-2xl bg-neutral-100 px-4 py-3 text-sm text-neutral-700">
            Baru bisa lagi saat internet kembali: tutup shift, void dan refund, batal bill,
            compliment, tukar poin.
          </p>
        ) : null}
        <OfflineList />
      </div>
    </Modal>
  );
}
