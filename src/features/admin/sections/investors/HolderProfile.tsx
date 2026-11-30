"use client";

import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Paperclip, UserRound } from "lucide-react";
import { Badge, Button, Skeleton } from "@/components/ui";
import {
  fetchHolderMovements,
  isOk,
  type HolderMovementRow,
  type InvestorWithStats,
} from "@/features/investors";
import type { PengelolaWithStats } from "@/features/pengelola";
import { fetchRepayments, isOk as isCreditorOk, type CreditorListRow } from "@/features/creditors";
import { formatRupiah } from "@/lib/format";
import { cn } from "@/lib/utils";
import { PartyDocsButton } from "./PartyDocsModal";
import { INTEREST_PERIOD_LABEL } from "./labels";

/**
 * Sesi AE-268 — halaman profil satu orang (investor / pengelola / kreditur).
 * Menggantikan isi tab selama dibuka; tombol kembali memulihkan daftar.
 * Hanya membaca: semua perubahan tetap lewat tombol di daftar.
 */
type HolderProfileProps =
  | { kind: "investor"; person: InvestorWithStats }
  | { kind: "pengelola"; person: PengelolaWithStats }
  | { kind: "creditor"; person: CreditorListRow };

type CommonProps = {
  onBack: () => void;
  /** null = viewer may not open documents. */
  docCount: number | null;
  onDocs: (p: { id: string; fullName: string }) => void;
  /** Overrides the back button text when opened from another tab. */
  backLabel?: string;
};

const ROLE_LABEL = { investor: "Investor", pengelola: "Pengelola", creditor: "Kreditur" } as const;
const BACK_LABEL = {
  investor: "Daftar investor",
  pengelola: "Daftar pengelola",
  creditor: "Daftar kreditur",
} as const;

const STATUS: Record<string, { label: string; variant: "success" | "warning" | "danger" | "neutral" }> = {
  active: { label: "Aktif", variant: "success" },
  inactive: { label: "Tidak aktif", variant: "neutral" },
  exited: { label: "Keluar", variant: "danger" },
  settled: { label: "Lunas", variant: "success" },
  defaulted: { label: "Macet", variant: "danger" },
};

/** Plain label + direction for each capital movement kind. */
const MOVEMENT: Record<HolderMovementRow["kind"], { label: string; sign: 1 | -1 | 0 }> = {
  initial_deposit: { label: "Setoran awal", sign: 1 },
  top_up: { label: "Tambah modal", sign: 1 },
  withdrawal: { label: "Penarikan modal", sign: -1 },
  dividend_credit: { label: "Bagi hasil masuk", sign: 1 },
  dividend_withdrawal: { label: "Pencairan bagi hasil", sign: -1 },
  adjustment: { label: "Koreksi", sign: 0 },
  reversal: { label: "Pembatalan", sign: 0 },
  share_transfer_in: { label: "Terima saham dari investor lain", sign: 1 },
  share_transfer_out: { label: "Pindah saham ke investor lain", sign: -1 },
  company_buyback: { label: "Saham dibeli kembali usaha", sign: -1 },
  creditor_repayment_principal: { label: "Menalangi cicilan kreditur", sign: 1 },
};

