"use client";

import { useMemo, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardPaste, Copy, Lock } from "lucide-react";
import {
  Badge,
  Button,
  DatePicker,
  Input,
  Modal,
  NumericInput,
  ResponsiveTable,
  Skeleton,
  toast,
  useConfirm,
} from "@/components/ui";
import {
  bulkSetClosingBagiHasil,
  listInvestorClosings,
  processInvestorClosing,
  saveInvestorClosing,
} from "@/features/investor-closing/actions";
import {
  debtAmount,
  matchPastedBagiHasil,
  saldoAkhir,
  type PasteMatch,
} from "@/features/investor-closing/closing-pure";
import type { ClosingDecision, InvestorClosingRow } from "@/features/investor-closing/types";
import { isOk } from "@/features/investors";
import { formatRupiah } from "@/lib/format";
import { todayJakarta } from "@/lib/tz";
import { cn } from "@/lib/utils";

/**
 * Sesi AE-268 — penutupan Mahakan. Investor saja (kreditur & pengelola
 * tidak ikut). Saldo akhir = modal + bagi hasil yang sudah didapat; tiap
 * investor memilih diikhlaskan atau jadi hutang.
 */

const DECISION: Record<ClosingDecision, { label: string; variant: "neutral" | "success" | "warning" | "info" }> = {
  pending: { label: "Belum ditanya", variant: "neutral" },
  ikhlas: { label: "Diikhlaskan", variant: "success" },
  hutang: { label: "Jadi hutang", variant: "warning" },
  owner: { label: "Uang owner", variant: "info" },
};

type Filter = "all" | ClosingDecision | "processed";
const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: "all", label: "Semua" },
  { key: "pending", label: "Belum ditanya" },
  { key: "ikhlas", label: "Diikhlaskan" },
  { key: "hutang", label: "Jadi hutang" },
  { key: "processed", label: "Sudah diproses" },
];

function firstName(full: string): string {
  return full.trim().split(/\s+/)[0] ?? full;
}

function buildMessage(r: Pick<InvestorClosingRow, "fullName" | "modal" | "bagiHasil">): string {
  const total = saldoAkhir(r.modal, r.bagiHasil);
  return [
    `Halo Kak ${firstName(r.fullName)},`,
    "",
    "Mahakan Coffee akan berhenti beroperasi dalam waktu dekat. Sebelum tutup, ini rangkuman investasi Kakak:",
    `• Modal awal: ${formatRupiah(r.modal)}`,
    `• Bagi hasil sampai akhir 2024: ${formatRupiah(r.bagiHasil)}`,
    `• Total: ${formatRupiah(total)}`,
    "",
    "Tahun 2025 dan 2026 tidak ada bagi hasil karena Mahakan merugi lalu fokus pembenahan.",
    "",
    "Ada dua pilihan: diikhlaskan, atau dijadikan hutang yang akan kami cicil. Kakak pilih yang mana?",
  ].join("\n");
}

