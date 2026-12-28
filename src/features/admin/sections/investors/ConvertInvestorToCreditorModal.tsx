"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight } from "lucide-react";
import {
  Button,
  Combobox,
  DatePicker,
  Input,
  Modal,
  NumericInput,
  Select,
  Skeleton,
  toast,
  useConfirm,
} from "@/components/ui";
import { listInvestors } from "@/features/investors/actions";
import type { InvestorWithStats } from "@/features/investors/types";
import {
  convertInvestorToCreditor,
  isOk,
} from "@/features/creditors";
import { formatRupiah, parseRupiah } from "@/lib/format";
import { todayJakarta } from "@/lib/tz";

/**
 * Sesi AE-80 follow-up — Convert investor existing → kreditur.
 *
 * Flow:
 *  1. Owner pilih investor aktif dari Combobox.
 *  2. Preview: modal disetor, sharePct, dividend balance.
 *  3. Set pokok hutang (default = modalDisetor), bunga, period, tgl mulai,
 *     jatuh tempo opsional, alasan exit.
 *  4. Server: validate + lock + insert creditor + exit investor + post
 *     journal Dr 3101 / Cr 2150.
 *
 * Constraint UI: investor harus dividendBalance=0 + status=active +
 * modalDisetor > 0. Filtered & messaged via UI.
 */

interface ConvertInvestorToCreditorModalProps {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  /** Optional pre-selected investor (kalau dipanggil dari tombol di row). */
  initialInvestorId?: string | null;
}

const today = () => todayJakarta();

