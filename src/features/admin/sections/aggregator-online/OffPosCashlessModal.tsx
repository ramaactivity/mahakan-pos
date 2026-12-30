"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import {
  Button,
  DatePicker,
  Input,
  Modal,
  NumericInput,
  Select,
  toast,
} from "@/components/ui";
import { SETTLEMENT_CHANNEL_LABEL } from "@/features/accounting/mapping/aggregatorSettlement";
import {
  formatBankAccountDisplay,
  listBankAccounts,
} from "@/features/bank-accounts";
import {
  createOffPosCashless,
  findOffPosDuplicates,
  type OffPosCashlessInput,
} from "@/features/finance/off-pos-cashless-actions";
import { formatIndonesianDate, formatIndonesianTime } from "@/lib/date";
import { formatRupiah } from "@/lib/format";
import { addDaysJakarta, todayJakarta } from "@/lib/tz";

type Channel = OffPosCashlessInput["channel"];
type Category = OffPosCashlessInput["category"];

export const OFF_POS_CHANNELS: Channel[] = [
  "edc_bca",
  "edc_bni",
  "edc_bri",
  "edc_mandiri",
  "edc_other",
  "qris",
];

/** Radix Select menolak value kosong, jadi rekening di luar daftar diberi nama. */
const OTHER_BANK = "__other__";

const CATEGORY_OPTIONS: Array<{ value: Category; label: string }> = [
  { value: "unknown", label: "Campur / tidak tahu" },
  { value: "food", label: "Makanan" },
  { value: "drink", label: "Minuman" },
];

/**
 * Sesi AE-270 — catat QRIS/EDC yang uangnya masuk bank tapi tidak ada di POS.
 *
 * Isinya dibagi tiga kelompok (transaksinya, uangnya, buktinya). Satu-satunya
 * yang berwarna adalah daftar catatan bernominal sama, karena omzet dobel
 * adalah satu-satunya kesalahan di sini yang tidak terlihat belakangan.
 */