export function ClosingTab({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<Filter>("all");
  const [editing, setEditing] = useState<InvestorClosingRow | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);

  const q = useQuery({
    queryKey: ["investor-closings"],
    queryFn: async () => {
      const res = await listInvestorClosings();
      if (!isOk(res)) throw new Error(res.error.message);
      return res.data;
    },
    staleTime: 30 * 1000,
    placeholderData: keepPreviousData,
  });
  const rows = useMemo(() => q.data ?? [], [q.data]);

  const summary = useMemo(() => {
    const offered = rows.filter((r) => r.decision !== "owner");
    const by = (d: ClosingDecision) => offered.filter((r) => r.decision === d);
    const ikhlas = by("ikhlas");
    const hutang = by("hutang");
    return {
      count: offered.length,
      total: offered.reduce((s, r) => s + r.saldoAkhir, 0),
      ikhlasN: ikhlas.length,
      ikhlasRp: ikhlas.reduce((s, r) => s + r.saldoAkhir, 0),
      hutangN: hutang.length,
      hutangRp: hutang.reduce((s, r) => s + r.debt, 0),
      pendingN: by("pending").length,
      processedN: offered.filter((r) => r.processedAt).length,
    };
  }, [rows]);

  const shown = rows.filter((r) =>
    filter === "all" ? true : filter === "processed" ? r.processedAt !== null : r.decision === filter && !r.processedAt,
  );

  async function copyMessage(r: InvestorClosingRow) {
    try {
      await navigator.clipboard.writeText(buildMessage(r));
      toast.success(`Pesan untuk ${r.fullName} disalin — tempel di WhatsApp`);
    } catch {
      toast.error("Browser menolak menyalin. Buka Atur lalu salin manual dari pratinjau.");
    }
  }

  function refresh() {
    void qc.invalidateQueries({ queryKey: ["investor-closings"] });
  }

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-neutral-900">Penutupan Mahakan</h2>
        <p className="mt-1 max-w-3xl text-sm text-neutral-600">
          Saldo akhir tiap investor = modal awal + bagi hasil sampai akhir 2024 (tahun 2025 dan 2026 tidak ada
          bagi hasil). Isi bagi hasilnya, tanyakan ke
          investor lewat <strong>Salin pesan</strong>, lalu catat pilihannya: diikhlaskan atau jadi hutang. Setelah
          diproses, investor keluar dan yang memilih hutang masuk ke tab Hutang Kreditur untuk dicicil.
        </p>
      </div>

      <dl className="grid grid-cols-2 overflow-hidden rounded-xl border border-neutral-200 bg-white lg:grid-cols-4">
        {[
          { label: "Total saldo akhir", value: formatRupiah(summary.total), note: `${summary.count} investor, tanpa uang owner` },
          { label: "Diikhlaskan", value: formatRupiah(summary.ikhlasRp), note: `${summary.ikhlasN} orang` },
          { label: "Jadi hutang", value: formatRupiah(summary.hutangRp), note: `${summary.hutangN} orang`, tone: summary.hutangRp > 0 ? "text-warning-700" : undefined },
          { label: "Belum ditanya", value: `${summary.pendingN} orang`, note: `${summary.processedN} sudah diproses` },
        ].map((f, i) => (
          <div
            key={f.label}
            className={cn(
              "px-4 py-3",
              i % 2 === 1 && "border-l border-neutral-200",
              i >= 2 && "border-t border-neutral-200 lg:border-t-0",
              i === 2 && "lg:border-l",
            )}
          >
            <dt className="text-xs text-neutral-500">{f.label}</dt>
            <dd className={cn("mt-0.5 text-lg font-semibold tabular-nums text-neutral-900", f.tone)}>{f.value}</dd>
            <dd className="text-[11px] text-neutral-500">{f.note}</dd>
          </div>
        ))}
      </dl>

      <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="-mx-1 flex min-w-0 gap-1 overflow-x-auto px-1">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            onClick={() => setFilter(f.key)}
            className={cn(
              "min-h-9 shrink-0 whitespace-nowrap rounded-full border px-3 text-xs font-medium transition-colors",
              filter === f.key
                ? "border-mahakan-green-700 bg-mahakan-green-700 text-white"
                : "border-neutral-300 bg-white text-neutral-700 hover:border-mahakan-green-700",
            )}
          >
            {f.label}
          </button>
        ))}
      </div>
      {canManage ? (
        <Button variant="outline" size="sm" className="whitespace-nowrap" onClick={() => setPasteOpen(true)}>
          <ClipboardPaste className="size-4" aria-hidden /> Tempel dari spreadsheet
        </Button>
      ) : null}
      </div>

      {q.isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : q.isError ? (
        <div className="rounded-xl border border-danger-300 bg-danger-50 p-4 text-sm text-danger-700">
          <p className="font-medium">Data penutupan gagal dimuat</p>
          <p className="mt-0.5 text-xs">{q.error instanceof Error ? q.error.message : "Periksa koneksi, lalu coba lagi."}</p>
          <Button variant="outline" size="sm" className="mt-2" onClick={() => void q.refetch()}>
            Coba lagi
          </Button>
        </div>
      ) : (
        <ResponsiveTable
          rows={shown}
          rowKey={(r) => r.investorId}
          emptyState={
            <div className="rounded-xl border border-dashed border-neutral-300 bg-white px-4 py-6 text-center text-sm text-neutral-600">
              Tidak ada investor di filter ini.
            </div>
          }
          columns={[
            {
              key: "name",
              label: "Investor",
              primary: true,
              render: (r) => (
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  <span className="font-medium text-neutral-900">{r.fullName}</span>
                  {r.processedAt ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-normal text-neutral-500">
                      <Lock className="size-3" aria-hidden /> Sudah diproses
                    </span>
                  ) : null}
                </span>
              ),
            },
            { key: "modal", label: "Modal awal", align: "right", className: "whitespace-nowrap tabular-nums", render: (r) => formatRupiah(r.modal) },
            {
              key: "bh",
              label: "Bagi hasil s.d. 2024",
              align: "right",
              className: "whitespace-nowrap tabular-nums",
              render: (r) => (r.bagiHasil > 0 ? formatRupiah(r.bagiHasil) : <span className="text-neutral-400">—</span>),
            },
            {
              key: "saldo",
              label: "Saldo akhir",
              align: "right",
              className: "whitespace-nowrap tabular-nums font-semibold text-neutral-900",
              render: (r) => formatRupiah(r.saldoAkhir),
            },
            {
              key: "decision",
              label: "Keputusan",
              render: (r) => (
                <span className="inline-flex flex-col items-start gap-0.5">
                  <Badge variant={DECISION[r.decision].variant}>{DECISION[r.decision].label}</Badge>
                  {r.decision === "hutang" && r.debt !== r.saldoAkhir ? (
                    <span className="text-[11px] text-neutral-500">Hutang {formatRupiah(r.debt)}</span>
                  ) : null}
                </span>
              ),
            },
          ]}
          rowActions={(r) => (
            <div className="flex justify-end gap-1">
              {r.decision !== "owner" && !r.processedAt ? (
                <Button variant="ghost" size="sm" className="whitespace-nowrap" onClick={() => void copyMessage(r)} title="Salin pesan untuk WhatsApp">
                  <Copy className="size-3.5" aria-hidden /> Salin pesan
                </Button>
              ) : null}
              <Button variant={r.processedAt ? "ghost" : "outline"} size="sm" onClick={() => setEditing(r)}>
                {r.processedAt ? "Lihat" : canManage ? "Atur" : "Lihat"}
              </Button>
            </div>
          )}
        />
      )}

      {pasteOpen ? (
        <PasteModal
          rows={rows}
          onClose={() => setPasteOpen(false)}
          onSaved={() => {
            refresh();
            setPasteOpen(false);
          }}
        />
      ) : null}

      {editing ? (
        <ClosingModal
          key={editing.investorId}
          row={editing}
          canManage={canManage}
          onClose={() => setEditing(null)}
          onSaved={() => {
            refresh();
            void qc.invalidateQueries({ queryKey: ["investors"], refetchType: "all" });
            void qc.invalidateQueries({ queryKey: ["investors-total"], refetchType: "all" });
            void qc.invalidateQueries({ queryKey: ["admin", "creditors"] });
            void qc.invalidateQueries({ queryKey: ["admin", "creditor-summary"] });
          }}
        />
      ) : null}
    </div>
  );
}

