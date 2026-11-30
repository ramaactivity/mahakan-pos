"use client";

import { useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRightLeft,
  Banknote,
  HandCoins,
  Link2,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
  UserRound,
  Wallet,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  EmptyCard,
  Input,
  Modal,
  ResponsiveTable,
  Skeleton,
  toast,
  useConfirm,
} from "@/components/ui";
import {
  deleteCreditor,
  fetchCreditors,
  fetchCreditorSummary,
  fetchRepayments,
  isOk,
  reverseRepayment,
  type Creditor,
  type CreditorListRow,
  type CreditorRepaymentListRow,
} from "@/features/creditors";
import { formatRupiah } from "@/lib/format";
import { cn } from "@/lib/utils";
import { todayJakarta } from "@/lib/tz";
import { ConvertInvestorToCreditorModal } from "./ConvertInvestorToCreditorModal";
import { CreditorFormModal } from "./CreditorFormModal";
import { CreditorImportWizard } from "./CreditorImportWizard";
import { CreditorRepaymentModal } from "./CreditorRepaymentModal";
import { HolderProfile } from "./HolderProfile";
import { INTEREST_PERIOD_LABEL } from "./labels";
import { PartyDocsButton, PartyDocsModal } from "./PartyDocsModal";
import { countPartyDocuments, isOk as isDocOk } from "@/features/party-documents";

interface CreditorsTabProps {
  canManage: boolean;
  /** Sesi AE-264 — owner: tombol Dokumen (kontrak, KTP) per kreditur. */
  canDocs?: boolean;
}