function dateLabel(iso: string | Date | null | undefined): string {
  if (!iso) return "—";
  const d = typeof iso === "string" && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T00:00:00+07:00`) : new Date(iso);
  return d.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Jakarta" });
}

export function HolderProfile(props: HolderProfileProps & CommonProps) {
  const { kind, person, onBack, docCount, onDocs, backLabel } = props;
  const status = STATUS[person.status] ?? { label: person.status, variant: "neutral" as const };

  return (
    <div className="space-y-5">
      <Button variant="ghost" size="sm" onClick={onBack} className="-ml-2">
        <ArrowLeft className="size-4" aria-hidden /> {backLabel ?? BACK_LABEL[kind]}
      </Button>

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-2xl font-bold text-balance text-mahakan-green-900">{person.fullName}</h2>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-neutral-600">
            <span>{ROLE_LABEL[kind]}</span>
            <Badge variant={status.variant}>{status.label}</Badge>
            {person.nickname && person.nickname.trim() !== person.fullName.trim() ? (
              <span>dipanggil {person.nickname}</span>
            ) : null}
          </div>
        </div>
        {docCount !== null ? (
          <PartyDocsButton
            count={docCount}
            name={person.fullName}
            onClick={() => onDocs({ id: person.id, fullName: person.fullName })}
          />
        ) : null}
      </header>

      <FactsStrip {...props} />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section aria-labelledby="riwayat-heading" className="min-w-0">
          <h3 id="riwayat-heading" className="mb-2 text-base font-semibold text-neutral-900">
            Riwayat
          </h3>
          {kind === "creditor" ? (
            <CreditorHistory creditorId={person.id} />
          ) : (
            <CapitalHistory holderType={kind} person={person} />
          )}
        </section>
        <aside className="space-y-4">
          <PersonDetails {...props} />
        </aside>
      </div>
    </div>
  );
}

/* ── Angka pokok: satu panel bersekat, bukan deretan kartu. ── */
function FactsStrip(props: HolderProfileProps) {
  const facts: Array<{ label: string; value: string; tone?: string; note?: string }> =
    props.kind === "creditor"
      ? [
          { label: "Pokok awal", value: formatRupiah(props.person.principalOriginal) },
          {
            label: "Sisa hutang",
            value: formatRupiah(props.person.principalOutstanding),
            tone: props.person.principalOutstanding > 0 ? "text-warning-700" : undefined,
          },
          { label: "Pokok sudah dibayar", value: formatRupiah(props.person.totalPaidPrincipal) },
          { label: "Bunga sudah dibayar", value: formatRupiah(props.person.totalPaidInterest) },
        ]
      : [
          { label: "Modal disetor", value: formatRupiah(props.person.modalDisetor) },
          props.kind === "investor"
            ? { label: "Saham", value: `${Number(props.person.sharePct).toFixed(2)}%` }
            : {
                label: "Porsi bagian pengelola",
                value: `${props.person.sharePct.toFixed(2)}%`,
              },
          {
            label: "Saldo bagi hasil",
            value: formatRupiah(props.person.dividendBalance),
            tone: props.person.dividendBalance > 0 ? "text-mahakan-green-700" : undefined,
            note: "Belum dicairkan",
          },
          { label: "Bagi hasil diterima", value: formatRupiah(props.person.dividendLifetime), note: "Sejak awal" },
        ];
  return (
    <dl className="grid grid-cols-2 overflow-hidden rounded-xl border border-neutral-200 bg-white sm:grid-cols-4">
      {facts.map((f, i) => (
        <div
          key={f.label}
          className={cn(
            "px-4 py-3",
            i % 2 === 1 && "border-l border-neutral-200",
            i >= 2 && "border-t border-neutral-200 sm:border-t-0",
            i === 2 && "sm:border-l",
          )}
        >
          <dt className="text-xs text-neutral-500">{f.label}</dt>
          <dd className={cn("mt-0.5 text-lg font-semibold tabular-nums text-neutral-900", f.tone)}>{f.value}</dd>
          {f.note ? <dd className="text-[11px] text-neutral-500">{f.note}</dd> : null}
        </div>
      ))}
    </dl>
  );
}

/* ── Kolom samping: data diri & rekening. ── */
function PersonDetails(props: HolderProfileProps) {
  const p = props.person;
  const rows: Array<[string, ReactNode]> = [];
  if (props.kind === "creditor") {
    rows.push(
      ["Bunga", `${Number(props.person.interestRatePct)}% ${INTEREST_PERIOD_LABEL[props.person.interestPeriod] ?? props.person.interestPeriod}`],
      ["Mulai pinjam", dateLabel(props.person.startDate)],
      ["Jatuh tempo", dateLabel(props.person.dueDate)],
    );
  }
  if (props.kind === "investor" && props.person.occupation) rows.push(["Pekerjaan", props.person.occupation]);
  rows.push(
    ["No. HP", p.phone || "—"],
    ["Email", p.email ? <span className="break-all">{p.email}</span> : "—"],
    ["NIK", p.nik ? `••••${p.nik.slice(-4)}` : "—"],
    [
      "Rekening",
      p.bankName || p.bankAccountNumber ? (
        <span>
          {[p.bankName, p.bankAccountNumber].filter(Boolean).join(" ")}
          {p.bankAccountHolderName ? <span className="block text-neutral-500">a.n. {p.bankAccountHolderName}</span> : null}
        </span>
      ) : (
        <span className="text-warning-700">Belum diisi</span>
      ),
    ],
  );
  if (p.address) rows.push(["Alamat", p.address]);
  if (props.kind !== "creditor" && props.person.status === "exited") {
    rows.push(["Keluar", `${dateLabel(props.person.exitedAt)}${props.person.exitReason ? ` — ${props.person.exitReason}` : ""}`]);
  }
  if (p.notes) rows.push(["Catatan", p.notes]);

  return (
    <section aria-labelledby="data-diri-heading" className="rounded-xl border border-neutral-200 bg-white p-4">
      <h3 id="data-diri-heading" className="mb-3 text-base font-semibold text-neutral-900">
        Data diri &amp; rekening
      </h3>
      <dl className="space-y-2.5 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="grid grid-cols-[96px_minmax(0,1fr)] gap-2">
            <dt className="text-neutral-500">{label}</dt>
            <dd className="text-neutral-900">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/* ── Riwayat modal (investor / pengelola). ── */
function CapitalHistory({
  holderType,
  person,
}: {
  holderType: "investor" | "pengelola";
  person: InvestorWithStats | PengelolaWithStats;
}) {
  const q = useQuery({
    queryKey: ["holder-movements", holderType, person.id],
    queryFn: async () => {
      const res = await fetchHolderMovements({ holderType, holderId: person.id });
      if (!isOk(res)) throw new Error(res.error.message);
      return res.data;
    },
    staleTime: 30 * 1000,
  });

  if (q.isLoading) return <HistorySkeleton />;
  if (q.isError) return <HistoryError message={q.error instanceof Error ? q.error.message : null} onRetry={() => void q.refetch()} />;
  const rows = q.data ?? [];
  if (rows.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-neutral-300 bg-white px-4 py-5 text-sm text-neutral-600">
        <p className="font-medium text-neutral-800">Belum ada riwayat tercatat di sistem.</p>
        <p className="mt-1">
          Modal {formatRupiah(person.modalDisetor)} berasal dari data awal saat {holderType} ini dimasukkan, jadi
          setoran awalnya tidak muncul di sini. Bagi hasil, pencairan, dan perubahan modal berikutnya akan tercatat
          otomatis.
        </p>
      </div>
    );
  }
  return (
    <ol className="divide-y divide-neutral-100 overflow-hidden rounded-xl border border-neutral-200 bg-white">
      {rows.map((r) => {
        const meta = MOVEMENT[r.kind] ?? { label: r.kind, sign: 0 as const };
        const signed = meta.sign === 0 ? r.amount : meta.sign * Math.abs(r.amount);
        return (
          <li key={r.id} className={cn("flex items-start gap-3 px-4 py-3", r.reversed && "bg-neutral-50")}>
            <div className="min-w-0 flex-1">
              <p className={cn("text-sm font-medium text-neutral-900", r.reversed && "text-neutral-500 line-through")}>
                {meta.label}
              </p>
              <p className="mt-0.5 text-xs text-neutral-500">
                {dateLabel(r.occurredAt)}
                {r.description ? ` · ${r.description}` : ""}
              </p>
              {r.reversed ? <p className="mt-0.5 text-xs font-medium text-neutral-600">Dibatalkan</p> : null}
            </div>
            <p
              className={cn(
                "shrink-0 whitespace-nowrap text-sm font-semibold tabular-nums",
                r.reversed ? "text-neutral-400 line-through" : signed < 0 ? "text-danger-600" : "text-mahakan-green-700",
              )}
            >
              {signed < 0 ? "−" : "+"}
              {formatRupiah(Math.abs(signed))}
            </p>
          </li>
        );
      })}
    </ol>
  );
}

/* ── Riwayat cicilan (kreditur). ── */
function CreditorHistory({ creditorId }: { creditorId: string }) {
  const q = useQuery({
    queryKey: ["admin", "creditor-repayments", creditorId],
    queryFn: async () => {
      const res = await fetchRepayments({ creditorId, limit: 500 });
      if (!isCreditorOk(res)) throw new Error(res.error.message);
      return res.data;
    },
    staleTime: 30 * 1000,
  });

  if (q.isLoading) return <HistorySkeleton />;
  if (q.isError) return <HistoryError message={q.error instanceof Error ? q.error.message : null} onRetry={() => void q.refetch()} />;
  const rows = q.data ?? [];
  if (rows.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-neutral-300 bg-white px-4 py-5 text-sm text-neutral-600">
        <p className="font-medium text-neutral-800">Belum ada cicilan.</p>
        <p className="mt-1">Cicilan dicatat lewat tombol Cicil di daftar kreditur.</p>
      </div>
    );
  }
  return (
    <ol className="divide-y divide-neutral-100 overflow-hidden rounded-xl border border-neutral-200 bg-white">
      {rows.map((r) => {
        const reversed = r.status !== "posted";
        return (
          <li key={r.id} className={cn("flex items-start gap-3 px-4 py-3", reversed && "bg-neutral-50")}>
            <div className="min-w-0 flex-1">
              <p className={cn("text-sm font-medium text-neutral-900", reversed && "text-neutral-500 line-through")}>
                {r.interestAmount > 0
                  ? `Cicilan — pokok ${formatRupiah(r.principalAmount)} + bunga ${formatRupiah(r.interestAmount)}`
                  : "Cicilan pokok"}
              </p>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-neutral-500">
                <span>{dateLabel(r.occurredAt)}</span>
                {r.fundingSource === "pengelola" ? (
                  <span className="inline-flex items-center gap-1">
                    <UserRound className="size-3" aria-hidden />
                    Ditalangi {r.paidByPengelolaName ?? "pengelola"}
                  </span>
                ) : (
                  <span>{r.bankLabel || "Rekening usaha"}</span>
                )}
                {r.receiptImageUrl ? (
                  <a
                    href={r.receiptImageUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-mahakan-green-700 hover:underline"
                  >
                    <Paperclip className="size-3" aria-hidden /> Bukti
                  </a>
                ) : null}
              </p>
              {reversed ? <p className="mt-0.5 text-xs font-medium text-neutral-600">Dibatalkan</p> : null}
            </div>
            <p
              className={cn(
                "shrink-0 whitespace-nowrap text-sm font-semibold tabular-nums",
                reversed ? "text-neutral-400 line-through" : "text-neutral-900",
              )}
            >
              {formatRupiah(r.principalAmount + r.interestAmount)}
            </p>
          </li>
        );
      })}
    </ol>
  );
}

function HistorySkeleton() {
  return (
    <div className="space-y-2 rounded-xl border border-neutral-200 bg-white p-4">
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-full" />
    </div>
  );
}

function HistoryError({ message, onRetry }: { message: string | null; onRetry: () => void }) {
  return (
    <div className="rounded-xl border border-danger-500/40 bg-danger-100/50 p-4 text-sm text-danger-600">
      <p className="font-medium">Riwayat gagal dimuat</p>
      <p className="mt-0.5 text-xs">{message ?? "Periksa koneksi internet, lalu coba lagi."}</p>
      <Button variant="outline" size="sm" className="mt-2" onClick={onRetry}>
        Coba lagi
      </Button>
    </div>
  );
}