function ClosingModal({
  row,
  canManage,
  onClose,
  onSaved,
}: {
  row: InvestorClosingRow;
  canManage: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { confirm, dialog } = useConfirm();
  const locked = row.processedAt !== null || !canManage;
  const [bagiHasil, setBagiHasil] = useState(row.bagiHasil > 0 ? String(row.bagiHasil) : "");
  const [decision, setDecision] = useState<ClosingDecision>(row.decision);
  const [debt, setDebt] = useState(row.debtOverride != null ? String(row.debtOverride) : "");
  const [notes, setNotes] = useState(row.notes ?? "");
  const [entryDate, setEntryDate] = useState(todayJakarta());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const bh = bagiHasil ? Number(bagiHasil) : 0;
  const total = saldoAkhir(row.modal, bh);
  const debtOverride = decision === "hutang" && debt !== "" ? Number(debt) : null;
  const finalDebt = debtAmount(row.modal, bh, debtOverride);

  async function save(): Promise<boolean> {
    setErr(null);
    const res = await saveInvestorClosing({
      investorId: row.investorId,
      bagiHasil: bh,
      decision,
      debtOverride,
      notes: notes.trim() || null,
    });
    if (!isOk(res)) {
      setErr(res.error.message);
      return false;
    }
    return true;
  }

  async function onSave() {
    if (busy) return;
    setBusy(true);
    const okSave = await save();
    setBusy(false);
    if (!okSave) return;
    toast.success(`Penutupan ${row.fullName} disimpan`);
    onSaved();
    onClose();
  }

  async function onProcess() {
    if (busy) return;
    const yes = await confirm({
      title: `Proses penutupan ${row.fullName}?`,
      rows: [
        ["Modal awal", formatRupiah(row.modal)],
        ["Bagi hasil s.d. 2024", formatRupiah(bh)],
        ["Keputusan", DECISION[decision].label],
        ...(decision === "hutang" ? ([["Masuk daftar kreditur", formatRupiah(finalDebt)]] as [string, string][]) : []),
        ["Tanggal", entryDate],
      ],
      note:
        decision === "ikhlas"
          ? "Investor ditandai keluar, modalnya ditutup di pembukuan. Tidak ada uang yang keluar. Tidak bisa diubah dari layar ini."
          : "Investor ditandai keluar dan dibuat kreditur baru sebesar nominal di atas, siap dicicil di tab Hutang Kreditur. Tidak bisa diubah dari layar ini.",
      confirmLabel: "Proses",
      tone: "danger",
    });
    if (!yes) return;
    setBusy(true);
    const okSave = await save();
    if (!okSave) {
      setBusy(false);
      return;
    }
    const res = await processInvestorClosing({ investorId: row.investorId, entryDate });
    setBusy(false);
    if (!isOk(res)) {
      setErr(res.error.message);
      return;
    }
    toast.success(
      decision === "ikhlas"
        ? `${row.fullName} diproses — modal diikhlaskan`
        : `${row.fullName} diproses — masuk daftar kreditur ${formatRupiah(finalDebt)}`,
    );
    onSaved();
    onClose();
  }

  const canProcess = !locked && (decision === "ikhlas" || decision === "hutang");

  return (
    <Modal
      open
      onClose={onClose}
      title={`Penutupan — ${row.fullName}`}
      description={row.processedAt ? "Sudah diproses; angka dikunci." : "Isi bagi hasil dan catat pilihan investor."}
      size="md"
      footer={
        <>
          {err ? (
            <p role="alert" className="mr-auto max-w-sm text-sm font-medium text-danger-700">
              {err}
            </p>
          ) : null}
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {locked ? "Tutup" : "Batal"}
          </Button>
          {!locked ? (
            <Button variant="outline" onClick={() => void onSave()} loading={busy && !canProcess}>
              Simpan
            </Button>
          ) : null}
          {canProcess ? (
            <Button onClick={() => void onProcess()} loading={busy}>
              Proses
            </Button>
          ) : null}
        </>
      }
    >
      <div className="space-y-4">
        <dl className="grid grid-cols-3 gap-2 rounded-lg border border-neutral-200 bg-neutral-50 p-3 text-sm">
          <div>
            <dt className="text-xs text-neutral-500">Modal awal</dt>
            <dd className="font-semibold tabular-nums">{formatRupiah(row.modal)}</dd>
          </div>
          <div>
            <dt className="text-xs text-neutral-500">Bagi hasil s.d. 2024</dt>
            <dd className="font-semibold tabular-nums">{formatRupiah(bh)}</dd>
          </div>
          <div>
            <dt className="text-xs text-neutral-500">Saldo akhir</dt>
            <dd className="font-semibold tabular-nums text-mahakan-green-700">{formatRupiah(total)}</dd>
          </div>
        </dl>

        <NumericInput
          label="Bagi hasil sampai akhir 2024"
          prefix="Rp"
          value={bagiHasil}
          onChange={setBagiHasil}
          placeholder="0"
          disabled={locked}
          hint="Dari data akhir 2024 (2025–2026 tidak ada bagi hasil). Isi yang belum dibayar tunai; yang sudah pernah ditransfer jangan dimasukkan, supaya tidak terbayar dua kali."
        />

        <fieldset disabled={locked}>
          <legend className="mb-1.5 text-sm font-medium text-neutral-900">Pilihan investor</legend>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(DECISION) as ClosingDecision[]).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDecision(d)}
                aria-pressed={decision === d}
                className={cn(
                  "min-h-10 rounded-full border px-4 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60",
                  decision === d
                    ? "border-mahakan-green-700 bg-mahakan-green-700 text-white"
                    : "border-neutral-300 bg-white text-neutral-700 hover:border-mahakan-green-700",
                )}
              >
                {DECISION[d].label}
              </button>
            ))}
          </div>
        </fieldset>

        {decision === "hutang" ? (
          <NumericInput
            label="Nominal hutang"
            prefix="Rp"
            value={debt}
            onChange={setDebt}
            placeholder={total.toLocaleString("id-ID")}
            disabled={locked}
            hint={`Kosongkan untuk memakai saldo akhir (${formatRupiah(total)}). Isi angka lain kalau ada kesepakatan berbeda.`}
          />
        ) : null}

        <Input
          label="Catatan (opsional)"
          value={notes}
          onChange={(e) => setNotes(e.target.value.slice(0, 500))}
          placeholder="mis. dihubungi via WA 2 Des, setuju dicicil"
          disabled={locked}
        />

        {canProcess ? (
          <DatePicker
            label="Tanggal penutupan (untuk pembukuan)"
            value={entryDate}
            onChange={(v) => setEntryDate(v ?? todayJakarta())}
            maxDate={todayJakarta()}
          />
        ) : null}

        {!row.processedAt && decision !== "owner" ? (
          <div>
            <p className="mb-1 text-sm font-medium text-neutral-900">Pratinjau pesan WhatsApp</p>
            <pre className="whitespace-pre-wrap rounded-lg border border-neutral-200 bg-white p-3 font-sans text-xs text-neutral-700">
              {buildMessage({ fullName: row.fullName, modal: row.modal, bagiHasil: bh })}
            </pre>
          </div>
        ) : null}
      </div>
      {dialog}
    </Modal>
  );
}