export function ConvertInvestorToCreditorModal({
  open,
  onClose,
  onSaved,
  initialInvestorId,
}: ConvertInvestorToCreditorModalProps) {
  const { confirm: askConfirm, ask: askText, dialog: confirmDialog } = useConfirm(); // AE-268
  const [investorId, setInvestorId] = useState<string | null>(null);
  const [principalText, setPrincipalText] = useState("");
  const [interestRatePct, setInterestRatePct] = useState("0");
  const [interestPeriod, setInterestPeriod] = useState<
    "monthly" | "yearly" | "flat"
  >("monthly");
  const [startDate, setStartDate] = useState(today());
  const [dueDate, setDueDate] = useState("");
  const [notes, setNotes] = useState("");
  const [exitReason, setExitReason] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const investorsQuery = useQuery({
    queryKey: ["admin", "investors", "for-convert"],
    queryFn: async () => {
      const res = await listInvestors({ status: "active", pageSize: 200 });
      if (!isOk(res)) throw new Error(res.error.message);
      return res.data.items;
    },
    enabled: open,
    staleTime: 30 * 1000,
  });

  const investors = investorsQuery.data ?? [];
  const selected: InvestorWithStats | undefined = useMemo(
    () => investors.find((i) => i.id === investorId),
    [investors, investorId],
  );

  useEffect(() => {
    if (!open) return;
    /* eslint-disable react-hooks/set-state-in-effect */
    setInvestorId(initialInvestorId ?? null);
    setPrincipalText("");
    setInterestRatePct("0");
    setInterestPeriod("monthly");
    setStartDate(today());
    setDueDate("");
    setNotes("");
    setExitReason("");
    setSubmitting(false);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [open, initialInvestorId]);

  /* Saat investor di-pick, default principal = modalDisetor. */
  useEffect(() => {
    if (!selected) return;
    /* eslint-disable react-hooks/set-state-in-effect */
    setPrincipalText(String(selected.modalDisetor));
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [selected?.id, selected?.modalDisetor]);

  const parsedPrincipal = useMemo(() => {
    try {
      return parseRupiah(principalText);
    } catch {
      return 0;
    }
  }, [principalText]);

  const investorOptions = useMemo(
    () =>
      investors
        .filter((i) => i.modalDisetor > 0)
        .map((i) => {
          const disabled = i.dividendBalance > 0;
          return {
            value: i.id,
            label: i.fullName,
            hint: disabled
              ? `Saldo bagi hasil Rp ${i.dividendBalance.toLocaleString("id-ID")} — cairkan dulu`
              : `Modal ${formatRupiah(i.modalDisetor)} · Saham ${Number(i.sharePct ?? 0).toFixed(2)}%`,
            disabled,
          };
        }),
    [investors],
  );

  const canSubmit =
    !!selected &&
    parsedPrincipal > 0 &&
    parsedPrincipal <= (selected?.modalDisetor ?? 0) &&
    exitReason.trim().length >= 5 &&
    (selected?.dividendBalance ?? 0) === 0;

  const overPrincipal =
    !!selected && parsedPrincipal > (selected?.modalDisetor ?? 0);

  async function handleSubmit() {
    if (submitting || !selected) return;
    if (parsedPrincipal <= 0) {
      toast.error("Pokok hutang harus > 0");
      return;
    }
    if (parsedPrincipal > selected.modalDisetor) {
      toast.error(
        `Pokok > modal Rp ${selected.modalDisetor.toLocaleString("id-ID")}`,
      );
      return;
    }
    if (exitReason.trim().length < 5) {
      toast.error("Tulis alasan, minimal 5 huruf");
      return;
    }
    if (
      !(await askConfirm({
        title: `Ubah ${selected.fullName} jadi kreditur?`,
        rows: [
          ["Modal investor", `Rp ${selected.modalDisetor.toLocaleString("id-ID")}`],
          ["Jadi hutang ke dia", `Rp ${parsedPrincipal.toLocaleString("id-ID")}`],
          ["Saham", `${(Number(selected.sharePct ?? 0)).toFixed(2).replace(".", ",")}% → 0%`],
        ],
        note: "Dia keluar dari daftar investor; sahamnya jadi milik perusahaan (bagiannya masuk ke pengelola saat bagi hasil). Tidak bisa dibatalkan otomatis.",
        confirmLabel: "Ubah jadi kreditur",
        tone: "danger",
      }))
    ) {
      return;
    }
    setSubmitting(true);
    const res = await convertInvestorToCreditor({
      investorId: selected.id,
      principalOverride:
        parsedPrincipal === selected.modalDisetor ? undefined : parsedPrincipal,
      interestRatePct: Number(interestRatePct) || 0,
      interestPeriod,
      startDate,
      dueDate: dueDate || null,
      notes: notes.trim() || null,
      exitReason: exitReason.trim(),
    });
    setSubmitting(false);
    if (!isOk(res)) {
      toast.error(res.error.message);
      return;
    }
    toast.success(
      `${selected.fullName} sekarang tercatat sebagai kreditur`,
    );
    onSaved();
  }

  return (
    <>
    {confirmDialog}
    <Modal
      open={open}
      onClose={onClose}
      title="Pindahkan Investor jadi Kreditur"
      description="Modal investor ini dicatat ulang sebagai pinjaman yang harus dikembalikan usaha."
      size="2xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            Batal
          </Button>
          <Button
            onClick={handleSubmit}
            loading={submitting}
            disabled={!canSubmit}
          >
            Pindahkan Sekarang
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {/* Investor picker */}
        {investorsQuery.isLoading ? (
          <Skeleton className="h-10 w-full" />
        ) : (
          <Combobox
            label="Pilih Investor"
            options={investorOptions}
            value={investorId}
            onChange={setInvestorId}
            placeholder="— pilih investor aktif —"
            searchPlaceholder="Cari nama..."
            emptyText="Tidak ada investor aktif dengan modal > 0"
            required
          />
        )}

        {/* Preview selected investor state */}
        {selected ? (
          <div className="rounded-md border border-neutral-200 bg-neutral-50 p-3 text-xs">
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
              <div>
                <p className="uppercase tracking-wide text-neutral-500">
                  Modal Disetor
                </p>
                <p className="font-mono font-semibold text-neutral-900">
                  {formatRupiah(selected.modalDisetor)}
                </p>
              </div>
              <div>
                <p className="uppercase tracking-wide text-neutral-500">
                  % Saham
                </p>
                <p className="font-mono font-semibold text-neutral-900">
                  {Number(selected.sharePct ?? 0).toFixed(2)}%
                </p>
              </div>
              <div>
                <p className="uppercase tracking-wide text-neutral-500">
                  Saldo Bagi Hasil
                </p>
                <p
                  className={
                    selected.dividendBalance > 0
                      ? "font-mono font-semibold text-danger-600"
                      : "font-mono font-semibold text-mahakan-green-700"
                  }
                >
                  {formatRupiah(selected.dividendBalance)}
                </p>
              </div>
              <div>
                <p className="uppercase tracking-wide text-neutral-500">
                  Status
                </p>
                <p className="font-semibold text-neutral-900">
                  {{ active: "Aktif", inactive: "Nonaktif", exited: "Keluar" }[selected.status]}
                </p>
              </div>
            </div>
            {selected.dividendBalance > 0 ? (
              <div className="mt-2 flex items-start gap-2 rounded-md border border-danger-500/40 bg-danger-100 p-2 text-[11px] text-danger-600">
                <AlertTriangle className="mt-0.5 size-3 shrink-0" />
                <p>
                  Investor masih punya saldo bagi hasil{" "}
                  <b>{formatRupiah(selected.dividendBalance)}</b>. Cairkan dulu
                  di tab Saldo &amp; Pencairan sebelum dipindahkan.
                </p>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="border-t border-neutral-200 pt-3" />

        {/* Pokok hutang */}
        <div className="grid gap-3 md:grid-cols-2">
          <NumericInput
            label="Pokok Hutang Kreditur"
            prefix="Rp"
            value={principalText}
            onChange={setPrincipalText}
            placeholder="sama dengan modal disetor"
            hint={
              selected
                ? `Maksimal sebesar modal investor, ${formatRupiah(selected.modalDisetor)}`
                : "Pilih investor dulu"
            }
            error={overPrincipal ? "Pokok hutang melebihi modal investor" : undefined}
            disabled={!selected}
            required
          />
          <NumericInput
            label="Bunga"
            value={interestRatePct}
            onChange={setInterestRatePct}
            allowDecimal
            maxLength={6}
            trailingSlot={<span className="text-sm text-neutral-500">%</span>}
            hint="Isi 0 kalau tidak ada perjanjian bunga"
          />
          <Select
            label="Period Bunga"
            options={[
              { value: "monthly", label: "Bulanan" },
              { value: "yearly", label: "Tahunan" },
              { value: "flat", label: "Flat (sekali)" },
            ]}
            value={interestPeriod}
            onValueChange={(v) =>
              setInterestPeriod(v as "monthly" | "yearly" | "flat")
            }
          />
          <DatePicker
            label="Tanggal Mulai"
            value={startDate}
            onChange={(v) => setStartDate(v ?? today())}
            clearable={false}
            required
          />
          <DatePicker
            label="Jatuh Tempo (opsional)"
            value={dueDate || null}
            onChange={(v) => setDueDate(v ?? "")}
            clearable
          />
        </div>

        <Input
          label="Alasan"
          value={exitReason}
          onChange={(e) => setExitReason(e.target.value)}
          placeholder="mis. investor minta modalnya dikembalikan bertahap"
          maxLength={500}
          hint="Minimal 5 huruf — disimpan di riwayat investor"
          required
        />

        <Input
          label="Catatan Kreditur (opsional)"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          maxLength={1000}
        />

        {/* Journal preview */}
        {selected && parsedPrincipal > 0 && !overPrincipal ? (
          <div className="rounded-md border border-mahakan-green-300 bg-mahakan-green-50 p-3 text-xs">
            <p className="mb-2 flex items-center gap-2 font-semibold text-mahakan-green-700">
              <ArrowRight className="size-3" /> Yang tercatat di pembukuan
            </p>
            <p className="text-[11px] text-neutral-800">
              Modal investor berkurang {formatRupiah(parsedPrincipal)} dan
              hutang ke kreditur bertambah {formatRupiah(parsedPrincipal)}.
              Tidak ada uang yang keluar atau masuk sekarang.
            </p>
          </div>
        ) : null}

        {selected && Number(selected.sharePct ?? 0) > 0 ? (
          <div className="flex items-start gap-2 rounded-md border border-warning-300 bg-warning-50 p-2 text-[11px] text-warning-800">
            <AlertTriangle className="mt-0.5 size-3 shrink-0" />
            <p>
              Saham <b>{Number(selected.sharePct ?? 0).toFixed(2)}%</b> milik{" "}
              {selected.fullName} akan jadi milik usaha — bagian bagi hasilnya
              masuk ke pengelola mulai perhitungan berikutnya. Kalau saham ini
              mau tetap di tangan investor, pindahkan dulu ke investor lain
              lewat tab Mutasi Saham.
            </p>
          </div>
        ) : null}
      </div>
    </Modal>
    </>
  );
}