export function CreditorsTab({ canManage, canDocs = false }: CreditorsTabProps) {
  const queryClient = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const [docsFor, setDocsFor] = useState<{ id: string; fullName: string } | null>(null);
  const docCounts = useQuery({
    queryKey: ["party-doc-counts", "creditor"],
    queryFn: async () => {
      const res = await countPartyDocuments("creditor");
      if (!isDocOk(res)) throw new Error(res.error.message);
      return res.data;
    },
    enabled: canDocs,
    staleTime: 60 * 1000,
  });
  const showActions = canManage || canDocs;
  /* Sesi AE-184 — default "all" supaya kreditur yang sudah lunas ikut
   * kelihatan sejak halaman dibuka. Dengan default "active", riwayat
   * pelunasan seolah hilang padahal cuma tersaring. */
  const [statusFilter, setStatusFilter] = useState<
    "active" | "settled" | "defaulted" | "all"
  >("all");
  const [formTarget, setFormTarget] = useState<Creditor | null | undefined>(
    undefined,
  );
  const [repaymentTarget, setRepaymentTarget] = useState<Creditor | null>(null);
  const [reverseTarget, setReverseTarget] =
    useState<CreditorRepaymentListRow | null>(null);
  const [reverseReason, setReverseReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [convertOpen, setConvertOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  /* Sesi AE-268 — profil per kreditur; null = daftar. */
  const [profileId, setProfileId] = useState<string | null>(null);

  const creditorsQuery = useQuery({
    queryKey: ["admin", "creditors", statusFilter],
    queryFn: async () => {
      const res = await fetchCreditors({ status: statusFilter });
      if (!isOk(res)) throw new Error(res.error.message);
      return res.data;
    },
    staleTime: 30 * 1000,
    placeholderData: keepPreviousData,
  });

  const repaymentsQuery = useQuery({
    queryKey: ["admin", "creditor-repayments"],
    queryFn: async () => {
      const res = await fetchRepayments({ limit: 100 });
      if (!isOk(res)) throw new Error(res.error.message);
      return res.data;
    },
    staleTime: 30 * 1000,
  });

  /* Sesi AE-184 follow-up — kartu ringkasan pakai query summary server-side
   * sendiri, queryKey TANPA statusFilter. Sebelumnya kartu dihitung dari
   * creditorsQuery yang sudah tersaring server (tab "Lunas" → outstanding
   * Rp 0 / "0 kreditur aktif" padahal 2150 masih ada saldo), dan Bunga YTD
   * dijumlah dari fetchRepayments({ limit: 100 }) — undercount diam-diam
   * begitu cicilan setahun lewat 100 baris. */
  const summaryQuery = useQuery({
    queryKey: ["admin", "creditor-summary"],
    queryFn: async () => {
      const res = await fetchCreditorSummary();
      if (!isOk(res)) throw new Error(res.error.message);
      return res.data;
    },
    staleTime: 30 * 1000,
  });

  function refreshAll() {
    void queryClient.invalidateQueries({
      queryKey: ["admin", "creditors"],
    });
    void queryClient.invalidateQueries({
      queryKey: ["admin", "creditor-repayments"],
    });
    void queryClient.invalidateQueries({
      queryKey: ["admin", "creditor-summary"],
    });
  }

  const creditors = creditorsQuery.data ?? [];
  const repayments = repaymentsQuery.data ?? [];
  const summary = summaryQuery.data;

  async function handleDelete(c: CreditorListRow) {
    const yes = await confirm({
      title: "Hapus kreditur?",
      rows: [["Nama", c.fullName]],
      note: "Hanya disembunyikan dari daftar — riwayat pinjaman, cicilan, dan jurnalnya tetap tersimpan.",
      confirmLabel: "Hapus",
      tone: "danger",
    });
    if (!yes) return;
    const res = await deleteCreditor(c.id);
    if (!isOk(res)) {
      toast.error(res.error.message);
      return;
    }
    toast.success(`Kreditur ${c.fullName} dihapus`);
    refreshAll();
  }

  async function handleReverseSubmit() {
    if (submitting || !reverseTarget) return;
    if (reverseReason.trim().length < 5) {
      toast.error("Tulis alasan pembatalan, minimal 5 huruf");
      return;
    }
    setSubmitting(true);
    const res = await reverseRepayment({
      id: reverseTarget.id,
      reason: reverseReason.trim(),
    });
    setSubmitting(false);
    if (!isOk(res)) {
      toast.error(res.error.message);
      return;
    }
    toast.success("Cicilan dibatalkan, sisa hutang kreditur dikembalikan");
    setReverseTarget(null);
    setReverseReason("");
    refreshAll();
  }

  const profileC = profileId ? creditors.find((c) => c.id === profileId) : undefined;
  if (profileC) {
    return (
      <>
        <HolderProfile
          kind="creditor"
          person={profileC}
          onBack={() => setProfileId(null)}
          docCount={canDocs ? docCounts.data?.[profileC.id] ?? 0 : null}
          onDocs={setDocsFor}
        />
        <PartyDocsModal
          open={docsFor !== null}
          partyType="creditor"
          party={docsFor}
          onClose={() => setDocsFor(null)}
          onChanged={() => void docCounts.refetch()}
        />
      </>
    );
  }

  return (
    <div className="space-y-4">
      {/* Stats */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <Card className="p-4">
          <div className="flex items-start gap-3">
            <HandCoins className="size-5 text-warning-700 mt-0.5" />
            <div>
              <p className="text-xs uppercase tracking-wide text-neutral-500">
                Sisa Hutang
              </p>
              <div className="text-xl font-bold text-warning-700 font-mono tabular-nums">
                {summaryQuery.isLoading ? (
                  <Skeleton className="h-7 w-32" />
                ) : summaryQuery.isError ? (
                  <span className="text-sm font-medium text-danger-600">Gagal dimuat</span>
                ) : (
                  formatRupiah(summary?.totalOutstanding ?? 0)
                )}
              </div>
              <p className="text-[11px] text-neutral-600">
                {summaryQuery.isError ? "Tekan Muat ulang" : `${summary?.activeCount ?? 0} kreditur aktif`}
              </p>
            </div>
          </div>
        </Card>
        <Card className="p-4">
          <div className="flex items-start gap-3">
            <Banknote className="size-5 text-danger-600 mt-0.5" />
            <div>
              <p className="text-xs uppercase tracking-wide text-neutral-500">
                Bunga Dibayar Tahun Ini
              </p>
              <div className="text-xl font-bold text-danger-600 font-mono tabular-nums">
                {summaryQuery.isLoading ? (
                  <Skeleton className="h-7 w-32" />
                ) : summaryQuery.isError ? (
                  <span className="text-sm font-medium text-danger-600">Gagal dimuat</span>
                ) : (
                  formatRupiah(summary?.interestYtd ?? 0)
                )}
              </div>
              <p className="text-[11px] text-neutral-600">
                Sejak 1 Januari
              </p>
            </div>
          </div>
        </Card>
        <Card className="p-4">
          <div className="flex items-start gap-3">
            <Wallet className="size-5 text-neutral-500 mt-0.5" />
            <div className="flex-1">
              <p className="text-xs uppercase tracking-wide text-neutral-500">
                Riwayat Cicilan
              </p>
              <div className="text-xl font-bold text-neutral-900 tabular-nums">
                {repaymentsQuery.isLoading ? (
                  <Skeleton className="h-7 w-12" />
                ) : repaymentsQuery.isError ? (
                  <span className="text-sm font-medium text-danger-600">Gagal dimuat</span>
                ) : (
                  `${repayments.length} transaksi`
                )}
              </div>
              <Button
                variant="ghost"
                onClick={refreshAll}
                className="mt-1 h-auto p-0 text-[11px] text-mahakan-green-700"
              >
                <RefreshCw className="size-3" /> Muat ulang
              </Button>
            </div>
          </div>
        </Card>
      </div>

      {/* Action bar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1 rounded-md border border-neutral-200 bg-white p-1">
          {(["active", "settled", "defaulted", "all"] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setStatusFilter(s)}
              className={cn(
                "rounded px-2 py-1 text-xs font-medium",
                statusFilter === s
                  ? "bg-mahakan-green-700 text-white"
                  : "text-neutral-600 hover:bg-neutral-100",
              )}
            >
              {s === "all"
                ? "Semua"
                : s === "active"
                  ? "Aktif"
                  : s === "settled"
                    ? "Lunas"
                    : "Macet"}
            </button>
          ))}
        </div>
        <div className="flex-1" />
        {canManage ? (
          <>
            <Button
              variant="ghost"
              onClick={() => setImportOpen(true)}
              title="Impor banyak kreditur sekaligus dari file CSV"
            >
              <Upload className="size-4" aria-hidden /> Impor File
            </Button>
            <Button
              variant="ghost"
              onClick={() => setConvertOpen(true)}
              title="Ubah investor yang sudah ada menjadi kreditur: modalnya dicatat sebagai pinjaman"
            >
              <ArrowRightLeft className="size-4" aria-hidden /> Pindahkan dari
              Investor
            </Button>
            <Button onClick={() => setFormTarget(null)}>
              <Plus className="size-4" aria-hidden /> Tambah Kreditur
            </Button>
          </>
        ) : null}
      </div>

      {/* Creditor list */}
      <Card>
        <CardContent className="p-0">
          {creditorsQuery.isLoading ? (
            <div className="space-y-1 p-4">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : creditorsQuery.isError ? (
            <Card className="m-4 border-danger-500/40 bg-danger-100/40 p-3 text-sm text-danger-600">
              Data kreditur gagal dimuat:{" "}
              {creditorsQuery.error instanceof Error
                ? creditorsQuery.error.message
                : String(creditorsQuery.error)}
            </Card>
          ) : creditors.length === 0 ? (
            <EmptyCard
              icon={HandCoins}
              title={
                statusFilter === "active"
                  ? "Belum ada kreditur aktif"
                  : "Belum ada kreditur untuk filter ini"
              }
              description="Kreditur adalah orang yang meminjamkan uang ke Mahakan (bukan investor). Tambahkan kalau ada pinjaman, berbunga atau tidak."
            />
          ) : (
            <ResponsiveTable
              className="p-2 pointer:p-3"
              rows={creditors}
              rowKey={(c) => c.id}
              columns={[
                {
                  key: "name",
                  label: "Kreditur",
                  primary: true,
                  render: (c) => (
                    <>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setProfileId(c.id)}
                          title="Lihat profil"
                          className="text-left font-medium text-neutral-900 underline-offset-2 hover:text-mahakan-green-700 hover:underline focus-visible:underline focus-visible:outline-none"
                        >
                          {c.fullName}
                        </button>
                        {c.convertedFromInvestorAt ? (
                          <Badge
                            variant="neutral"
                            className="gap-1 bg-mahakan-green-50 text-mahakan-green-700"
                            title={`Dipindahkan dari investor pada ${new Date(c.convertedFromInvestorAt).toLocaleDateString("id-ID")}`}
                          >
                            <ArrowRightLeft className="size-2.5" /> Mantan investor
                          </Badge>
                        ) : c.linkedInvestorId ? (
                          <Badge
                            variant="neutral"
                            className="gap-1 bg-neutral-100 text-neutral-700"
                            title="Terhubung ke data investor orang yang sama"
                          >
                            <Link2 className="size-2.5" /> Juga investor
                          </Badge>
                        ) : null}
                      </div>
                      {c.bankName ? (
                        <div className="text-[11px] font-normal text-neutral-500">
                          {c.bankName} {c.bankAccountNumber}
                        </div>
                      ) : null}
                    </>
                  ),
                },
                {
                  key: "orig",
                  label: "Pokok Awal",
                  align: "right",
                  mono: true,
                  className: "whitespace-nowrap text-xs",
                  render: (c) => formatRupiah(c.principalOriginal),
                },
                {
                  key: "out",
                  label: "Sisa Hutang",
                  align: "right",
                  mono: true,
                  className: "whitespace-nowrap text-xs font-semibold text-warning-700",
                  render: (c) => formatRupiah(c.principalOutstanding),
                },
                {
                  key: "rate",
                  label: "Bunga",
                  align: "right",
                  className: "text-xs",
                  render: (c) => (
                    <span className="whitespace-nowrap">
                      {Number(c.interestRatePct)}%{" "}
                      <span className="text-neutral-500">{INTEREST_PERIOD_LABEL[c.interestPeriod] ?? c.interestPeriod}</span>
                    </span>
                  ),
                },
                {
                  key: "due",
                  label: "Jatuh Tempo",
                  className: "text-xs",
                  render: (c) => <DueDateCell dueDate={c.dueDate} active={c.status === "active" && c.principalOutstanding > 0} />,
                },
                {
                  key: "status",
                  label: "Status",
                  render: (c) => (
                    <Badge
                      variant={
                        c.status === "active" ? "warning" : c.status === "settled" ? "success" : "danger"
                      }
                    >
                      {c.status === "active" ? "Aktif" : c.status === "settled" ? "Lunas" : "Macet"}
                    </Badge>
                  ),
                },
              ]}
              rowActions={
                showActions
                  ? (c) => (
                      <div className="flex justify-end gap-1">
                        {canDocs ? (
                          <PartyDocsButton
                            count={docCounts.data?.[c.id] ?? 0}
                            name={c.fullName}
                            onClick={() => setDocsFor({ id: c.id, fullName: c.fullName })}
                          />
                        ) : null}
                        {canManage && c.status === "active" && c.principalOutstanding > 0 ? (
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => setRepaymentTarget(c)}
                            title="Bayar cicilan"
                          >
                            Cicil
                          </Button>
                        ) : null}
                        {canManage ? (
                          <>
                            <Button size="sm" variant="ghost" onClick={() => setFormTarget(c)} title="Ubah">
                              <Pencil className="size-3" />
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => handleDelete(c)}
                              className="text-danger-600 hover:bg-danger-100"
                              title="Hapus"
                            >
                              <Trash2 className="size-3" />
                            </Button>
                          </>
                        ) : null}
                      </div>
                    )
                  : undefined
              }
            />
          )}
        </CardContent>
      </Card>

      {/* Repayment history */}
      <Card>
        <CardContent className="p-0">
          <div className="border-b border-neutral-200 px-4 py-3">
            <h3 className="text-sm font-semibold text-neutral-900">
              Riwayat Cicilan
            </h3>
          </div>
          {repaymentsQuery.isLoading ? (
            <div className="space-y-1 p-4">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : repaymentsQuery.isError ? (
            <Card className="m-4 border-danger-500/40 bg-danger-100/40 p-3 text-sm text-danger-600">
              Riwayat cicilan gagal dimuat:{" "}
              {repaymentsQuery.error instanceof Error
                ? repaymentsQuery.error.message
                : String(repaymentsQuery.error)}
            </Card>
          ) : repayments.length === 0 ? (
            <EmptyCard
              icon={Banknote}
              title="Belum ada cicilan"
              description="Tekan Cicil di baris kreditur aktif untuk mencatat pembayaran."
            />
          ) : (
            <ResponsiveTable
              className="p-2 pointer:p-3"
              rows={repayments}
              rowKey={(r) => r.id}
              columns={[
                {
                  key: "name",
                  label: "Kreditur",
                  primary: true,
                  render: (r) => (
                    <>
                      <span className="text-neutral-900">{r.creditorName}</span>
                      <div className="text-[11px] font-normal text-neutral-500">
                        {new Date(r.occurredAt).toLocaleDateString("id-ID")}
                      </div>
                    </>
                  ),
                },
                {
                  key: "principal",
                  label: "Pokok",
                  align: "right",
                  mono: true,
                  className: "text-xs",
                  render: (r) => formatRupiah(r.principalAmount),
                },
                {
                  key: "interest",
                  label: "Bunga",
                  align: "right",
                  mono: true,
                  className: "text-xs text-danger-600",
                  render: (r) => (r.interestAmount > 0 ? formatRupiah(r.interestAmount) : "—"),
                },
                {
                  key: "total",
                  label: "Total",
                  align: "right",
                  mono: true,
                  className: "text-xs font-semibold",
                  render: (r) => formatRupiah(r.principalAmount + r.interestAmount),
                },
                /* Sesi AE-208 — sumber dana: rekening perusahaan atau talangan pengelola. */
                {
                  key: "source",
                  label: "Sumber Dana",
                  className: "text-xs text-neutral-600",
                  render: (r) =>
                    r.fundingSource === "pengelola" ? (
                      <span
                        className="inline-flex items-center gap-1 text-mahakan-green-700"
                        title={`Ditalangi uang pribadi ${r.paidByPengelolaName ?? "pengelola"} — modalnya naik ${formatRupiah(r.principalAmount + r.interestAmount)}`}
                      >
                        <UserRound className="size-3 shrink-0" aria-hidden />
                        {r.paidByPengelolaName ?? "Pengelola"}{" "}
                        <span className="text-neutral-500">(pribadi)</span>
                      </span>
                    ) : (
                      r.bankLabel || "—"
                    ),
                },
                {
                  key: "receipt",
                  label: "Bukti",
                  className: "text-xs",
                  render: (r) =>
                    r.receiptImageUrl ? (
                      <a
                        href={r.receiptImageUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-mahakan-green-700 hover:underline"
                      >
                        <Paperclip className="size-3 shrink-0" aria-hidden />
                        Lihat bukti
                      </a>
                    ) : (
                      <span className="text-neutral-400">—</span>
                    ),
                },
                {
                  key: "status",
                  label: "Status",
                  render: (r) => (
                    <Badge variant={r.status === "posted" ? "success" : "neutral"}>
                      {r.status === "posted" ? "Tercatat" : "Dibatalkan"}
                    </Badge>
                  ),
                },
              ]}
              rowActions={
                canManage
                  ? (r) =>
                      r.status === "posted" ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setReverseTarget(r)}
                          className="text-danger-600 hover:bg-danger-100"
                          title="Batalkan cicilan"
                        >
                          <RotateCcw className="size-3" />
                        </Button>
                      ) : null
                  : undefined
              }
            />
          )}
        </CardContent>
      </Card>

      {/* CSV import wizard */}
      <CreditorImportWizard
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={() => {
          /* Sesi AE-268 — keep the wizard open so its result step (counts +
           * per-row errors) is actually shown; investor/pengelola do the same. */
          refreshAll();
        }}
      />

      {/* Convert investor → kreditur modal */}
      <ConvertInvestorToCreditorModal
        open={convertOpen}
        onClose={() => setConvertOpen(false)}
        onSaved={() => {
          setConvertOpen(false);
          refreshAll();
          /* Invalidate investors cache karena salah satu jadi exited. */
          void queryClient.invalidateQueries({ queryKey: ["admin", "investors"] });
        }}
      />

      {/* Form modal */}
      {formTarget !== undefined ? (
        <CreditorFormModal
          open
          initial={formTarget}
          onClose={() => setFormTarget(undefined)}
          onSaved={() => {
            setFormTarget(undefined);
            refreshAll();
          }}
        />
      ) : null}

      {/* Repayment modal */}
      {repaymentTarget ? (
        <CreditorRepaymentModal
          open
          creditor={repaymentTarget}
          onClose={() => setRepaymentTarget(null)}
          onSaved={() => {
            setRepaymentTarget(null);
            refreshAll();
          }}
        />
      ) : null}

      {/* Reverse modal */}
      <Modal
        open={!!reverseTarget}
        onClose={() => {
          setReverseTarget(null);
          setReverseReason("");
        }}
        title="Batalkan cicilan ini?"
        description={
          reverseTarget
            ? `${reverseTarget.creditorName} — pokok ${formatRupiah(reverseTarget.principalAmount)}${reverseTarget.interestAmount > 0 ? `, bunga ${formatRupiah(reverseTarget.interestAmount)}` : ""}`
            : undefined
        }
        size="md"
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() => {
                setReverseTarget(null);
                setReverseReason("");
              }}
              disabled={submitting}
            >
              Batal
            </Button>
            <Button
              onClick={handleReverseSubmit}
              loading={submitting}
              className="bg-danger-600 hover:bg-danger-700"
            >
              Batalkan Cicilan
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="rounded-md border border-warning-300 bg-warning-50 p-2 text-xs text-warning-700">
            <AlertTriangle className="mr-1 inline size-3" />
            Sisa hutang kreditur dikembalikan seperti sebelum cicilan ini, dan
            pembukuannya dibalik otomatis.
            {/* Sesi AE-208 — reversal talangan pengelola juga menarik balik
             * kenaikan modalnya, jadi sebut angkanya di depan. */}
            {reverseTarget?.fundingSource === "pengelola" ? (
              <>
                {" "}
                Modal{" "}
                {reverseTarget.paidByPengelolaName ?? "pengelola"} juga dikurangi
                lagi{" "}
                {formatRupiah(
                  reverseTarget.principalAmount + reverseTarget.interestAmount,
                )}
                .
              </>
            ) : null}
          </div>
          <Input
            label="Alasan pembatalan"
            value={reverseReason}
            onChange={(e) => setReverseReason(e.target.value)}
            placeholder="mis. salah input nominal"
            maxLength={500}
          />
        </div>
      </Modal>
      <PartyDocsModal
        open={docsFor !== null}
        partyType="creditor"
        party={docsFor}
        onClose={() => setDocsFor(null)}
        onChanged={() => void docCounts.refetch()}
      />
      {dialog}
    </div>
  );
}

/** Sesi AE-268 — jatuh tempo + tanda kalau sudah lewat / tinggal ≤30 hari
 * (hanya untuk hutang yang masih berjalan). Hari dihitung kalender WIB. */
function DueDateCell({ dueDate, active }: { dueDate: string | null; active: boolean }) {
  if (!dueDate) return <span className="text-neutral-400">—</span>;
  const dayMs = 86_400_000;
  const daysLeft = Math.round(
    (Date.parse(`${dueDate}T00:00:00Z`) - Date.parse(`${todayJakarta()}T00:00:00Z`)) / dayMs,
  );
  const label = new Date(`${dueDate}T00:00:00+07:00`).toLocaleDateString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Jakarta",
  });
  return (
    <span className="inline-flex flex-col">
      <span className="whitespace-nowrap">{label}</span>
      {active && daysLeft < 0 ? (
        <span className="text-[11px] font-medium text-danger-600">Lewat {-daysLeft} hari</span>
      ) : active && daysLeft <= 30 ? (
        <span className="text-[11px] font-medium text-warning-500">{daysLeft === 0 ? "Hari ini" : `${daysLeft} hari lagi`}</span>
      ) : null}
    </span>
  );
}
