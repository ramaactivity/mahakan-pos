"use client";

import { checkConnection, isOnline } from "./connection";
import { offlineDb } from "./queue";

/**
 * Last known server data, kept on the tablet so the POS still has a menu, a
 * shift and its open bills after a reload without internet.
 */
const LOAD_TIMEOUT_MS = 10_000;

type Result<T> = { success: true; data: T } | { success: false };

export async function readSnapshot<T>(key: string): Promise<T | null> {
  try {
    return ((await offlineDb().snapshots.get(key))?.value as T | undefined) ?? null;
  } catch {
    return null;
  }
}

export async function saveSnapshot(key: string, value: unknown): Promise<void> {
  try {
    await offlineDb().snapshots.put({ key, value, savedAt: Date.now() });
  } catch (e) {
    console.error("[offline-snapshot]", key, e);
  }
}

export async function clearSnapshots(): Promise<void> {
  await offlineDb().snapshots.clear().catch(() => {});
}

/**
 * Server first, tablet copy when the server cannot be reached. Returns null
 * when neither has it (or the server refused the request). `savedAt` is set
 * for a tablet copy.
 */
export async function loadOrSnapshot<T>(
  key: string,
  load: () => Promise<Result<T>>,
): Promise<{ data: T; savedAt?: number } | null> {
  if (isOnline()) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const res = await Promise.race([
        load(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")), LOAD_TIMEOUT_MS);
        }),
      ]);
      if (!res.success) return null;
      await saveSnapshot(key, res.data);
      return { data: res.data };
    } catch {
      void checkConnection();
    } finally {
      clearTimeout(timer);
    }
  }
  try {
    const row = await offlineDb().snapshots.get(key);
    return row ? { data: row.value as T, savedAt: row.savedAt } : null;
  } catch {
    return null;
  }
}
