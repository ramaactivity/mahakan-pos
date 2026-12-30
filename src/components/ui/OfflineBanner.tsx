"use client";

import { WifiOff } from "lucide-react";
import { useOnlineStatus } from "@/lib/useOnlineStatus";

/**
 * Slim banner for the back office, which needs the server for everything.
 * The POS has its own indicator (ConnectionStatus) and keeps working.
 */
export function OfflineBanner() {
  const online = useOnlineStatus();
  if (online) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center justify-center gap-2 bg-warning-100 px-4 py-2 text-xs font-medium text-warning-700"
    >
      <WifiOff className="size-4" aria-hidden />
      <span>
        Internet putus. Perubahan di halaman ini baru bisa disimpan setelah
        tersambung lagi.
      </span>
    </div>
  );
}
