/**
 * Helpers for transaction number generation and WIB-day boundary handling.
 *
 * The business runs on Asia/Jakarta time. A "transaction day" runs from
 * 00:00 to 24:00 WIB; `transaction_number` sequence resets at 00:00 WIB.
 */

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

/** YYYYMMDD string of the current moment, computed in WIB. */
export function todayWibYmd(at: Date = new Date()): string {
  const wib = new Date(at.getTime() + WIB_OFFSET_MS);
  const yyyy = wib.getUTCFullYear();
  const mm = String(wib.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(wib.getUTCDate()).padStart(2, "0");
  return `${yyyy}${mm}${dd}`;
}

/** UTC instant corresponding to 00:00 WIB on the given moment's WIB date. */
export function startOfWibDayUtc(at: Date = new Date()): Date {
  const wib = new Date(at.getTime() + WIB_OFFSET_MS);
  // Build "today 00:00 WIB" then subtract WIB offset to get UTC
  const startWib = Date.UTC(
    wib.getUTCFullYear(),
    wib.getUTCMonth(),
    wib.getUTCDate(),
  );
  return new Date(startWib - WIB_OFFSET_MS);
}

export function endOfWibDayUtc(at: Date = new Date()): Date {
  return new Date(startOfWibDayUtc(at).getTime() + 24 * 60 * 60 * 1000);
}

/** Format TRX-YYYYMMDD-NNNN with the given sequence (4-digit zero-padded). */
export function formatTransactionNumber(
  ymd: string,
  sequence: number,
): string {
  const seq = String(sequence).padStart(4, "0");
  return `TRX-${ymd}-${seq}`;
}

/**
 * When did an offline sale really happen? The tablet says so, but its clock
 * can be wrong, so the answer is kept between `floor` (shift/bill start) and now.
 */
export function resolveOccurredAt(
  claimed: Date,
  floor: Date,
  now: Date = new Date(),
): Date {
  const t = claimed.getTime();
  if (Number.isNaN(t)) return now;
  return new Date(Math.min(now.getTime(), Math.max(new Date(floor).getTime(), t)));
}

/** For audit summaries: when it really happened, if it reached us later. */
export function offlineSuffix(occurredAt: Date | null): string {
  if (!occurredAt) return "";
  const at = occurredAt.toLocaleString("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  return ` (offline, ${at} WIB)`;
}

/** Number printed on a receipt before the server has handed out a TRX number. */
export function offlineNumber(id: string): string {
  return `OFF-${id.replace(/-/g, "").slice(0, 6).toUpperCase()}`;
}

export const isOfflineNumber = (n: string) => n.startsWith("OFF-");
