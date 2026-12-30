import type { SessionData } from "./SessionProvider";

/**
 * The last login this tablet saw, so an outage does not throw the cashier out
 * to the PIN screen (which cannot work without internet). It opens the screen
 * only: every request is still judged by the server with the real cookie.
 */
const KEY = "mahakan.lastSession";
/** Longer than one shift, shorter than a lost weekend. */
const KEEP_MS = 24 * 60 * 60 * 1000;

export function rememberSession(session: SessionData): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ session, at: Date.now() }));
  } catch {
    // storage blocked: offline simply behaves as before
  }
}

export function recallSession(now: number = Date.now()): SessionData | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const { session, at } = JSON.parse(raw) as { session: SessionData; at: number };
    return now - at < KEEP_MS ? session : null;
  } catch {
    return null;
  }
}

export function forgetSession(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing stored
  }
}
