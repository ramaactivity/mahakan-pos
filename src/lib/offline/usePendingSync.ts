"use client";

import { useEffect, useRef } from "react";
import { toast } from "@/components/ui";
import { useSession } from "@/features/auth/SessionProvider";
import { useOnlineStatus } from "@/lib/useOnlineStatus";
import { startHeartbeat } from "./connection";
import { useQueuedOps } from "./queue";
import { syncQueue } from "./sync";

const RETRY_MS = 30_000;

/**
 * Mount once in the POS: watches the connection and sends the queue as soon
 * as the server is reachable. `onSynced` runs after every pass.
 */
export function usePendingSync(onSynced: () => void): void {
  const { refresh } = useSession();
  const online = useOnlineStatus();
  const hasWaiting = useQueuedOps().some((r) => r.state === "queued");
  const latest = useRef({ onSynced, refresh });
  useEffect(() => {
    latest.current = { onSynced, refresh };
  });
  const running = useRef(false);

  useEffect(() => startHeartbeat(), []);

  /* First visit after installing: the service worker was not in charge yet
   * when /pos was opened, so it has no copy to open without internet. */
  useEffect(() => {
    void navigator.serviceWorker?.ready
      .then(() => caches.open("pos-shell"))
      .then(async (cache) => {
        if (await cache.match("/pos")) return;
        const res = await fetch("/pos");
        if (res.status === 200 && !res.redirected) await cache.put("/pos", res);
      })
      .catch(() => {
        // offline right now; the next visit tries again
      });
  }, []);

  useEffect(() => {
    if (!online || !hasWaiting) return;
    const pass = async () => {
      if (running.current) return;
      running.current = true;
      try {
        const { sent, refused, needsLogin } = await syncQueue();
        if (sent > 0) toast.success(`${sent} transaksi offline sudah terkirim`);
        if (refused > 0) {
          toast.error(`${refused} transaksi offline perlu dicek. Ketuk penanda di atas layar.`);
        }
        // Login expired during the outage: the queue waits for the next login.
        if (needsLogin) void latest.current.refresh();
        latest.current.onSynced();
      } finally {
        running.current = false;
      }
    };
    void pass();
    const id = setInterval(() => void pass(), RETRY_MS);
    return () => clearInterval(id);
  }, [online, hasWaiting]);
}
