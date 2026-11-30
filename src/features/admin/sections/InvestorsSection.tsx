"use client";

import { memo, useCallback, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Banknote,
  ChevronRight,
  FolderOpen,
  ListChecks,
  Pencil,
  PlayCircle,
  Plus,
  Search,
  Trash2,
  TrendingUp,
  Upload,
  Users,
  type LucideIcon,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyCard,
  Input,
  ResponsiveTable,
  Select,
  Skeleton,
  toast,
  useConfirm,
  type SelectOption,
} from "@/components/ui";
import { hasPermission, type Role } from "@/lib/auth/rbac";
import { formatRupiah } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import {
  deleteInvestor,
  getTotalModalInvestors,
  isOk,
  listInvestors,
  type Investor,
  type InvestorStatus,
  type InvestorWithStats,
} from "@/features/investors";
import {
  deletePengelola,
  getTotalModalPengelola,
  listPengelola,
  type Pengelola,
  type PengelolaWithStats,
} from "@/features/pengelola";
import {
  computeDistributionForPeriod,
  getDistribution,
  listDistributions,
  type ProfitDistribution,
} from "@/features/profit-distributions";
import { CapitalChangesReportView } from "./investors/CapitalChangesReportView";
import { ExportWorkbookButton } from "./ExportWorkbookButton";
import { downloadInvestorWorkbook } from "./investors/investor-export";
import { MasterImportButton } from "./investors/MasterImportButton";
import { ClosingTab } from "./investors/ClosingTab";
import { HolderProfile } from "./investors/HolderProfile";
import { WipeModuleButton } from "./investors/WipeModuleButton";
import { InvestorFormModal } from "./investors/InvestorFormModal";
import { CreditorImportWizard } from "./investors/CreditorImportWizard";
import { InvestorImportWizard } from "./investors/InvestorImportWizard";
import { PengelolaImportWizard } from "./investors/PengelolaImportWizard";
import { PengelolaFormModal } from "./investors/PengelolaFormModal";
import { DistributionPreviewModal } from "./investors/DistributionPreviewModal";
/* Sesi AE-80 — Tab baru untuk modal-dividen v2. */
import { BalancesTab } from "./investors/BalancesTab";
import { CreditorsTab } from "./investors/CreditorsTab";
import { PartyDocsButton, PartyDocsModal } from "./investors/PartyDocsModal";
import { countPartyDocuments, getContractsFolderLink } from "@/features/party-documents";
import { ShareTransactionsTab } from "./investors/ShareTransactionsTab";

type Tab =
  | "investors"
  | "pengelola"
  | "share_transactions"
  | "balances"
  | "creditors"
  | "distribution"
  | "report"
  | "closing";

const TABS: Array<{ key: Tab; label: string }> = [
  { key: "investors", label: "Investor" },
  /* Sesi AE-268 — penutupan Mahakan (investor saja). */
  { key: "closing", label: "Penutupan" },
  { key: "pengelola", label: "Pengelola" },
  /* Sesi AE-80 — 3 tab baru. */
  { key: "share_transactions", label: "Mutasi Saham" },
  { key: "balances", label: "Saldo & Pencairan" },
  { key: "creditors", label: "Hutang Kreditur" },
  { key: "distribution", label: "Distribusi" },
  { key: "report", label: "Laporan" },
];

const MONTH_LABELS_ID = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

interface InvestorsSectionProps {
  viewerRole: Role;
}

export function InvestorsSection({ viewerRole }: InvestorsSectionProps) {
  const [tab, setTab] = useState<Tab>("investors");
  /* Sesi AE-268 — klik tab yang sedang aktif = kembali ke daftar (menutup
   * profil yang terbuka). Remount lewat key; daftar memakai cache jadi
   * tidak berkedip. */
  const [tabNonce, setTabNonce] = useState(0);
  const canManage = hasPermission(viewerRole, "investor.manage");
  const canManagePengelola = hasPermission(viewerRole, "pengelola.manage");
  const canApproveDistribution = hasPermission(
    viewerRole,
    "distribution.approve",
  );
  const canCompute = hasPermission(viewerRole, "distribution.compute");

  const isOwner = viewerRole === "owner";
  /* Sesi AE-264 — dokumen kontrak & KTP: owner saja. */
  const canDocs = hasPermission(viewerRole, "party_document.manage");

  return (
    <div className="p-6 space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-mahakan-green-900">
            Modal & Dividen
          </h1>
          <p className="text-sm text-neutral-700">
            Investor, pengelola, dan kreditur Mahakan Coffee. Bagi hasil
            dihitung tiap bulan dari laba bersih di pembukuan.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* Sesi AE-231 — unduh SELURUH data modul (semua tab) jadi satu
            * berkas Excel bertata rias, beserta rumus yang hidup. */}
          {canDocs ? <ContractsFolderButton /> : null}
          <ExportWorkbookButton build={downloadInvestorWorkbook} />
          {canManage ? <MasterImportButton /> : null}
          <WipeModuleButton isOwner={isOwner} />
        </div>
      </header>

      {/* Sesi AE-268 — 7 tab tidak muat di HP: digeser, bukan patah baris. */}
      <div className="-mx-6 flex gap-1 overflow-x-auto border-b border-neutral-200 px-6 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => {
              if (t.key === tab) setTabNonce((n) => n + 1);
              setTab(t.key);
            }}
            className={cn(
              "min-h-11 shrink-0 whitespace-nowrap border-b-2 px-4 py-2 text-sm font-medium transition-colors",
              tab === t.key
                ? "border-mahakan-green-700 text-mahakan-green-900"
                : "border-transparent text-neutral-500 hover:text-neutral-900",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div key={`${tab}-${tabNonce}`} className="contents">
      {tab === "investors" ? (
        <InvestorsTab canManage={canManage} canDocs={canDocs} />
      ) : tab === "pengelola" ? (
        <PengelolaTab canManage={canManagePengelola} canDocs={canDocs} />
      ) : tab === "share_transactions" ? (
        <ShareTransactionsTab canManage={canApproveDistribution} />
      ) : tab === "balances" ? (
        <BalancesTab canManage={canApproveDistribution} />
      ) : tab === "creditors" ? (
        <CreditorsTab canManage={canApproveDistribution} canDocs={canDocs} />
      ) : tab === "distribution" ? (
        <DistributionTab
          canCompute={canCompute}
          canApprove={canApproveDistribution}
        />
      ) : tab === "closing" ? (
        <ClosingTab canManage={canManage} />
      ) : (
        <ReportTab />
      )}
      </div>
    </div>
  );
}

