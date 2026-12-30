"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import {
  Button,
  Card,
  CardContent,
  Skeleton,
  toast,
} from "@/components/ui";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { deleteIncome, isOk, type Income } from "@/features/cash";
import {
  listOffPosCashless,
  type OffPosCashlessInput,
} from "@/features/finance/off-pos-cashless-actions";
import { formatIndonesianDate } from "@/lib/date";
import { formatRupiah } from "@/lib/format";
import { IncomeFormModal } from "../cash/IncomeFormModal";
import { OffPosCashlessModal } from "./OffPosCashlessModal";

type Channel = OffPosCashlessInput["channel"];

/** Dipakai kartu ini dan angka ringkasan di atasnya; kuncinya sama. */
export function useOffPosCashless(range: { from: string; to: string }) {
  return useQuery({
    queryKey: ["admin", "aggregator-online", "off-pos", range.from, range.to],
    queryFn: async () => {
      const res = await listOffPosCashless(range);
      if (!res.ok) throw new Error(res.error.message);
      return res.data;
    },
    staleTime: 30 * 1000,
  });
}

/** Sesi AE-270 — daftar QRIS/EDC di luar POS. `channel` null = semua. */
export function OffPosCashlessCard({
  range,
  channel,
}: {
  range: { from: string; to: string };
  channel: Channel | null;
}) {
  const queryClient = useQueryClient();
  const listQ = useOffPosCashless(range);
  const { confirm, dialog } = useConfirm();
  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Income | null>(null);

  const rows = (listQ.data ?? []).filter(
    (r) => !channel || r.income.cashlessChannel === channel,
  );
  const total = rows.reduce((s, r) => s + r.income.amount, 0);

  function refresh() {
    void queryClient.invalidateQueries({
      queryKey: ["admin", "aggregator-online", "off-pos"],
    });
  }

  async function onDelete(income: Income) {
    const yes = await confirm({
      title: "Hapus catatan ini?",
      rows: [
        ["Tanggal", formatIndonesianDate(income.incomeDate)],
        ["Nominal", formatRupiah(income.amount)],
        ["Keterangan", income.description],
      ],
      note: "Jurnalnya ikut dibatalkan, jadi saldo bank dan pendapatan turun sebesar nominal ini.",
      confirmLabel: "Hapus",
      tone: "danger",
    });
    if (!yes) return;
    const res = await deleteIncome(income.id);
    if (!isOk(res)) {
      toast.error(res.error.message);
      return;
    }
    toast.success(`Catatan ${formatRupiah(income.amount)} dihapus.`);
    refresh();
  }

  return (
    <Card className="p-0">
      <CardContent className="p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <div className="min-w-0 flex-1 basis-60">
            <h2 className="text-sm font-semibold text-neutral-900">
              Di luar POS
              {rows.length > 0 ? (
                <span className="ml-2 tabular-nums">{formatRupiah(total)}</span>
              ) : null}
            </h2>
            <p className="mt-0.5 text-xs leading-relaxed text-neutral-600">
              QRIS atau EDC yang masuk bank tapi tidak diinput kasir. Belum
              termasuk di angka Gross dan Net.
            </p>
          </div>
          <Button size="sm" variant="outline" onClick={() => setCreateOpen(true)}>
            <Plus className="size-4" aria-hidden /> Catat di luar POS
          </Button>
        </div>

        {listQ.isLoading ? (
          <div className="px-4 pb-4 sm:px-6">
            <Skeleton className="h-10 w-full" />
          </div>
        ) : listQ.isError ? (
          <p role="alert" className="px-4 pb-4 sm:px-6 text-sm text-danger-600">
            Daftarnya gagal dimuat: {listQ.error.message}
          </p>
        ) : rows.length > 0 ? (
          <ul className="divide-y divide-neutral-100 border-t border-neutral-200">
            {rows.map(({ income, bankLabel, categoryLabel, createdByName }) => (
              <li
                key={income.id}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2.5 sm:px-6"
              >
                <div className="min-w-0 flex-1 basis-60">
                  <p className="text-sm text-neutral-900">
                    {income.description}
                  </p>
                  <p className="text-xs text-neutral-600">
                    {formatIndonesianDate(income.incomeDate)} · masuk ke{" "}
                    {bankLabel} · {categoryLabel}
                    {createdByName ? ` · dicatat ${createdByName}` : ""}
                  </p>
                </div>
                <div className="flex w-full items-center gap-1 sm:w-auto">
                  <span className="mr-auto text-sm font-semibold tabular-nums text-neutral-900 sm:mr-2">
                    {formatRupiah(income.amount)}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setEditTarget(income)}
                    aria-label={`Ubah ${income.description}`}
                  >
                    <Pencil className="size-4" aria-hidden />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-danger-600"
                    onClick={() => void onDelete(income)}
                    aria-label={`Hapus ${income.description}`}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </CardContent>

      <OffPosCashlessModal
        open={createOpen}
        initialChannel={channel}
        onClose={() => setCreateOpen(false)}
        onSaved={() => {
          setCreateOpen(false);
          refresh();
        }}
      />
      <IncomeFormModal
        open={editTarget !== null}
        createdBy=""
        edit={editTarget}
        onClose={() => setEditTarget(null)}
        onSaved={() => {
          setEditTarget(null);
          refresh();
        }}
      />
      {dialog}
    </Card>
  );
}