const PASTE_STATUS: Record<PasteMatch["status"], string> = {
  matched: "",
  not_found: "Nama tidak ditemukan",
  ambiguous: "Nama dipakai lebih dari satu investor — isi lewat Atur",
  no_amount: "Nominal tidak terbaca",
};

/** Sesi AE-268 — isi bagi hasil banyak investor sekaligus dari Sheets. */
function PasteModal({
  rows,
  onClose,
  onSaved,
}: {
  rows: InvestorClosingRow[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const open = rows.filter((r) => !r.processedAt && r.decision !== "owner");
  const byId = new Map(rows.map((r) => [r.investorId, r]));
  const matches = useMemo(
    () => (text.trim() ? matchPastedBagiHasil(text, open.map((r) => ({ investorId: r.investorId, fullName: r.fullName }))) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [text, rows],
  );
  const good = matches.filter((m) => m.status === "matched");
  const dupIds = good.map((m) => m.investorId).filter((id, i, a) => a.indexOf(id) !== i);
  const bad = matches.filter((m) => m.status !== "matched");

  async function save() {
    if (busy || good.length === 0) return;
    if (dupIds.length > 0) {
      setErr("Ada nama yang muncul dua kali di tempelan. Hapus salah satu dulu.");
      return;
    }
    setBusy(true);
    setErr(null);
    const res = await bulkSetClosingBagiHasil(good.map((m) => ({ investorId: m.investorId as string, bagiHasil: m.amount })));
    setBusy(false);
    if (!isOk(res)) {
      setErr(res.error.message);
      return;
    }
    toast.success(
      `Bagi hasil ${res.data.updated} investor disimpan${res.data.skippedProcessed ? `, ${res.data.skippedProcessed} dilewati karena sudah diproses` : ""}`,
    );
    onSaved();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Tempel bagi hasil dari spreadsheet"
      description="Salin dua kolom dari data akhir 2024 — Nama dan Bagi hasil — lalu tempel di sini."
      size="lg"
      footer={
        <>
          {err ? (
            <p role="alert" className="mr-auto max-w-sm text-sm font-medium text-danger-700">
              {err}
            </p>
          ) : null}
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Batal
          </Button>
          <Button onClick={() => void save()} loading={busy} disabled={good.length === 0}>
            Simpan {good.length > 0 ? `${good.length} bagi hasil` : ""}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-neutral-900">Tempel di sini</span>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={6}
            placeholder={"Aina Noor Ade Faradilla\t150000\nDevi Damayanti\t75000"}
            className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-sans text-sm text-neutral-900 placeholder:text-neutral-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mahakan-green-500/40"
          />
          <span className="mt-1 block text-xs text-neutral-500">
            Nama dicocokkan persis dengan daftar investor (huruf besar-kecil dan tanda baca diabaikan). Nama yang
            tidak cocok tidak ditebak — isi lewat tombol Atur. Keputusan investor tidak berubah.
          </span>
        </label>

        {matches.length > 0 ? (
          <div className="overflow-hidden rounded-lg border border-neutral-200">
            <p className="border-b border-neutral-200 bg-neutral-50 px-3 py-2 text-xs text-neutral-600">
              {good.length} cocok{bad.length > 0 ? ` · ${bad.length} perlu dicek` : ""}
            </p>
            <ul className="max-h-72 divide-y divide-neutral-100 overflow-y-auto text-sm">
              {matches.map((m) => {
                const cur = m.investorId ? byId.get(m.investorId) : undefined;
                return (
                  <li key={m.line} className="flex items-start justify-between gap-3 px-3 py-2">
                    <span className="min-w-0">
                      <span className={cn("block truncate", m.status === "matched" ? "text-neutral-900" : "text-neutral-500")}>
                        {cur?.fullName ?? m.name}
                      </span>
                      {m.status !== "matched" ? (
                        <span className="block text-xs font-medium text-danger-700">{PASTE_STATUS[m.status]}</span>
                      ) : cur && cur.bagiHasil > 0 && cur.bagiHasil !== m.amount ? (
                        <span className="block text-xs text-warning-700">Menggantikan {formatRupiah(cur.bagiHasil)}</span>
                      ) : null}
                    </span>
                    <span className="shrink-0 whitespace-nowrap tabular-nums font-medium">
                      {m.status === "no_amount" ? "—" : formatRupiah(m.amount)}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