/* ─────────────────────────── INVESTOR TAB ─────────────────────────── */

function InvestorsTab({ canManage, canDocs }: { canManage: boolean; canDocs: boolean }) {
  const qc = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const [docsFor, setDocsFor] = useState<{ id: string; fullName: string } | null>(null);
  const docCounts = usePartyDocCounts("investor", canDocs);
  const [search, setSearch] = useState("");
  /* Sesi AE-268 — profil per orang; null = daftar. */
  const [profileId, setProfileId] = useState<string | null>(null);
  const debouncedSearch = useDebouncedValue(search.trim(), 300);
  const [statusFilter, setStatusFilter] = useState<InvestorStatus | "all">(
    "active",
  );
  const [editing, setEditing] = useState<Investor | null>(null);
  /* Sesi AE-68 — Highlight row di list setelah save sukses (3 detik fade). */
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  /* Sesi AE-63 audit P1.3 — staleTime 2min default supaya refetch ga boros
   * saat search debounce ulang. Sesi AE-68 — refetchOnMount: 'always' supaya
   * tab switch / window focus pasti cek fresh data (mencegah scenario owner
   * import 73 investor di wizard, lalu tab switch, lihat 0 ditampilkan). */
  const investorsQuery = useQuery({
    queryKey: ["investors", { search: debouncedSearch, statusFilter }],
    queryFn: async () => {
      const res = await listInvestors({
        search: debouncedSearch || undefined,
        status: statusFilter,
        pageSize: 200,
      });
      if (!isOk(res)) throw new Error(res.error.message);
      return res.data;
    },
    staleTime: 2 * 60 * 1000,
    refetchOnMount: "always",
    /* Sesi AE-268 — daftar lama tetap tampil selama hasil baru dimuat;
     * dulu tiap ketikan/ganti filter mengosongkan daftar jadi kerangka abu. */
    placeholderData: keepPreviousData,
  });

  const totalQuery = useQuery({
    queryKey: ["investors-total"],
    queryFn: async () => {
      const res = await getTotalModalInvestors();
      if (!isOk(res)) throw new Error(res.error.message);
      return res.data;
    },
    staleTime: 2 * 60 * 1000,
  });

  const investors = investorsQuery.data?.items ?? [];
  const statsError = investorsQuery.data?.statsError === true;

  /* Sesi AE-63 audit P1.2 — useCallback supaya InvestorRow.memo stable.
   * Tanpa useCallback, parent re-render bikin handler ref baru per render
   * → React.memo bypass → 110 row re-render. */
  const handleDelete = useCallback(
    async (inv: InvestorWithStats) => {
      const yes = await confirm({
        title: "Hapus investor?",
        rows: [["Nama", inv.fullName]],
        note: "Hanya disembunyikan dari daftar — riwayat setoran, bagi hasil, dan jurnalnya tetap tersimpan.",
        confirmLabel: "Hapus",
        tone: "danger",
      });
      if (!yes) return;
      const res = await deleteInvestor(inv.id);
      if (!isOk(res)) {
        toast.error(res.error.message);
        return;
      }
      toast.success(`Investor ${inv.fullName} dihapus`);
      qc.invalidateQueries({ queryKey: ["investors"] });
      qc.invalidateQueries({ queryKey: ["investors-total"] });
    },
    [qc, confirm],
  );

  /* Sesi AE-268 — dulu removeQueries + refetch (AE-68): cache dibuang dulu,
   * jadi seluruh daftar berkedip jadi kerangka abu tiap habis simpan.
   * invalidate refetchType "all" tetap memuat ulang semua (termasuk filter
   * yang sedang tidak tampil) tapi daftar lama dibiarkan sampai yang baru
   * datang. */
  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["investors"], refetchType: "all" });
    void qc.invalidateQueries({ queryKey: ["investors-total"], refetchType: "all" });
  }, [qc]);

  const statusOptions: SelectOption[] = [
    { value: "all", label: "Semua status" },
    { value: "active", label: "Aktif" },
    { value: "inactive", label: "Tidak aktif" },
    { value: "exited", label: "Keluar" },
  ];

  /* Sesi AE-63 audit P1.2 — memoize derived data supaya tidak recompute
   * tiap parent setState (search, filter change). 110 investor × reduce
   * tanpa memo = unnecessary work each render. */
  const totalModalActive = totalQuery.data?.total ?? 0;
  const avgModal = useMemo(
    () =>
      totalQuery.data && totalQuery.data.count > 0
        ? Math.round(totalQuery.data.total / totalQuery.data.count)
        : 0,
    [totalQuery.data],
  );
  const totalDividendYtd = useMemo(
    () => investors.reduce((s, i) => s + (i.dividendYtd ?? 0), 0),
    [investors],
  );
  /* Pre-compute sharePct + masked NIK per row sekali, supaya InvestorRow
   * (memoized) dapet stable primitive props vs recompute per render. */
  const investorsView = useMemo(
    () =>
      investors.map((inv) => ({
        ...inv,
        sharePct:
          totalModalActive > 0 && inv.status === "active"
            ? (inv.modalDisetor / totalModalActive) * 100
            : 0,
        nikMasked: inv.nik
          ? `${inv.nik.slice(0, 4)}…${inv.nik.slice(-3)}`
          : null,
      })),
    [investors, totalModalActive],
  );

  const profileInv = profileId ? investors.find((i) => i.id === profileId) : undefined;
  if (profileInv) {
    return (
      <>
        <HolderProfile
          kind="investor"
          person={profileInv}
          onBack={() => setProfileId(null)}
          docCount={canDocs ? docCounts.data?.[profileInv.id] ?? 0 : null}
          onDocs={setDocsFor}
        />
        <PartyDocsModal
          open={docsFor !== null}
          partyType="investor"
          party={docsFor}
          onClose={() => setDocsFor(null)}
          onChanged={() => void docCounts.refetch()}
        />
      </>
    );
  }

  return (
    <div className="space-y-4">
      {/* Summary stats grid */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          icon={Users}
          label="Investor Aktif"
          value={`${totalQuery.data?.count ?? 0} orang`}
          sub={formatRupiah(totalModalActive)}
          tone="primary"
        />
        <StatTile
          icon={Banknote}
          label="Rata-rata Modal"
          value={formatRupiah(avgModal)}
          sub="Per investor"
        />
        <StatTile
          icon={TrendingUp}
          label="Bagi Hasil Tahun Ini"
          value={statsError ? "—" : formatRupiah(totalDividendYtd)}
          sub={statsError ? "Gagal dimuat — tekan Muat ulang" : "Total dibagikan ke investor"}
        />
        <StatTile
          icon={ListChecks}
          label="Tampilan Saat Ini"
          value={`${investors.length} ditampilkan`}
          sub={
            statusFilter === "all"
              ? "Semua status"
              : statusFilter === "active"
                ? "Status aktif"
                : statusFilter === "exited"
                  ? "Status keluar"
                  : "Status tidak aktif"
          }
        />
      </div>

      {/* Action bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-neutral-200 bg-white p-3">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1 basis-full sm:basis-auto sm:min-w-[240px]">
            <Input
              placeholder="Cari nama, NIK, email, atau HP"
              leadingIcon={<Search className="size-4" aria-hidden />}
              aria-label="Cari investor"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="min-w-[160px]">
            <Select
              value={statusFilter}
              onValueChange={(v) =>
                setStatusFilter((v ?? "active") as InvestorStatus | "all")
              }
              options={statusOptions}
            />
          </div>
        </div>
        {canManage ? (
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setImportOpen(true)}>
              <Upload className="mr-1.5 size-4" /> Impor File
            </Button>
            <Button onClick={() => setCreateOpen(true)}>
              <Plus className="mr-1.5 size-4" /> Tambah
            </Button>
          </div>
        ) : null}
      </div>

      {/* List */}
      {investorsQuery.isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : investorsQuery.isError ? (
        /* Sesi AE-68 hotfix — display error supaya tidak silent saat
         * server action throw. Plus tombol Retry untuk manual refetch. */
        <div className="rounded-lg border border-danger-500/40 bg-danger-100 p-6 text-center">
          <p className="text-sm font-semibold text-danger-600">
            Data investor gagal dimuat
          </p>
          <p className="mt-1 text-xs text-danger-600">
            {investorsQuery.error instanceof Error
              ? investorsQuery.error.message
              : "Periksa koneksi internet, lalu coba lagi."}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => void investorsQuery.refetch()}
          >
            Coba lagi
          </Button>
        </div>
      ) : investors.length === 0 ? (
        <EmptyCard
          icon={Users}
          title={search ? "Tidak ada hasil pencarian" : "Belum ada investor"}
          description={
            search
              ? "Coba kata kunci lain atau ubah filter status."
              : "Tambah investor satu-satu via tombol di atas, atau download template CSV → isi data → import."
          }
        />
      ) : (
        <>
        {statsError ? (
          <p role="alert" className="rounded-md border border-danger-500/40 bg-danger-100/50 px-3 py-2 text-xs text-danger-600">
            Angka bagi hasil tahun ini gagal dimuat, jadi kolomnya kosong — bukan berarti
            Rp 0. Muat ulang halaman; kalau tetap begini, kabari admin.
          </p>
        ) : null}
        <VirtualInvestorList
          investors={investorsView}
          canManage={canManage}
          onEdit={setEditing}
          onDelete={handleDelete}
          highlightedId={highlightedId}
          docCounts={canDocs ? docCounts.data ?? {} : null}
          onDocs={setDocsFor}
          onOpen={setProfileId}
        />
        </>
      )}

      {/* Sesi AE-68 — key={editing?.id ?? "new"} force-remount modal saat
       * row yang di-edit berubah (atau switch create↔edit). Tanpa key,
       * React reuse modal instance dengan stale form state — pre-fill
       * dari useEffect deps [open, initial] kadang race dengan parent
       * re-render setelah refresh(), bikin field show old value. */}
      <InvestorFormModal
        key={editing?.id ?? "new"}
        open={createOpen || editing !== null}
        initial={editing}
        onClose={() => {
          setCreateOpen(false);
          setEditing(null);
        }}
        onSaved={(updatedId) => {
          refresh();
          setHighlightedId(updatedId ?? editing?.id ?? null);
          setTimeout(() => setHighlightedId(null), 3000);
        }}
      />
      <InvestorImportWizard
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={refresh}
      />
      <PartyDocsModal
        open={docsFor !== null}
        partyType="investor"
        party={docsFor}
        onClose={() => setDocsFor(null)}
        onChanged={() => void docCounts.refetch()}
      />
      {dialog}
    </div>
  );
}

