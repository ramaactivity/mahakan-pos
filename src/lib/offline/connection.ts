/**
 * Is the server actually reachable?
 *
 * `navigator.onLine` only knows whether the tablet has WiFi. At the cafe the
 * WiFi usually stays up while the internet behind it is dead, so the POS also
 * asks for a tiny static file. HEAD on purpose: the service worker only
 * answers GET, and a static file costs no serverless call.
 */
const PROBE_URL = "/icon-192.png";
const PROBE_TIMEOUT_MS = 5_000;
const RETRY_WHEN_OFFLINE_MS = 8_000;
const HEARTBEAT_MS = 20_000;

let online = true;
let checking: Promise<boolean> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

export const isOnline = () => online;

function set(next: boolean) {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = next ? null : setTimeout(() => void checkConnection(), RETRY_WHEN_OFFLINE_MS);
  if (online === next) return;
  online = next;
  for (const l of listeners) l();
}

async function probe(): Promise<boolean> {
  if (!navigator.onLine) return false;
  try {
    await fetch(PROBE_URL, {
      method: "HEAD",
      cache: "no-store",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    return true;
  } catch {
    return false;
  }
}

/** Ask now. Concurrent callers share one request. */
export function checkConnection(): Promise<boolean> {
  checking ??= probe()
    .then((ok) => {
      set(ok);
      return ok;
    })
    .finally(() => {
      checking = null;
    });
  return checking;
}

/** A real request just failed: treat as offline at once, then keep asking. */
export function reportUnreachable(): void {
  set(false);
  void checkConnection();
}

let wired = false;
export function subscribeConnection(listener: () => void): () => void {
  if (!wired) {
    wired = true;
    window.addEventListener("online", () => void checkConnection());
    window.addEventListener("offline", () => set(false));
    if (!navigator.onLine) queueMicrotask(() => set(false));
  }
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const ACTION_TIMEOUT_MS = 45_000;

/**
 * Next runs server actions one after another without a time limit, so a
 * single one sent into a dead line blocks every action after it, even when
 * the internet is back. While the POS is on screen they fail fast instead.
 */
function guardServerActions(): () => void {
  const original = window.fetch;
  const guarded: typeof fetch = (input, init) => {
    if (!new Headers(init?.headers).has("next-action")) return original(input, init);
    if (!online) return Promise.reject(new TypeError("offline"));
    return original(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(ACTION_TIMEOUT_MS) });
  };
  window.fetch = guarded;
  return () => {
    if (window.fetch === guarded) window.fetch = original;
  };
}

/** Keep an eye on the line while the POS is on screen. Returns a stopper. */
export function startHeartbeat(): () => void {
  const unguard = guardServerActions();
  const beat = () => {
    if (document.visibilityState === "visible" && online) {
      // One lost packet is not an outage: ask twice before saying so.
      void probe().then((ok) => (ok ? undefined : checkConnection()));
    }
  };
  beat();
  const id = setInterval(beat, HEARTBEAT_MS);
  document.addEventListener("visibilitychange", beat);
  return () => {
    unguard();
    clearInterval(id);
    document.removeEventListener("visibilitychange", beat);
  };
}
