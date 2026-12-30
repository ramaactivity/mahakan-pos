"use client";

import { useSyncExternalStore } from "react";
import { isOnline, subscribeConnection } from "@/lib/offline/connection";

/** True while the server is reachable (see lib/offline/connection.ts). */
export function useOnlineStatus(): boolean {
  return useSyncExternalStore(subscribeConnection, isOnline, () => true);
}