/* ─────────────────────────── PENGELOLA TAB ─────────────────────────── */

function PengelolaTab({ canManage, canDocs }: { canManage: boolean; canDocs: boolean }) {
  const qc = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const [docsFor, setDocsFor] = useState<{ id: string; fullName: string } | null>(null);
  const docCounts = usePartyDocCounts("pengelola", canDocs);
  const [editing, setEditing] = useState<Pengelola | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [profileId, setProfileId] = useState<string | null>(null);

  const pengelolaQuery = useQuery({
    queryKey: ["pengelola"],
    queryFn: async () => {
      const res = await listPengelola();
      if (!isOk(res)) throw new Error(res.error.message);
      return res.data;
    },
    staleTime: 2 * 60 * 1000, // AE-63 audit P1.3
    refetchOnMount: "always", // AE-68 — mencegah stale cache after import
  });

  const totalQuery = useQuery({
    queryKey: ["pengelola-total"],
    queryFn: async () => {
      const res = await getTotalModalPengelola();
      if (!isOk(res)) throw new Error(res.error.message);
      return res.data;
    },
    staleTime: 2 * 60 * 1000,
    refetchOnMount: "always",
  });

  const pengelolaList = pengelolaQuery.data ?? [];

  /* Sesi AE-63 phase2 P2.3 — useCallback + useMemo mirror investor pattern. */
  const handleDelete = useCallback(
    async (p: PengelolaWithStats) => {
      const yes = await confirm({
        title: "Hapus pengelola?",
        rows: [["Nama", p.fullName]],
        note: "Hanya disembunyikan dari daftar — riwayat modal, bagi hasil, dan jurnalnya tetap tersimpan.",
        confirmLabel: "Hapus",
        tone: "danger",
      });
      if (!yes) return;
      const res = await deletePengelola(p.id);
      if (!isOk(res)) {
        toast.error(res.error.message);
        return;
      }
      toast.success(`Pengelola ${p.fullName} dihapus`);
      qc.invalidateQueries({ queryKey: ["pengelola"] });
      qc.invalidateQueries({ queryKey: ["pengelola-total"] });
    },
    [qc, confirm],
  );

  const refresh = useCallback(() => {
    /* Sesi AE-268 — invalidate, bukan remove: daftar tidak berkedip. */
    void qc.invalidateQueries({ queryKey: ["pengelola"], refetchType: "all" });
    void qc.invalidateQueries({ queryKey: ["pengelola-total"], refetchType: "all" });
  }, [qc]);

  const totalDividendYtd = useMemo(
    () => pengelolaList.reduce((s, p) => s + (p.dividendYtd ?? 0), 0),
    [pengelolaList],
  );

  const profileP = profileId ? pengelolaList.find((x) => x.id === profileId) : undefined;
  if (profileP) {
    return (
      <>
        <HolderProfile
          kind="pengelola"
          person={profileP}
          onBack={() => setProfileId(null)}
          docCount={canDocs ? docCounts.data?.[profileP.id] ?? 0 : null}
          onDocs={setDocsFor}
        />
        <PartyDocsModal
          open={docsFor !== null}
          partyType="pengelola"
          party={docsFor}
          onClose={() => setDocsFor(null)}
          onChanged={() => void docCounts.refetch()}
        />
      </>
    );
  }

  return (
    <div className="space-y-4">
      {/* Summary cards (3-up) */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <StatTile
          icon={Banknote}
          label="Modal Pengelola"
          value={
            totalQuery.data ? formatRupiah(totalQuery.data.total) : "—"
          }
          sub={`${totalQuery.data?.count ?? 0} pengelola aktif`}
          tone="amber"
        />
        <StatTile
          icon={TrendingUp}
          label="Bagi Hasil Tahun Ini"
          value={formatRupiah(totalDividendYtd)}
          sub="Total dibagikan ke pengelola"
        />
        <div className="col-span-2 flex flex-wrap items-end justify-end gap-2 sm:col-span-1 [&_button]:whitespace-nowrap">
          {canManage ? (
            <>
              <Button
                variant="outline"
                onClick={() => setImportOpen(true)}
                title="Impor data pengelola dari file CSV"
              >
                <Upload className="mr-1.5 size-4" /> Impor File
              </Button>
              <Button onClick={() => setCreateOpen(true)}>
                <Plus className="mr-1.5 size-4" /> Tambah Pengelola
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {pengelolaQuery.isLoading ? (
        <Skeleton className="h-48 w-full" />
      ) : pengelolaQuery.isError ? (
        <LoadError
          what="Data pengelola"
          error={pengelolaQuery.error}
          onRetry={() => void pengelolaQuery.refetch()}
        />
      ) : pengelolaList.length === 0 ? (
        <EmptyCard
          icon={Banknote}
          title="Belum ada pengelola"
          description="Tambahkan lewat tombol Tambah Pengelola, atau impor dari file."
        />
      ) : (
        <ResponsiveTable
          rows={pengelolaList}
          rowKey={(p) => p.id}
          columns={[
            {
              key: "name",
              label: "Nama",
              primary: true,
              render: (p) => (
                <>
                  <button
                    type="button"
                    onClick={() => setProfileId(p.id)}
                    title="Lihat profil"
                    className="truncate text-left font-medium text-neutral-900 underline-offset-2 hover:text-mahakan-green-700 hover:underline focus-visible:underline focus-visible:outline-none"
                  >
                    {p.fullName}
                  </button>
                  {p.email ? <p className="text-xs font-normal text-neutral-500">{p.email}</p> : null}
                </>
              ),
            },
            {
              key: "modal",
              label: "Modal",
              align: "right",
              className: "whitespace-nowrap tabular-nums font-semibold text-neutral-900",
              render: (p) => formatRupiah(p.modalDisetor),
            },
            {
              key: "share",
              label: "Porsi Bagian Pengelola",
              render: (p) => (
                <div className="flex items-center gap-2">
                  <div className="relative h-2 w-16 overflow-hidden rounded-full bg-neutral-200 xl:w-28">
                    <div
                      className="absolute inset-y-0 left-0 bg-amber-500 transition-all"
                      style={{ width: `${Math.min(100, p.sharePct)}%` }}
                    />
                  </div>
                  <span className="text-xs font-semibold tabular-nums text-amber-900">
                    {p.sharePct.toFixed(2)}%
                  </span>
                </div>
              ),
            },
            {
              key: "ytd",
              label: "Bagi Hasil Tahun Ini",
              align: "right",
              className: "whitespace-nowrap tabular-nums",
              render: (p) =>
                p.dividendYtd > 0 ? (
                  <span className="font-medium text-emerald-700">{formatRupiah(p.dividendYtd)}</span>
                ) : (
                  <span className="text-neutral-400">—</span>
                ),
            },
            { key: "status", label: "Status", render: (p) => <StatusBadge status={p.status} /> },
          ]}
          rowActions={
            canManage || canDocs
              ? (p) => (
                  <div className="flex justify-end gap-1">
                    {canDocs ? (
                      <PartyDocsButton
                        count={docCounts.data?.[p.id] ?? 0}
                        name={p.fullName}
                        onClick={() => setDocsFor({ id: p.id, fullName: p.fullName })}
                      />
                    ) : null}
                    {canManage ? (
                      <>
                        <Button variant="ghost" size="sm" onClick={() => setEditing(p)} title="Ubah">
                          <Pencil className="size-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleDelete(p)}
                          className="text-red-600 hover:bg-red-50"
                          title="Hapus"
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </>
                    ) : null}
                  </div>
                )
              : undefined
          }
        />
      )}

      <PengelolaFormModal
        open={createOpen || editing !== null}
        initial={editing}
        onClose={() => {
          setCreateOpen(false);
          setEditing(null);
        }}
        onSaved={refresh}
      />
      <PengelolaImportWizard
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={refresh}
      />
      <PartyDocsModal
        open={docsFor !== null}
        partyType="pengelola"
        party={docsFor}
        onClose={() => setDocsFor(null)}
        onChanged={() => void docCounts.refetch()}
      />
      {dialog}
    </div>
  );
}

/* ─────────────────────────── DISTRIBUTION TAB ─────────────────────────── */

function DistributionTab({
  canCompute,
  canApprove,
}: {
  canCompute: boolean;
  canApprove: boolean;
}) {
  const qc = useQueryClient();
  const today = new Date();
  const defaultYear = today.getUTCFullYear();
  const defaultMonth = today.getUTCMonth() + 1; // 1-12, current month
  const [year, setYear] = useState(defaultYear);
  const [month, setMonth] = useState(defaultMonth);
  const [computing, setComputing] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);

  const distributionsQuery = useQuery({
    queryKey: ["distributions"],
    queryFn: async () => {
      const res = await listDistributions();
      if (!isOk(res)) throw new Error(res.error.message);
      return res.data;
    },
    staleTime: 2 * 60 * 1000, // AE-63 audit P1.3
  });

  const previewQuery = useQuery({
    queryKey: ["distribution-detail", previewId],
    enabled: previewId !== null,
    queryFn: async () => {
      if (!previewId) return null;
      const res = await getDistribution(previewId);
      if (!isOk(res)) throw new Error(res.error.message);
      return res.data;
    },
  });

  const distributions = distributionsQuery.data ?? [];

  async function handleCompute() {
    if (computing) return;
    setComputing(true);
    const res = await computeDistributionForPeriod({
      periodYear: year,
      periodMonth: month,
    });
    setComputing(false);
    if (!isOk(res)) {
      toast.error(res.error.message);
      return;
    }
    toast.success(
      `Bagi hasil ${MONTH_LABELS_ID[month - 1]} ${year} sudah dihitung — periksa lalu setujui`,
    );
    qc.invalidateQueries({ queryKey: ["distributions"] });
    setPreviewId(res.data.id);
  }

  function refresh() {
    qc.invalidateQueries({ queryKey: ["distributions"] });
    qc.invalidateQueries({ queryKey: ["distribution-detail"] });
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <PlayCircle className="size-5 text-mahakan-green-700" />
            Hitung Bagi Hasil Bulanan
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[140px]">
              <Select
                label="Tahun"
                value={String(year)}
                onValueChange={(v) => setYear(Number(v ?? year))}
                options={[year - 2, year - 1, year, year + 1].map((y) => ({
                  value: String(y),
                  label: String(y),
                }))}
              />
            </div>
            <div className="min-w-[180px]">
              <Select
                label="Bulan"
                value={String(month)}
                onValueChange={(v) => setMonth(Number(v ?? month))}
                options={MONTH_LABELS_ID.map((m, i) => ({
                  value: String(i + 1),
                  label: m,
                }))}
              />
            </div>
            <Button
              onClick={handleCompute}
              loading={computing}
              disabled={!canCompute}
            >
              <PlayCircle className="mr-1.5 size-4" />
              Hitung Bagi Hasil
            </Button>
          </div>
          <p className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900">
            Laba bersih bulan terpilih diambil dari Laporan Laba Rugi, lalu
            dibagi ke tiap investor dan pengelola. Periksa tiap baris, lalu
            tekan Setujui &amp; Catat: jurnal dibuat otomatis dan rincian bagi
            hasil dikirim lewat email ke setiap penerima.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2">
          <div>
            <CardTitle>Riwayat Bagi Hasil</CardTitle>
            <p className="mt-1 text-xs text-neutral-600">
              {distributions.length} bulan · klik baris untuk rincian
            </p>
          </div>
          <Badge variant="neutral">
            {distributions.filter((d) => d.status === "posted").length}{" "}
            tercatat
          </Badge>
        </CardHeader>
        <CardContent>
          {distributionsQuery.isLoading ? (
            <Skeleton className="h-32 w-full" />
          ) : distributionsQuery.isError ? (
            <LoadError
              what="Riwayat bagi hasil"
              error={distributionsQuery.error}
              onRetry={() => void distributionsQuery.refetch()}
            />
          ) : distributions.length === 0 ? (
            <EmptyCard
              icon={PlayCircle}
              title="Belum ada bagi hasil yang dihitung"
              description="Pilih tahun dan bulan di atas, lalu tekan Hitung Bagi Hasil."
            />
          ) : (
            <div className="overflow-x-auto rounded-lg border border-neutral-200 bg-white shadow-sm">
              <table className="w-full text-sm">
                <thead className="bg-neutral-50 text-left text-neutral-600">
                  <tr>
                    <th className="px-3 py-2.5 font-semibold">Periode</th>
                    <th className="px-3 py-2.5 text-right font-semibold">
                      Laba Bersih
                    </th>
                    <th className="px-3 py-2.5 text-right font-semibold">
                      Bagi Hasil
                    </th>
                    <th className="px-3 py-2.5 text-right font-semibold">
                      Bagian Investor
                    </th>
                    <th className="px-3 py-2.5 text-right font-semibold">
                      Bagian Pengelola
                    </th>
                    <th className="px-3 py-2.5 font-semibold">Status</th>
                    <th className="px-3 py-2.5 text-right font-semibold">
                      Aksi
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {distributions.map((d) => (
                    <DistributionRow
                      key={d.id}
                      dist={d}
                      onView={() => setPreviewId(d.id)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <DistributionPreviewModal
        open={previewId !== null}
        distribution={previewQuery.data ?? null}
        onClose={() => setPreviewId(null)}
        onChanged={refresh}
        canApprove={canApprove}
      />
    </div>
  );
}

function DistributionRow({
  dist,
  onView,
}: {
  dist: ProfitDistribution;
  onView: () => void;
}) {
  const statusLabel: Record<typeof dist.status, string> = {
    draft: "Draf",
    approved: "Disetujui",
    posted: "Tercatat",
    cancelled: "Dibatalkan",
    reversed: "Ditarik kembali",
  };
  return (
    <tr
      onClick={onView}
      className="cursor-pointer transition-colors hover:bg-neutral-50"
    >
      <td className="px-3 py-2.5 font-medium text-neutral-900">
        {MONTH_LABELS_ID[dist.periodMonth - 1]} {dist.periodYear}
      </td>
      <td className="px-3 py-2.5 text-right tabular-nums font-medium">
        {formatRupiah(dist.netProfitSnapshot)}
      </td>
      <td className="px-3 py-2.5 text-right tabular-nums text-mahakan-green-900 font-semibold">
        {formatRupiah(dist.bagiHasilAmount)}
      </td>
      <td className="px-3 py-2.5 text-right tabular-nums text-blue-700">
        {formatRupiah(dist.investorPoolAmount)}
      </td>
      <td className="px-3 py-2.5 text-right tabular-nums text-amber-700">
        {formatRupiah(dist.pengelolaPoolAmount)}
      </td>
      <td className="px-3 py-2.5">
        <Badge
          variant={
            dist.status === "posted"
              ? "success"
              : dist.status === "cancelled"
                ? "danger"
                : dist.status === "draft"
                  ? "warning"
                  : "info"
          }
        >
          {statusLabel[dist.status] ?? dist.status}
        </Badge>
      </td>
      <td className="px-3 py-2.5 text-right">
        <Button
          variant="ghost"
          size="sm"
          onClick={(e) => {
            e.stopPropagation();
            onView();
          }}
        >
          Rincian <ChevronRight className="ml-1 size-3.5" />
        </Button>
      </td>
    </tr>
  );
}

/* ─────────────────────────── REPORT TAB ─────────────────────────── */

function ReportTab() {
  return <CapitalChangesReportView />;
}

/* ─────────────────────────── SHARED ─────────────────────────── */

/* Sesi AE-63 audit P1.2 — memoized row component. Props stable per item
 * (Investor data + canCallback refs), supaya search/filter parent re-render
 * tidak trigger re-render 110 row.
 *
 * Sesi AE-63 phase3 P3.1 — converted dari `<tr>` ke `<div role="row">` grid
 * layout supaya bisa di-virtualize dengan @tanstack/react-virtual. Layout
 * visual identik (CSS grid match prior table column widths). DOM count drop
 * dari ~110 ke ~20 visible rows di Galaxy A7 Lite (60-70% reduction).
 *
 * View type extends InvestorWithStats dengan precomputed sharePct + nikMasked
 * (lihat investorsView useMemo di InvestorsTab).
 *
 * Sesi AE-80 — schema sharePct sekarang decimal(7,4) → Drizzle map ke string.
 * View override jadi number (live-computed). Pakai Omit supaya intersection
 * tidak konflik string vs number. */
type InvestorRowView = Omit<InvestorWithStats, "sharePct"> & {
  sharePct: number;
  nikMasked: string | null;
};

/* Sesi AE-80 — Bridge balik dari InvestorRowView ke InvestorWithStats
 * untuk handler edit/delete yang expect schema sharePct (string). */
function toInvestorWithStats(view: InvestorRowView): InvestorWithStats {
  return {
    ...view,
    sharePct: view.sharePct.toFixed(4),
  };
}

/* Grid column template: align header + body rows. Tailwind arbitrary value
 * supaya className stable (memo-friendly), tidak via style object. */
/* Sesi AE-268 — dulu 7 kolom tetap = 1.040px, kolom Aksi terpotong di layar
 * ~1230px (wadah 956px). Pekerjaan pindah ke baris kecil di bawah nama dan
 * kolom boleh menyusut (minimal ±730px → muat mulai lg). Di bawah lg baris
 * jadi kartu 2 kolom (lihat order-* di InvestorRow). */
const INVESTOR_COLS =
  "grid-cols-2 lg:grid-cols-[minmax(180px,2fr)_minmax(110px,1fr)_minmax(120px,1fr)_minmax(110px,1fr)_96px_116px]";

const InvestorRow = memo(function InvestorRow({
  inv,
  canManage,
  onEdit,
  onDelete,
  highlighted,
  docCount,
  onDocs,
  onOpen,
}: {
  inv: InvestorRowView;
  canManage: boolean;
  onEdit: (inv: InvestorWithStats) => void;
  onDelete: (inv: InvestorWithStats) => void;
  /** Sesi AE-264 — null = penonton bukan owner (tombol Dokumen disembunyikan). */
  docCount: number | null;
  onDocs: (p: { id: string; fullName: string }) => void;
  /** Sesi AE-268 — buka halaman profil. */
  onOpen: (id: string) => void;
  /** Sesi AE-68 — kalau true, row di-highlight 3 detik setelah save. */
  highlighted?: boolean;
}) {
  return (
    <div
      role="row"
      className={cn(
        "grid items-center gap-y-1 border-b border-neutral-100 py-2 text-sm transition-colors lg:gap-y-0 lg:py-0",
        INVESTOR_COLS,
        highlighted
          ? "bg-mahakan-green-50 ring-2 ring-mahakan-green-500/40"
          : "hover:bg-neutral-50",
      )}
    >
      <div role="cell" className="order-1 min-w-0 px-3 lg:order-none lg:py-2">
        <button
          type="button"
          onClick={() => onOpen(inv.id)}
          title="Lihat profil"
          className="truncate text-left font-medium text-neutral-900 underline-offset-2 hover:text-mahakan-green-700 hover:underline focus-visible:underline focus-visible:outline-none"
        >
          {inv.fullName}
        </button>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-neutral-500">
          {inv.occupation ? <span>{inv.occupation}</span> : null}
          {inv.nikMasked ? <span>NIK {inv.nikMasked}</span> : null}
          {inv.email ? <span className="max-w-full truncate">{inv.email}</span> : null}
          {inv.igHandle ? <span>{inv.igHandle}</span> : null}
        </div>
      </div>
      <div
        role="cell"
        className="order-3 whitespace-nowrap px-3 tabular-nums font-semibold text-neutral-900 lg:order-none lg:py-2 lg:text-right"
      >
        <span className="mr-1 text-[11px] font-normal text-neutral-500 lg:hidden">Modal</span>
        {formatRupiah(inv.modalDisetor)}
      </div>
      <div role="cell" className="order-4 px-3 lg:order-none lg:py-2">
        <div className="flex items-center justify-end gap-2 lg:justify-start">
          <span className="text-[11px] text-neutral-500 lg:hidden">Porsi</span>
          <div className="relative h-1.5 w-12 overflow-hidden rounded-full bg-neutral-200 xl:w-20">
            <div
              className="absolute inset-y-0 left-0 bg-mahakan-green-700 transition-all"
              style={{ width: `${Math.min(100, inv.sharePct)}%` }}
            />
          </div>
          <span className="min-w-[40px] text-right text-[11px] font-medium tabular-nums text-neutral-700">
            {inv.sharePct.toFixed(2)}%
          </span>
        </div>
      </div>
      <div role="cell" className="order-5 whitespace-nowrap px-3 tabular-nums lg:order-none lg:py-2 lg:text-right">
        <span className="mr-1 text-[11px] text-neutral-500 lg:hidden">Bagi hasil tahun ini</span>
        {inv.dividendYtd > 0 ? (
          <span className="text-emerald-700">
            {formatRupiah(inv.dividendYtd)}
          </span>
        ) : (
          <span className="text-neutral-400">—</span>
        )}
      </div>
      <div role="cell" className="order-2 px-3 text-right lg:order-none lg:py-2 lg:text-left">
        <StatusBadge status={inv.status} />
      </div>
      <div role="cell" className="order-6 px-3 text-right lg:order-none lg:py-2">
        {canManage || docCount !== null ? (
          <div className="flex justify-end gap-1">
            {docCount !== null ? (
              <PartyDocsButton
                count={docCount}
                name={inv.fullName}
                onClick={() => onDocs({ id: inv.id, fullName: inv.fullName })}
              />
            ) : null}
            {canManage ? (
            <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onEdit(toInvestorWithStats(inv))}
              title="Ubah"
            >
              <Pencil className="size-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onDelete(toInvestorWithStats(inv))}
              className="text-red-600 hover:bg-red-50"
              title="Hapus"
            >
              <Trash2 className="size-3.5" />
            </Button>
            </>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
});

/* Sesi AE-63 phase3 P3.1 — Virtualized list container. useVirtualizer kasih
 * absolute positioning per row, scrollable parent. estimateSize 64px (2 line
 * info: nama + NIK/email row). overscan 8 row supaya scroll smooth saat user
 * fling cepat di tablet.
 *
 * Layout:
 *  - outer: rounded card border, fixed max-height supaya scroll predictable
 *  - header (sticky-like via flex order; sebenarnya di luar scroll, di atasnya)
 *  - body: ref=parentRef, overflow-auto (both axis untuk small screens),
 *    inner div height=totalSize untuk maintain scrollbar
 *  - virtual row: absolute, translateY (transform GPU-cheap) */
function VirtualInvestorList({
  investors,
  canManage,
  onEdit,
  onDelete,
  highlightedId,
  docCounts,
  onDocs,
  onOpen,
}: {
  investors: InvestorRowView[];
  canManage: boolean;
  onEdit: (inv: InvestorWithStats) => void;
  onDelete: (inv: InvestorWithStats) => void;
  highlightedId?: string | null;
  /** Sesi AE-264 — null = bukan owner, tombol Dokumen disembunyikan. */
  docCounts: Record<string, number> | null;
  onDocs: (p: { id: string; fullName: string }) => void;
  onOpen: (id: string) => void;
}) {
  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: investors.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 64,
    overscan: 8,
  });

  return (
    <div className="rounded-lg border border-neutral-200 bg-white shadow-sm">
      {/* Header (di luar scroll body supaya selalu visible) */}
      <div
        role="row"
        className={cn(
          "hidden border-b border-neutral-200 bg-neutral-50 text-left text-sm font-semibold text-neutral-600 lg:grid",
          INVESTOR_COLS,
        )}
      >
        <div role="columnheader" className="px-3 py-2.5">
          Nama
        </div>
        <div role="columnheader" className="px-3 py-2.5 text-right">
          Modal
        </div>
        <div
          role="columnheader"
          className="px-3 py-2.5"
          title="Modal investor ini dibanding total modal semua investor aktif — bukan persen saham resmi (lihat tab Mutasi Saham)"
        >
          Porsi Modal
        </div>
        <div role="columnheader" className="px-3 py-2.5 text-right">
          Bagi Hasil Tahun Ini
        </div>
        <div role="columnheader" className="px-3 py-2.5">
          Status
        </div>
        <div role="columnheader" className="px-3 py-2.5 text-right">
          Aksi
        </div>
      </div>
      {/* Body — virtualized */}
      <div
        ref={parentRef}
        role="rowgroup"
        className="max-h-[600px] overflow-auto"
      >
        <div
          style={{
            height: virtualizer.getTotalSize(),
            width: "100%",
            position: "relative",
          }}
        >
          {virtualizer.getVirtualItems().map((vRow) => {
            const inv = investors[vRow.index];
            if (!inv) return null;
            return (
              <div
                key={vRow.key}
                data-index={vRow.index}
                ref={virtualizer.measureElement}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  transform: `translateY(${vRow.start}px)`,
                }}
              >
                <InvestorRow
                  inv={inv}
                  canManage={canManage}
                  onEdit={onEdit}
                  onDelete={onDelete}
                  docCount={docCounts ? docCounts[inv.id] ?? 0 : null}
                  onDocs={onDocs}
                  onOpen={onOpen}
                  highlighted={highlightedId === inv.id}
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Sesi AE-268 — jujur saat gagal: jangan tampilkan "Belum ada …" kalau
 * sebenarnya datanya tidak terbaca. */
function LoadError({
  what,
  error,
  onRetry,
}: {
  what: string;
  error: unknown;
  onRetry: () => void;
}) {
  return (
    <div className="rounded-lg border border-danger-500/40 bg-danger-100 p-6 text-center">
      <p className="text-sm font-semibold text-danger-600">{what} gagal dimuat</p>
      <p className="mt-1 text-xs text-danger-600">
        {error instanceof Error ? error.message : "Periksa koneksi internet, lalu coba lagi."}
      </p>
      <Button variant="outline" size="sm" className="mt-3" onClick={onRetry}>
        Coba lagi
      </Button>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  if (status === "active")
    return <Badge variant="success">Aktif</Badge>;
  if (status === "exited") return <Badge variant="danger">Keluar</Badge>;
  return <Badge variant="neutral">Tidak aktif</Badge>;
}

function StatTile({
  icon: Icon,
  label,
  value,
  sub,
  tone = "neutral",
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  sub: string;
  tone?: "neutral" | "primary" | "amber";
}) {
  const cls =
    tone === "primary"
      ? "border-mahakan-green-700/30 bg-gradient-to-br from-mahakan-green-50 to-white"
      : tone === "amber"
        ? "border-amber-300/40 bg-gradient-to-br from-amber-50 to-white"
        : "border-neutral-200 bg-white";
  const iconCls =
    tone === "primary"
      ? "bg-mahakan-green-100 text-mahakan-green-700"
      : tone === "amber"
        ? "bg-amber-100 text-amber-700"
        : "bg-neutral-100 text-neutral-700";
  return (
    <div className={`rounded-lg border p-3 ${cls}`}>
      <div className="flex items-start gap-2">
        <div className={`hidden shrink-0 rounded-md p-2 sm:block ${iconCls}`}>
          <Icon className="size-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[10px] font-medium uppercase tracking-wide text-neutral-600">
            {label}
          </p>
          {/* Sesi AE-268 — dulu truncate: angka rupiah terpotong "47 ditampi…". */}
          <p className="text-base font-bold leading-tight tabular-nums text-neutral-900 [overflow-wrap:anywhere] lg:text-lg">
            {value}
          </p>
          <p className="text-[11px] text-neutral-500">{sub}</p>
        </div>
      </div>
    </div>
  );
}


/* ─────────────────────────── DOKUMEN KONTRAK (AE-264) ─────────────────────────── */

function usePartyDocCounts(partyType: "investor" | "pengelola", enabled: boolean) {
  return useQuery({
    queryKey: ["party-doc-counts", partyType],
    queryFn: async () => {
      const res = await countPartyDocuments(partyType);
      if (!isOk(res)) throw new Error(res.error.message);
      return res.data;
    },
    enabled,
    staleTime: 60 * 1000,
  });
}

/** Buka folder Drive berisi semua kontrak. Tab dibuka lebih dulu (sinkron
 * dengan klik) supaya tidak diblokir pemblokir pop-up saat menunggu server. */
function ContractsFolderButton() {
  const [loading, setLoading] = useState(false);
  async function open() {
    const tab = window.open("", "_blank");
    setLoading(true);
    const res = await getContractsFolderLink();
    setLoading(false);
    if (!isOk(res)) {
      tab?.close();
      toast.error(res.error.message);
      return;
    }
    if (tab) tab.location.href = res.data.url;
    else window.location.href = res.data.url;
  }
  return (
    <Button variant="outline" onClick={open} loading={loading}>
      <FolderOpen className="mr-1.5 size-4" aria-hidden /> Folder kontrak
    </Button>
  );
}
