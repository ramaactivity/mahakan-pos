"use client";

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Banknote,
  Clock,
  RefreshCw,
  RotateCcw,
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
} from "@/components/ui";
import { listInvestors, isOk as investorsIsOk } from "@/features/investors";
import {
  fetchWithdrawals,
  isOk as withdrawalsIsOk,
  reverseWithdrawal,
  type WithdrawalListRow,
} from "@/features/withdrawals";
import { formatRupiah } from "@/lib/format";
import { cn } from "@/lib/utils";
import { WithdrawalModal } from "./WithdrawalModal";
import { HolderProfile } from "./HolderProfile";

/**
 * Sesi AE-80 — Tab "Saldo & Pencairan".
 *
 * Section 1: List investor dengan saldo dividen > 0 + tombol "Tarik Saldo".
 * Section 2: Riwayat pencairan dengan reverse button.
 *
 * Auto-refresh setelah withdrawal/reverse via React Query invalidation.
 */

interface BalancesTabProps {
  /** Owner-only operations. */
  canManage: boolean;
}

const MIN_WITHDRAWAL = 50_000;

export function BalancesTab({ canManage }: BalancesTabProps) {
  const queryClient = useQueryClient();
  const [withdrawalTarget, setWithdrawalTarget] = useState<{
    id: string;
    name: string;
    balance: number;
  } | null>(null);
  const [reverseTarget, setReverseTarget] =
    useState<WithdrawalListRow | null>(null);
  const [reverseReason, setReverseReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  /* Sesi AE-268 — klik nama → profil (riwayat sebelum menarik saldo). */
  const [profileId, setProfileId] = useState<string | null>(null);

  const investorsQuery = useQuery({
    queryKey: ["admin", "investors", "balances-tab"],
    queryFn: async () => {
      const res = await listInvestors({ status: "active", pageSize: 200 });
      if (!investorsIsOk(res)) throw new Error(res.error.message);
      return res.data;
    },
    staleTime: 30 * 1000,
  });

  const withdrawalsQuery = useQuery({
    queryKey: ["admin", "withdrawals"],
    queryFn: async () => {
      const res = await fetchWithdrawals({ limit: 100 });
      if (!withdrawalsIsOk(res)) throw new Error(res.error.message);
      return res.data;
    },
    staleTime: 30 * 1000,
  });

  function refreshAll() {
    void queryClient.invalidateQueries({
      queryKey: ["admin", "investors", "balances-tab"],
    });
    void queryClient.invalidateQueries({
      queryKey: ["admin", "withdrawals"],
    });
  }

  const investors = investorsQuery.data?.items ?? [];
  const withdrawals = withdrawalsQuery.data ?? [];

  const totalBalance = useMemo(
    () => investors.reduce((s, i) => s + (i.dividendBalance ?? 0), 0),
    [investors],
  );
  const eligibleCount = useMemo(
    () =>
      investors.filter((i) => (i.dividendBalance ?? 0) >= MIN_WITHDRAWAL)
        .length,
    [investors],
  );

  async function handleReverseSubmit() {
    if (submitting || !reverseTarget) return;
    if (reverseReason.trim().length < 5) {
      toast.error("Tulis alasan pembatalan, minimal 5 huruf");
      return;
    }
    setSubmitting(true);
    const res = await reverseWithdrawal({
      id: reverseTarget.id,
      reason: reverseReason.trim(),
    });
    setSubmitting(false);
    if (!withdrawalsIsOk(res)) {
      toast.error(res.error.message);
      return;
    }
    toast.success(
      `Pencairan ${reverseTarget.investorName} dibatalkan, saldo bagi hasil dikembalikan`,
    );
    setReverseTarget(null);
    setReverseReason("");
    refreshAll();
  }

  const profileInv = profileId ? investors.find((i) => i.id === profileId) : undefined;
  if (profileInv) {
    return (
      <HolderProfile
        kind="investor"
        person={profileInv}
        onBack={() => setProfileId(null)}
        backLabel="Saldo & Pencairan"
        docCount={null}
        onDocs={() => {}}
      />
    );
  }

  return (
    <div className="space-y-4">
      {/* Header stats */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <Card className="p-4">
          <div className="flex items-start gap-3">
            <Wallet className="size-5 text-mahakan-green-700 mt-0.5" />
            <div>
              <p className="text-xs uppercase tracking-wide text-neutral-500">
                Total Saldo Bagi Hasil
              </p>
              <div className="text-xl font-bold text-mahakan-green-900 font-mono tabular-nums">
                {investorsQuery.isLoading ? (
                  <Skeleton className="h-7 w-32" />
                ) : (
                  formatRupiah(totalBalance)
                )}
              </div>
              <p className="text-[11px] text-neutral-600">
                {investors.length} investor aktif
              </p>
            </div>
          </div>
        </Card>
        <Card className="p-4">
          <div className="flex items-start gap-3">
            <Banknote className="size-5 text-success-700 mt-0.5" />
            <div>
              <p className="text-xs uppercase tracking-wide text-neutral-500">
                Bisa Dicairkan
              </p>
              <div className="text-xl font-bold text-neutral-900 tabular-nums">
                {investorsQuery.isLoading ? (
                  <Skeleton className="h-7 w-16" />
                ) : (
                  `${eligibleCount} orang`
                )}
              </div>
              <p className="text-[11px] text-neutral-600">
                Saldo ≥ {formatRupiah(MIN_WITHDRAWAL)}
              </p>
            </div>
          </div>
        </Card>
        <Card className="p-4">
          <div className="flex items-start gap-3">
            <Clock className="size-5 text-neutral-500 mt-0.5" />
            <div className="flex-1">
              <p className="text-xs uppercase tracking-wide text-neutral-500">
                Riwayat Pencairan
              </p>
              <div className="text-xl font-bold text-neutral-900 tabular-nums">
                {withdrawalsQuery.isLoading ? (
                  <Skeleton className="h-7 w-12" />
                ) : (
                  `${withdrawals.length} transaksi`
                )}
              </div>
              <Button
                variant="ghost"
                onClick={refreshAll}
                className="mt-1 h-auto p-0 text-[11px] text-mahakan-green-700"
              >
                <RefreshCw className="size-3" aria-hidden /> Muat ulang
              </Button>
            </div>
          </div>
        </Card>
      </div>

      {/* List investor dengan saldo */}
      <Card>
        <CardContent className="p-0">
          <div className="border-b border-neutral-200 px-4 py-3">
            <h3 className="text-sm font-semibold text-neutral-900">
              Saldo Bagi Hasil per Investor
            </h3>
            <p className="text-[11px] text-neutral-600">
              Diurutkan dari saldo terbesar. Tekan <strong>Tarik</strong>{" "}
              untuk mencairkan ke rekening investor.
            </p>
          </div>
          {investorsQuery.isLoading ? (
            <div className="space-y-1 p-4">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : investorsQuery.isError ? (
            <Card className="m-4 border-danger-500/40 bg-danger-100/40 p-3">
              <p className="text-sm text-danger-600">
                Gagal memuat data investor:{" "}
                {investorsQuery.error instanceof Error
                  ? investorsQuery.error.message
                  : String(investorsQuery.error)}
              </p>
            </Card>
          ) : investors.length === 0 ? (
            <EmptyCard
              icon={Wallet}
              title="Belum ada investor aktif"
              description="Tambahkan investor dulu di tab Investor."
            />
          ) : (
            <ResponsiveTable
              className="p-2 pointer:p-3"
              rows={[...investors].sort(
                (a, b) => (b.dividendBalance ?? 0) - (a.dividendBalance ?? 0),
              )}
              rowKey={(inv) => inv.id}
              columns={[
                {
                  key: "name",
                  label: "Investor",
                  primary: true,
                  render: (inv) => (
                    <>
                      <button
                        type="button"
                        onClick={() => setProfileId(inv.id)}
                        title="Lihat profil"
                        className="text-left font-medium text-neutral-900 underline-offset-2 hover:text-mahakan-green-700 hover:underline focus-visible:underline focus-visible:outline-none"
                      >
                        {inv.fullName}
                      </button>
                      {inv.bankName ? (
                        <div className="text-[11px] font-normal text-neutral-500">
                          {inv.bankName}
                          {inv.bankAccountNumber ? ` ...${inv.bankAccountNumber.slice(-4)}` : ""}
                        </div>
                      ) : (
                        <div className="text-[11px] font-normal text-warning-700">Rekening belum diisi</div>
                      )}
                    </>
                  ),
                },
                {
                  key: "modal",
                  label: "Modal Disetor",
                  align: "right",
                  mono: true,
                  className: "text-xs",
                  render: (inv) => formatRupiah(inv.modalDisetor),
                },
                {
                  key: "share",
                  label: "% Saham",
                  align: "right",
                  mono: true,
                  className: "text-xs",
                  render: (inv) => `${Number(inv.sharePct).toFixed(4)}%`,
                },
                {
                  key: "balance",
                  label: "Saldo Bagi Hasil",
                  align: "right",
                  mono: true,
                  render: (inv) => {
                    const balance = inv.dividendBalance ?? 0;
                    return (
                      <span
                        className={cn(
                          balance > 0 ? "font-semibold text-mahakan-green-700" : "text-neutral-400",
                        )}
                      >
                        {formatRupiah(balance)}
                      </span>
                    );
                  },
                },
              ]}
              rowActions={
                canManage
                  ? (inv) => {
                      const balance = inv.dividendBalance ?? 0;
                      const eligible = balance >= MIN_WITHDRAWAL;
                      return (
                        <Button
                          size="sm"
                          variant={eligible ? "primary" : "ghost"}
                          disabled={!eligible}
                          onClick={() =>
                            setWithdrawalTarget({ id: inv.id, name: inv.fullName, balance })
                          }
                          title={eligible ? "Tarik saldo" : `Minimal ${formatRupiah(MIN_WITHDRAWAL)}`}
                        >
                          Tarik
                        </Button>
                      );
                    }
                  : undefined
              }
            />
          )}
        </CardContent>
      </Card>

      {/* Riwayat pencairan */}
      <Card>
        <CardContent className="p-0">
          <div className="border-b border-neutral-200 px-4 py-3">
            <h3 className="text-sm font-semibold text-neutral-900">
              Riwayat Pencairan
            </h3>
            <p className="text-[11px] text-neutral-600">
              {withdrawals.length} transaksi terakhir.
            </p>
          </div>
          {withdrawalsQuery.isLoading ? (
            <div className="space-y-1 p-4">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : withdrawalsQuery.isError ? (
            <Card className="m-4 border-danger-500/40 bg-danger-100/40 p-3 text-sm text-danger-600">
              Riwayat pencairan gagal dimuat:{" "}
              {withdrawalsQuery.error instanceof Error
                ? withdrawalsQuery.error.message
                : String(withdrawalsQuery.error)}
            </Card>
          ) : withdrawals.length === 0 ? (
            <EmptyCard
              icon={Clock}
              title="Belum ada pencairan"
              description="Pencairan muncul di sini setelah ditarik lewat tombol Tarik."
            />
          ) : (
            <ResponsiveTable
              className="p-2 pointer:p-3"
              rows={withdrawals}
              rowKey={(w) => w.id}
              columns={[
                {
                  key: "name",
                  label: "Investor",
                  primary: true,
                  render: (w) => (
                    <>
                      <span className="text-neutral-900">{w.investorName}</span>
                      <div className="text-[11px] font-normal text-neutral-500">
                        {new Date(w.occurredAt).toLocaleString("id-ID", {
                          dateStyle: "short",
                          timeStyle: "short",
                        })}
                      </div>
                    </>
                  ),
                },
                {
                  key: "amount",
                  label: "Nominal",
                  align: "right",
                  mono: true,
                  className: "text-xs",
                  render: (w) => formatRupiah(w.amount),
                },
                {
                  key: "bank",
                  label: "Dari rekening",
                  className: "text-xs text-neutral-600",
                  render: (w) => w.bankLabel,
                },
                {
                  key: "status",
                  label: "Status",
                  render: (w) => (
                    <>
                      <Badge variant={w.status === "posted" ? "success" : "neutral"}>
                        {w.status === "posted" ? "Tercatat" : "Dibatalkan"}
                      </Badge>
                      {w.status === "reversed" && w.reversalReason ? (
                        <div className="mt-0.5 text-[10px] text-neutral-500">{w.reversalReason}</div>
                      ) : null}
                    </>
                  ),
                },
              ]}
              rowActions={
                canManage
                  ? (w) =>
                      w.status === "posted" ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setReverseTarget(w)}
                          className="text-danger-600 hover:bg-danger-100"
                          title="Batalkan pencairan"
                        >
                          <RotateCcw className="size-3" aria-hidden />
                        </Button>
                      ) : null
                  : undefined
              }
            />
          )}
        </CardContent>
      </Card>

      {/* WithdrawalModal */}
      {withdrawalTarget ? (
        <WithdrawalModal
          open
          investorId={withdrawalTarget.id}
          investorName={withdrawalTarget.name}
          dividendBalance={withdrawalTarget.balance}
          onClose={() => setWithdrawalTarget(null)}
          onSaved={() => {
            setWithdrawalTarget(null);
            refreshAll();
          }}
        />
      ) : null}

      {/* Reverse withdrawal modal */}
      <Modal
        open={!!reverseTarget}
        onClose={() => {
          setReverseTarget(null);
          setReverseReason("");
        }}
        title="Batalkan pencairan ini?"
        description={
          reverseTarget
            ? `${reverseTarget.investorName} — ${formatRupiah(reverseTarget.amount)}`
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
              Batalkan Pencairan
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="rounded-md border border-warning-300 bg-warning-50 p-2 text-xs text-warning-700">
            <AlertTriangle className="mr-1 inline size-3" />
            Uang dianggap kembali ke rekening dan saldo bagi hasil investor
            dikembalikan seperti sebelum pencairan. Pembukuannya dibalik
            otomatis.
          </div>
          <Input
            label="Alasan pembatalan (minimal 5 huruf)"
            value={reverseReason}
            onChange={(e) => setReverseReason(e.target.value)}
            placeholder="mis. salah investor"
            maxLength={500}
          />
        </div>
      </Modal>
    </div>
  );
}