export function OffPosCashlessModal({
  open,
  initialChannel,
  onClose,
  onSaved,
}: {
  open: boolean;
  initialChannel: Channel | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const today = todayJakarta();
  const [date, setDate] = useState(today);
  const [channel, setChannel] = useState<Channel | "">("");
  const [amount, setAmount] = useState("");
  const [bank, setBank] = useState("");
  const [category, setCategory] = useState<Category>("unknown");
  const [referenceNo, setReferenceNo] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  /* Pesan salah menempel di kolomnya; `field` null = penolakan server. */
  const [error, setError] = useState<{
    field: "channel" | "amount" | "bank" | "note" | null;
    message: string;
  } | null>(null);
  const errorOf = (field: "channel" | "amount" | "bank" | "note") =>
    error?.field === field ? error.message : undefined;

  useEffect(() => {
    if (!open) return;
    /* eslint-disable react-hooks/set-state-in-effect */
    setDate(todayJakarta());
    setChannel(initialChannel ?? "");
    setAmount("");
    setBank("");
    setCategory("unknown");
    setReferenceNo("");
    setNote("");
    setError(null);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [open, initialChannel]);

  const banksQ = useQuery({
    queryKey: ["bank-accounts", "off-pos"],
    queryFn: async () => {
      const res = await listBankAccounts();
      if (!res.ok) throw new Error(res.error.message);
      return res.data;
    },
    enabled: open,
    staleTime: 5 * 60 * 1000,
  });

  /* Dicari setelah berhenti mengetik, bukan per digit. */
  const parsedAmount = amount ? Number(amount) : 0;
  const [lookupAmount, setLookupAmount] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setLookupAmount(parsedAmount), 400);
    return () => clearTimeout(t);
  }, [parsedAmount]);

  const matchesQ = useQuery({
    queryKey: ["off-pos-duplicates", date, lookupAmount],
    queryFn: async () => {
      const res = await findOffPosDuplicates({ date, amount: lookupAmount });
      if (!res.ok) throw new Error(res.error.message);
      return res.data;
    },
    enabled: open && lookupAmount > 0,
    staleTime: 0,
  });
  const checking =
    parsedAmount > 0 && (parsedAmount !== lookupAmount || matchesQ.isFetching);
  const matches =
    parsedAmount > 0 && !checking ? (matchesQ.data ?? []) : [];

  async function onSubmit() {
    if (submitting || checking) return;
    if (!channel) {
      return setError({
        field: "channel",
        message: "Pilih dulu mesin EDC atau QRIS-nya.",
      });
    }
    if (parsedAmount < 1) {
      return setError({
        field: "amount",
        message: "Isi nominal yang masuk ke bank.",
      });
    }
    if (!bank) {
      return setError({
        field: "bank",
        message: "Pilih rekening yang menerima uangnya.",
      });
    }
    if (note.trim().length < 3) {
      return setError({
        field: "note",
        message: "Isi catatan singkat, misalnya pesanan atau nama tamunya.",
      });
    }
    setSubmitting(true);
    setError(null);
    const res = await createOffPosCashless({
      date,
      channel,
      amount: parsedAmount,
      bankAccountId: bank === OTHER_BANK ? null : bank,
      category,
      referenceNo: referenceNo.trim() || undefined,
      note: note.trim(),
      confirmedNotDuplicate: matches.length > 0,
    });
    setSubmitting(false);
    if (!res.ok) {
      setError({ field: null, message: res.error.message });
      /* Ada catatan baru yang mirip sejak daftar terakhir dimuat. */
      if (res.error.code === "POSSIBLE_DUPLICATE") void matchesQ.refetch();
      return;
    }
    const bankName =
      banksQ.data?.find((b) => b.id === bank)?.bankName ?? "bank lain-lain";
    toast.success(
      `${formatRupiah(parsedAmount)} dari ${SETTLEMENT_CHANNEL_LABEL[channel]} tercatat masuk ke ${bankName}.`,
    );
    onSaved();
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Catat penjualan di luar POS"
      description="Untuk QRIS atau EDC yang uangnya masuk bank, tapi transaksinya tidak ada di POS."
      size="xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            Batal
          </Button>
          <Button onClick={onSubmit} loading={submitting} disabled={checking}>
            {checking
              ? "Mengecek nominal…"
              : matches.length > 0
                ? "Bukan dobel, catat"
                : "Catat"}
          </Button>
        </>
      }
    >
      <div className="space-y-7">
        <div className="grid gap-3 sm:grid-cols-2">
          <DatePicker
            label="Tanggal transaksi"
            value={date}
            onChange={(v) => setDate(v ?? today)}
            minDate={addDaysJakarta(today, -30)}
            maxDate={today}
            clearable={false}
            required
            hint={
              date === today
                ? "Kalau shift masih buka, input lewat POS saja supaya menunya ikut tercatat."
                : undefined
            }
          />
          <Select
            label="Mesin / QRIS"
            placeholder="Pilih mesinnya"
            options={OFF_POS_CHANNELS.map((c) => ({
              value: c,
              label: SETTLEMENT_CHANNEL_LABEL[c],
            }))}
            value={channel}
            onValueChange={(v) => {
              setChannel(v as Channel);
              setError(null);
            }}
            error={errorOf("channel")}
            required
          />
          <div className="sm:col-span-2">
            <NumericInput
              label="Nominal yang masuk bank"
              prefix="Rp"
              value={amount}
              onChange={(v) => {
                setAmount(v);
                setError(null);
              }}
              error={errorOf("amount")}
              placeholder="0"
              required
            />
          </div>

          {matchesQ.isError && parsedAmount > 0 ? (
            <p role="alert" className="text-sm text-danger-600 sm:col-span-2">
              Gagal mengecek catatan bernominal sama. Coba ubah nominalnya atau
              muat ulang halaman.
            </p>
          ) : null}

          {matches.length > 0 ? (
            <div
              role="status"
              className="rounded-md border border-warning-500/60 bg-warning-100/50 p-3 sm:col-span-2"
            >
              <p className="flex items-start gap-2 text-sm font-semibold text-neutral-900">
                <AlertTriangle
                  className="mt-0.5 size-4 shrink-0 text-warning-700"
                  aria-hidden
                />
                Ada {matches.length} catatan dengan nominal yang sama
              </p>
              <ul className="mt-2 max-h-44 space-y-2 overflow-y-auto text-sm">
                {matches.map((m) => (
                  <li key={`${m.kind}-${m.id}`} className="leading-snug">
                    <span className="font-medium text-neutral-900">
                      {m.label}
                    </span>
                    <span className="text-neutral-700">
                      {" "}
                      · {formatIndonesianDate(m.date)}
                      {m.at ? ` ${formatIndonesianTime(m.at)}` : ""} ·{" "}
                      {m.detail}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs leading-relaxed text-neutral-700">
                Kalau salah satunya memang transaksi ini, jangan dicatat lagi.
                Metode bayar yang salah pencet dibetulkan di POS → Riwayat →
                Koreksi Transaksi, paling lambat 24 jam setelah shift ditutup.
              </p>
            </div>
          ) : null}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Select
            label="Rekening penerima"
            placeholder="Pilih rekeningnya"
            options={[
              ...(banksQ.data ?? []).map((b) => ({
                value: b.id,
                label: formatBankAccountDisplay(b),
              })),
              { value: OTHER_BANK, label: "Bank lain-lain" },
            ]}
            value={bank}
            onValueChange={(v) => {
              setBank(v);
              setError(null);
            }}
            loading={banksQ.isLoading}
            error={
              banksQ.isError ? "Daftar rekening gagal dimuat" : errorOf("bank")
            }
            hint="Ikuti mutasi bank, bukan nama mesinnya."
            required
          />
          <Select
            label="Yang terjual"
            options={CATEGORY_OPTIONS}
            value={category}
            onValueChange={(v) => setCategory(v as Category)}
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Input
            label="Catatan"
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
              setError(null);
            }}
            error={errorOf("note")}
            placeholder="Pesanan, nama tamu, atau alasannya"
            maxLength={110}
            required
          />
          <Input
            label="No. struk (kalau ada)"
            value={referenceNo}
            onChange={(e) => setReferenceNo(e.target.value)}
            maxLength={30}
          />
        </div>

        {error && error.field === null ? (
          <p role="alert" className="text-sm font-medium text-danger-600">
            {error.message}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
