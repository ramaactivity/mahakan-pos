"use client";

/**
 * Popup pengingat tutup buku HPP di Back Office (permintaan owner 30 Nov 2026,
 * terutama untuk Reza & Anisa yang mengurus input keuangan).
 *
 * Dua keadaan, diprioritaskan berurutan:
 *  1. Ada bulan yang sudah berakhir tapi belum ditutup → pengingat + langkah,
 *     bisa ditunda sampai besok (per user, localStorage).
 *  2. Ada bulan yang baru ditutup (≤ 14 hari) → pemberitahuan sekali per user
 *     bahwa nota susulan bulan itu akan masuk HPP bulan berikutnya.
 */

import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Circle, Lock } from "lucide-react";
import { Button, Modal } from "@/components/ui";
import { useSession } from "@/features/auth/SessionProvider";
import { hasPermission } from "@/lib/auth/rbac";
import { formatRupiah } from "@/lib/format";
import { isOk } from "./cogs-calc";
import { fetchBooksCloseReminder, type BooksCloseReminder as Data } from "./close-actions";

export const COGS_YM_HANDOFF_KEY = "cogsVariance.ym";

const monthLabel = (ym: string) =>
  new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric" }).format(new Date(`${ym}-15T00:00:00+07:00`));
const nextYm = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};
const todayKey = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Jakarta" });

/**
 * Pemberitahuan menetap (28 Des 2026): finalize opname TIDAK memposting HPP,
 * jurnalnya baru dibuat saat Tutup Periode. Tanpa ini laba rugi menampilkan
 * HPP Rp 0 tanpa penjelasan. `from`/`to` membatasi ke bulan yang sedang dilihat.
 */
export function UnclosedBooksNotice({
  from,
  to,
  refreshKey = 0,
  onGo,
}: {
  from?: string;
  to?: string;
  refreshKey?: number;
  onGo?: (ym: string) => void;
}) {
  const [pending, setPending] = useState<Data["pending"]>([]);

  useEffect(() => {
    let cancelled = false;
    fetchBooksCloseReminder().then((res) => {
      if (!cancelled && isOk(res)) setPending(res.data.pending);
    });
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  const first = pending.find(
    (p) => (!from || p.ym >= from.slice(0, 7)) && (!to || p.ym <= to.slice(0, 7)),
  );
  if (!first) return null;
  const label = monthLabel(first.ym);

  function go(ym: string) {
    if (onGo) return onGo(ym);
    sessionStorage.setItem(COGS_YM_HANDOFF_KEY, ym);
    window.location.hash = "cogs_variance";
  }

  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900"
    >
      <div className="flex min-w-0 flex-1 gap-3">
        <AlertTriangle className="mt-0.5 size-5 shrink-0" aria-hidden />
        <div>
          <p className="font-semibold">HPP {label} belum masuk laba rugi</p>
          <p>
            {first.opnameReady
              ? "Stok opname sudah selesai. HPP baru tercatat setelah Tutup Periode ditekan."
              : "Selesaikan stok opname akhir bulan dulu, lalu tekan Tutup Periode."}
          </p>
        </div>
      </div>
      {first.opnameReady ? (
        <Button size="sm" onClick={() => go(first.ym)}>
          <Lock className="size-4" /> Buka Tutup Periode
        </Button>
      ) : null}
    </div>
  );
}

export function BooksCloseReminder() {
  const { session } = useSession();
  const userId = session?.user.id;
  const allowed = session ? hasPermission(session.user.role, "accounting.report.view") : false;
  const [data, setData] = useState<Data | null>(null);
  const [open, setOpen] = useState(false);

  const snoozeKey = `booksClose.snooze.${userId}`;
  const ackKey = (ym: string) => `booksClose.ack.${userId}.${ym}`;

  useEffect(() => {
    if (!allowed || !userId) return;
    let cancelled = false;
    fetchBooksCloseReminder().then((res) => {
      if (cancelled || !isOk(res)) return;
      const d = res.data;
      const showPending =
        d.pending.length > 0 &&
        localStorage.getItem(`booksClose.snooze.${userId}`) !== todayKey() &&
        !sessionStorage.getItem(`booksClose.seen.${userId}`);
      const showRecent = !!d.recent && !localStorage.getItem(`booksClose.ack.${userId}.${d.recent.ym}`);
      if (showPending || showRecent) {
        setData(showPending ? { ...d, recent: null } : { ...d, pending: [] });
        setOpen(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [allowed, userId]);

  if (!data || !open) return null;

  if (data.pending.length > 0) {
    const first = data.pending[0];
    const label = monthLabel(first.ym);
    const goClose = () => {
      sessionStorage.setItem(COGS_YM_HANDOFF_KEY, first.ym);
      // Sudah diarahkan ke menunya: jangan muncul lagi di sesi browser ini.
      sessionStorage.setItem(`booksClose.seen.${userId}`, "1");
      setOpen(false);
      window.location.hash = "cogs_variance";
    };
    const snooze = () => {
      localStorage.setItem(snoozeKey, todayKey());
      setOpen(false);
    };
    const steps = [
      { done: null, text: `Semua nota belanja dan tagihan bertanggal ${label} sudah diinput.` },
      { done: first.opnameReady, text: first.opnameReady ? "Stok opname akhir bulan sudah disetujui." : "Stok opname akhir bulan belum ada atau belum disetujui." },
      { done: false, text: "Tekan Tutup Periode di menu Persediaan Bahan Baku." },
    ];
    return (
      <Modal
        open
        onClose={snooze}
        title={`Tutup buku ${label} belum dilakukan`}
        description="Selama belum ditutup, HPP dan laba bulan itu belum final dan masih bisa bergeser kalau ada nota susulan."
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={snooze}>
              Ingatkan besok
            </Button>
            <Button onClick={goClose}>
              <Lock className="size-4" /> Buka Tutup Periode
            </Button>
          </>
        }
      >
        <ol className="space-y-3 text-sm">
          {steps.map((s, i) => (
            <li key={i} className="flex gap-3">
              {s.done ? (
                <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-mahakan-green-600" aria-label="sudah" />
              ) : (
                <Circle className="mt-0.5 size-5 shrink-0 text-neutral-400" aria-label="belum" />
              )}
              <span className={s.done === false && i === 1 ? "text-amber-800" : "text-neutral-800"}>{s.text}</span>
            </li>
          ))}
        </ol>
        {data.pending.length > 1 && (
          <p className="mt-4 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Juga belum ditutup: {data.pending.slice(1).map((p) => monthLabel(p.ym)).join(", ")}.
          </p>
        )}
      </Modal>
    );
  }

  const r = data.recent!;
  const label = monthLabel(r.ym);
  const ack = () => {
    localStorage.setItem(ackKey(r.ym), "1");
    setOpen(false);
  };
  const closedOn = new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Jakarta" }).format(new Date(r.closedAt));
  return (
    <Modal
      open
      onClose={ack}
      title={`Buku ${label} sudah ditutup`}
      description={`Ditutup ${closedOn}${r.closedByName ? ` oleh ${r.closedByName}` : ""}. Saldo persediaan kini sama dengan hasil opname.`}
      size="md"
      footer={<Button onClick={ack}>Mengerti</Button>}
    >
      <div className="space-y-4 text-sm text-neutral-800">
        <div className="rounded-2xl bg-mahakan-green-50 px-4 py-3">
          <div className="text-xs text-mahakan-green-700">HPP {label}</div>
          <div className="text-xl font-bold tabular-nums text-mahakan-green-900">{formatRupiah(r.adjustmentTotal)}</div>
        </div>
        <p>
          Nota atau tagihan bertanggal <b>{label}</b> yang baru diinput sekarang akan otomatis masuk HPP{" "}
          <b>{monthLabel(nextYm(r.ym))}</b>. Tidak perlu membuka lagi periode {label}.
        </p>
        <p className="text-neutral-600">Kalau angka {label} tetap perlu dihitung ulang, hubungi owner untuk membuka lagi periodenya.</p>
      </div>
    </Modal>
  );
}
