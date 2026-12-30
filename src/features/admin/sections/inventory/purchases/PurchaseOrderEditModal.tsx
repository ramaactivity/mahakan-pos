"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Lock, Plus, Trash2 } from "lucide-react";
import {
  Button,
  Combobox,
  DatePicker,
  Input,
  Modal,
  Select,
  Skeleton,
  toast,
  type ComboboxGroup,
} from "@/components/ui";
import {
  getPurchaseEditContext,
  isOk,
  PAYMENT_TERM_MAX_DAYS,
  paymentTermOnSwitchToTop,
  resolvePaymentTermDays,
  sanitizePaymentTermInput,
  updatePurchaseOrder,
  type PaymentMethod,
  type PurchaseDetail,
} from "@/features/purchases";
import { isLineTotalConsistent } from "@/features/purchases/line-total";
import {
  listAtomicIngredients,
  isOk as inventoryIsOk,
  type Ingredient,
} from "@/features/inventory";
import {
  listSuppliers,
  isOk as suppliersIsOk,
  type Supplier,
} from "@/features/suppliers";
import { formatRupiah } from "@/lib/format";
import {
  buildUnitSelectOptions,
  CANONICAL_UNIT_PRESETS,
  displayUnit,
  type IngredientPackConversion,
} from "@/lib/unit-conversion";
import {
  PurchaseReceiptsField,
  type PurchaseReceipt,
} from "./PurchaseReceiptsField";
import {
  applyQtyChange,
  applyTotalChange,
  applyUnitChange,
  applyUnitCostChange,
  dueDateLabel,
  formatPurchaseQty,
  parsePurchaseQty,
  parseRupiahSafe,
  todayJakartaIso,
  effectiveLineTotal,
  parseTotalRupiah,
} from "./purchase-line-helpers";
import { cn } from "@/lib/utils";

/**
 * Sesi AE-188 — Edit PO (permintaan owner).
 *
 * Alur yang dilayani: PIC Operasional sering harus memproses penerimaan
 * barang sebelum nota/harga final datang, jadi PO dibuat dengan harga Rp 0
 * dulu. Modal ini yang dipakai mengisi harga aslinya begitu nota datang —
 * dan server ikut merapikan nilai GR, pengeluaran kas, serta jurnalnya.
 *
 * Sesi AE-200 — daftar bahan, qty, satuan, dan supplier SEKARANG boleh diubah
 * walau barang sudah diterima. Dulu terkunci, dan karena di outlet ini barang
 * selalu diterima sebelum notanya datang, kuncinya berarti kemampuan itu tidak
 * pernah bisa dipakai (0 dari 253 pembelian bebas diedit).
 *
 * `priceOnly` dari server sekarang hanya berarti "PO ini sudah punya
 * penerimaan", yang dipakai untuk memilih peringatan yang ditampilkan: setiap
 * perubahan akan merapikan baris penerimaan + jurnalnya, bukan cuma harga.
 */

const PAYMENT_OPTIONS: Array<{ value: PaymentMethod; label: string }> = [
  { value: "cash", label: "Cash" },
  { value: "transfer_bca", label: "Transfer BCA" },
  { value: "transfer_bri", label: "Transfer BRI" },
  { value: "transfer_other", label: "Transfer lain" },
  { value: "top", label: "TOP (kredit)" },
];

interface EditRow {
  /** purchase_items.id — null untuk baris yang baru ditambah di layar ini. */
  itemId: string | null;
  key: string;
  ingredientId: string;
  /** Nama snapshot dari server, dipakai saat bahan tak lagi ada di master. */
  nameSnapshot: string;
  qty: string;
  unit: string;
  /** Nilai `unit_override` apa adanya dari server. Dipakai saat mode
   * harga-saja supaya satuan dikirim balik persis seperti tersimpan —
   * lihat catatan di `onSubmit`. */
  originalUnitOverride: string | null;
  unitCost: string;
  total: string;
  inputMode: "unit" | "total";
  purchaseRequestItemId: string | null;
}

function newRow(): EditRow {
  return {
    itemId: null,
    key: Math.random().toString(36).slice(2),
    ingredientId: "",
    nameSnapshot: "",
    qty: "",
    unit: "",
    originalUnitOverride: null,
    unitCost: "",
    total: "",
    inputMode: "unit",
    purchaseRequestItemId: null,
  };
}

function rowsFromDetail(detail: PurchaseDetail): EditRow[] {
  return detail.items.map((it) => {
    const qtyValue = Number(it.qtyDecimal ?? it.qty);
    const qty = Number.isFinite(qtyValue) ? qtyValue : it.qty;

    /* Sesi AE-217 — muat kembali TOTAL BAYAR yang benar-benar tersimpan.
     *
     * Sebelumnya baris selalu dimuat sebagai `qty × harga` dalam mode "unit",
     * jadi PO yang totalnya diketik dari nota diam-diam kehilangan sisa
     * pembulatan begitu layar ini dibuka lalu disimpan lagi — tanpa ada
     * seorang pun mengubah angkanya.
     *
     * Mode "total" dipasang HANYA kalau nilai tersimpan memang berbeda dari
     * hasil kali DAN masih berpasangan wajar. Data lama yang di luar toleransi
     * sengaja jatuh balik ke perilaku lama supaya layar ini tidak berubah jadi
     * pintu yang menolak PO yang kemarin masih bisa diedit. */
    const derived = Math.round(qty * it.unitCost);
    const stored = Number(it.totalCost);
    const fromNota =
      Number.isFinite(stored) &&
      stored !== derived &&
      isLineTotalConsistent({
        qty,
        unitCost: it.unitCost,
        totalCost: stored,
      });

    return {
      itemId: it.id,
      key: it.id,
      ingredientId: it.ingredientId,
      nameSnapshot: it.ingredientNameSnapshot,
      qty: formatPurchaseQty(qty),
      unit: it.unitOverride ?? it.unitSnapshot,
      originalUnitOverride: it.unitOverride ?? null,
      unitCost: String(it.unitCost),
      total: String(fromNota ? stored : derived),
      inputMode: (fromNota ? "total" : "unit") as "unit" | "total",
      purchaseRequestItemId: it.purchaseRequestItemId ?? null,
    };
  });
}

interface PurchaseOrderEditModalProps {
  open: boolean;
  purchaseId: string | null;
  onClose: () => void;
  onSaved: () => void;
}

export function PurchaseOrderEditModal({
  open,
  purchaseId,
  onClose,
  onSaved,
}: PurchaseOrderEditModalProps) {
  const [loading, setLoading] = useState(true);
  const [blockedReason, setBlockedReason] = useState<string | null>(null);
  const [priceOnly, setPriceOnly] = useState(false);
  const [goodsReceiptCount, setGoodsReceiptCount] = useState(0);
  /* Hutang yang sudah lunas: kas & jurnal pelunasannya ikut nilai nota. */
  const [settled, setSettled] = useState(false);
  const [cogsClosedYm, setCogsClosedYm] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [ingredientList, setIngredientList] = useState<Ingredient[]>([]);
  const [supplierList, setSupplierList] = useState<Supplier[]>([]);

  const [supplierId, setSupplierId] = useState<string | null>(null);
  const [purchaseDate, setPurchaseDate] = useState(todayJakartaIso());
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("cash");
  const [loadedMethod, setLoadedMethod] = useState<PaymentMethod | null>(null);
  const [paymentTerm, setPaymentTerm] = useState("0");
  /* Metode render sebelumnya — pembeda "metode berpindah" vs "tempo diketik". */
  const prevPaymentMethodRef = useRef<PaymentMethod>("cash");
  const [invoiceNo, setInvoiceNo] = useState("");
  const [notes, setNotes] = useState("");
  /* Sesi AE-209 — bukti nota. Yang tersimpan di DB cuma URL-nya, jadi bukti
   * lama diberi label urut; yang di-upload di sesi ini pakai nama file asli. */
  const [receipts, setReceipts] = useState<PurchaseReceipt[]>([]);
  const [rows, setRows] = useState<EditRow[]>([]);
  const [originalTotal, setOriginalTotal] = useState(0);

  useEffect(() => {
    if (!open || !purchaseId) return;
    let cancelled = false;
    /* eslint-disable react-hooks/set-state-in-effect */
    setLoading(true);
    setBlockedReason(null);
    setSubmitting(false);
    setSettled(false);
    setReason("");
    setReasonError(false);
    /* eslint-enable react-hooks/set-state-in-effect */
    void (async () => {
      const [ctxRes, ingRes, supRes] = await Promise.all([
        getPurchaseEditContext(purchaseId),
        listAtomicIngredients({ activeOnly: true }),
        listSuppliers({ activeOnly: false }),
      ]);
      if (cancelled) return;
      if (inventoryIsOk(ingRes)) setIngredientList(ingRes.data.items);
      if (suppliersIsOk(supRes)) setSupplierList(supRes.data);
      if (!isOk(ctxRes)) {
        setBlockedReason(ctxRes.error.message);
        setLoading(false);
        return;
      }
      const { detail, priceOnly: po, blockedReason: reason } = ctxRes.data;
      setPriceOnly(po);
      setGoodsReceiptCount(ctxRes.data.goodsReceiptCount);
      setSettled(ctxRes.data.settled);
      setCogsClosedYm(ctxRes.data.cogsClosedYm);
      setBlockedReason(reason);
      setSupplierId(detail.supplierId);
      setPurchaseDate(detail.purchaseDate);
      setPaymentMethod(detail.paymentMethod);
      setLoadedMethod(detail.paymentMethod);
      /* Sinkronkan ref supaya effect di bawah tidak menganggap load PO
       * sebagai "user memindah metode" lalu menimpa tempo tersimpan. */
      prevPaymentMethodRef.current = detail.paymentMethod;
      setPaymentTerm(String(detail.paymentTermDays ?? 0));
      setInvoiceNo(detail.invoiceNo ?? "");
      setNotes(detail.notes ?? "");
      const savedUrls =
        detail.receiptImageUrls && detail.receiptImageUrls.length > 0
          ? detail.receiptImageUrls
          : detail.receiptImageUrl
            ? [detail.receiptImageUrl]
            : [];
      setReceipts(
        savedUrls.map((url, i) => ({ url, name: `Bukti ${i + 1}` })),
      );
      setRows(rowsFromDetail(detail));
      setOriginalTotal(Number(detail.totalAmount));
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, purchaseId]);

  const ingredientById = useMemo(() => {
    const m = new Map<string, Ingredient>();
    for (const ing of ingredientList) m.set(ing.id, ing);
    return m;
  }, [ingredientList]);

  /* Sesi AE-217 — satu sumber dengan rincian per baris & angka yang dikirim
   * ke server: uang baris ikut TOTAL BAYAR kalau staff mengetiknya. */
  const total = useMemo(
    () => rows.reduce((sum, r) => sum + effectiveLineTotal(r), 0),
    [rows],
  );

  /* Sesi AE-190 — tanggal jatuh tempo hasil tempo yang sedang diketik. */
  const dueLabel = useMemo(
    () =>
      paymentMethod === "top" ? dueDateLabel(purchaseDate, paymentTerm) : null,
    [paymentMethod, purchaseDate, paymentTerm],
  );

  const patchRow = useCallback(
    (key: string, fn: (r: EditRow) => EditRow) => {
      setRows((prev) => prev.map((r) => (r.key === key ? fn(r) : r)));
    },
    [],
  );

  /* Non-TOP dipaksa tempo 0 (mirror aturan server); pindah ke TOP menyodorkan
   * default sekali saja.
   *
   * Sesi AE-190 — dulu effect ini juga bergantung pada `paymentTerm`, jadi
   * setiap kali field dikosongkan untuk diketik ulang ia langsung diisi balik
   * "7" — tempo terasa terkunci. Validasi angka final pindah ke submit. */
  useEffect(() => {
    if (prevPaymentMethodRef.current === paymentMethod) return;
    prevPaymentMethodRef.current = paymentMethod;
    /* eslint-disable react-hooks/set-state-in-effect */
    if (paymentMethod === "top") {
      setPaymentTerm((cur) => paymentTermOnSwitchToTop(cur));
    } else {
      setPaymentTerm("0");
    }
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [paymentMethod]);

  async function onSubmit() {
    if (submitting || !purchaseId) return;
    const bail = (msg: string) => {
      toast.error(msg);
    };

    const items: Array<{
      id: string | null;
      ingredientId: string;
      qty: number;
      unitCost: number;
      unit: string | null;
      /* Sesi AE-217 — Total Bayar dari nota. Server memakai ini sebagai uang
       * resmi baris, bukan menghitung ulang `qty × harga`. */
      totalCost: number;
      purchaseRequestItemId: string | null;
    }> = [];
    for (const r of rows) {
      const untouched =
        !r.ingredientId && r.qty.trim() === "" && r.unitCost.trim() === "";
      if (untouched) continue;
      if (!r.ingredientId) {
        bail("Setiap baris wajib pilih bahan");
        return;
      }
      const qty = parsePurchaseQty(r.qty);
      if (!Number.isFinite(qty) || qty <= 0) {
        bail("Qty tidak valid pada salah satu baris");
        return;
      }
      const cost = parseRupiahSafe(r.unitCost);
      if (cost < 0) {
        bail("Harga tidak boleh negatif");
        return;
      }
      const ing = ingredientById.get(r.ingredientId);
      const masterUnit = ing?.unit ?? "";
      const chosen = r.unit?.trim() || masterUnit;
      /* Mode harga-saja: satuan dikunci server, jadi kirim balik PERSIS
       * seperti tersimpan. Menghitung ulang di sini berbahaya — kalau
       * bahannya sudah dinonaktifkan ia tidak ada di daftar master
       * (`activeOnly`), `masterUnit` jadi "" dan override null berubah jadi
       * non-null → server menolak UNIT_LOCKED, memblokir justru alur
       * isi-harga-belakangan yang jadi alasan fitur ini ada. */
      items.push({
        id: r.itemId,
        ingredientId: r.ingredientId,
        qty,
        unitCost: cost,
        totalCost: effectiveLineTotal(r),
        /* Simpan override hanya kalau beda dari master — sama dengan
         * Catat Pembelian, supaya tampilan jatuh ke unitSnapshot historis. */
        unit:
          chosen && chosen !== masterUnit ? chosen : null,
        purchaseRequestItemId: r.purchaseRequestItemId,
      });
    }
    if (items.length === 0) {
      bail("Minimal 1 baris bahan");
      return;
    }
    const ids = items.map((i) => i.ingredientId);
    if (new Set(ids).size !== ids.length) {
      bail("Bahan duplikat dalam 1 PO — gabungkan jadi 1 baris");
      return;
    }
    const termCheck = resolvePaymentTermDays(
      paymentTerm,
      paymentMethod === "top",
    );
    if (!termCheck.ok) {
      bail(termCheck.message);
      return;
    }

    if (settled && reason.trim().length < 5) {
      /* Pesan di kolomnya, bukan toast di pojok layar (Proximity). */
      setReasonError(true);
      document.getElementById("alasan-revisi")?.focus();
      return;
    }

    setSubmitting(true);
    const res = await updatePurchaseOrder({
      id: purchaseId,
      supplierId,
      purchaseDate,
      paymentMethod,
      paymentTermDays: termCheck.days,
      invoiceNo: invoiceNo.trim() || null,
      notes: notes.trim() || null,
      receiptImageUrls:
        receipts.length > 0 ? receipts.map((r) => r.url) : null,
      ...(settled ? { reason: reason.trim() } : {}),
      items,
    });
    setSubmitting(false);
    if (!isOk(res)) {
      bail(res.error.message);
      return;
    }
    const d = res.data;
    if (d.settledAmount !== null) {
      toast.success(
        d.totalAmount === originalTotal
          ? `Revisi tersimpan. Nominal bayar ${formatRupiah(d.settledAmount)}`
          : `Revisi tersimpan. Nominal bayar ${formatRupiah(originalTotal)} → ${formatRupiah(d.settledAmount)}`,
      );
      onSaved();
      return;
    }
    const extras: string[] = [];
    if (d.receiptsResynced > 0)
      extras.push(`${d.receiptsResynced} penerimaan disesuaikan`);
    if (d.expensesTouched > 0)
      extras.push(`${d.expensesTouched} pengeluaran kas diperbarui`);
    toast.success(
      `PO tersimpan — total ${formatRupiah(d.totalAmount)}${
        extras.length > 0 ? ` (${extras.join(", ")})` : ""
      }`,
    );
    onSaved();
  }

  const locked = blockedReason !== null;
  const totalChanged = total !== originalTotal;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={settled ? "Revisi Nota Hutang" : "Edit PO"}
      description={
        settled
          ? "Betulkan isi nota yang sudah lunas: bahan, qty, harga, supplier, atau nomor nota."
          : "Ubah PO yang sudah tersimpan — termasuk mengisi harga yang tadinya Rp 0."
      }
      size="full"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            {locked ? "Tutup" : "Batal"}
          </Button>
          {!locked ? (
            <Button onClick={onSubmit} loading={submitting} disabled={loading}>
              {settled ? "Simpan Revisi" : "Simpan Perubahan"}
            </Button>
          ) : null}
        </>
      }
    >
      {loading ? (
        <div className="space-y-2" role="status" aria-label="Memuat">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : locked ? (
        <p className="rounded-md border border-warning-500/50 bg-warning-100/40 px-3 py-2.5 text-sm text-neutral-800">
          {blockedReason}
        </p>
      ) : (
        <div className="space-y-4">
          {settled ? (
            <div className="space-y-1 rounded-md border border-warning-300 bg-warning-50 px-3 py-2.5 text-sm text-neutral-800">
              <p className="font-semibold text-warning-700">
                Nota ini sudah lunas. Nominal bayarnya ikut total nota.
              </p>
              <p className="text-xs leading-relaxed">
                Kas dan jurnal pelunasannya ikut disesuaikan. Tanggal bayar dan
                rekeningnya tetap.
              </p>
            </div>
          ) : priceOnly ? (
            <div className="rounded-md border border-warning-300 bg-warning-50 px-3 py-2.5 text-sm">
              <p className="flex items-center gap-1.5 font-semibold text-warning-700">
                <Lock className="size-4" aria-hidden /> Barang sudah diterima —
                perubahan ikut merapikan catatan penerimaan
              </p>
              <p className="mt-1 text-[12px] leading-relaxed text-neutral-800">
                PO ini punya {goodsReceiptCount} catatan penerimaan (GR). Daftar
                bahan, qty, satuan, supplier, dan metode pembayaran{" "}
                <strong>boleh diubah</strong> — begitu disimpan, qty yang
                diterima disetel mengikuti PO ini, lalu nilai penerimaan,
                pengeluaran kas, dan jurnalnya ikut disesuaikan otomatis.
                Periksa lagi sebelum simpan: ini mengubah catatan yang sudah
                masuk laporan.
              </p>
            </div>
          ) : (
            <p className="rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs text-neutral-700">
              PO ini belum ada penerimaan barang, jadi semuanya masih bebas
              diubah. Harga boleh dibiarkan <strong>Rp 0</strong> dulu supaya
              PIC Operasional bisa memproses Terima Barang — nanti tinggal
              buka layar ini lagi saat notanya datang.
            </p>
          )}

          <div className="grid gap-3 md:grid-cols-2">
            <DatePicker
              label={settled ? "Tanggal Nota" : "Tanggal PO"}
              value={purchaseDate}
              onChange={(v) => setPurchaseDate(v ?? todayJakartaIso())}
              clearable={false}
            />
            <Combobox
              label="Supplier"
              placeholder="Pilih supplier"
              searchPlaceholder="Cari supplier…"
              clearable
              groups={[
                {
                  label: "",
                  options: supplierList.map((s) => ({
                    value: s.id,
                    label: s.name,
                    hint:
                      s.defaultPaymentTermDays > 0
                        ? `TOP ${s.defaultPaymentTermDays}h`
                        : "Cash",
                  })),
                } satisfies ComboboxGroup,
              ]}
              value={supplierId}
              onChange={(v) => setSupplierId(v)}
            />
          </div>

          {/* Nota lunas: metode & tempo sudah tidak menentukan apa-apa, jadi
              tidak ditampilkan (Hick). Nilainya tetap dikirim apa adanya. */}
          <div className={cn("grid gap-3", !settled && "md:grid-cols-3")}>
            {settled ? null : (
              <>
                <Select
                  label="Metode Pembayaran"
                  options={[
                    ...PAYMENT_OPTIONS,
                    /* Sesi AE-257 — hanya muncul untuk nota yang memang sudah
                     * Saldo Kurir; server menolak memindahkan nota lain ke sini. */
                    ...(loadedMethod === "courier"
                      ? [{ value: "courier" as const, label: "Saldo Kurir (Daily Market)" }]
                      : []),
                  ].map((p) => ({
                    value: p.value,
                    label: p.label,
                  }))}
                  value={paymentMethod}
                  onValueChange={(v) => setPaymentMethod(v as PaymentMethod)}
                />
                <Input
                  label="TOP (hari)"
                  type="text"
                  inputMode="numeric"
                  placeholder="mis. 14"
                  value={paymentTerm}
                  onChange={(e) =>
                    setPaymentTerm(sanitizePaymentTermInput(e.target.value))
                  }
                  disabled={paymentMethod !== "top"}
                  hint={
                    paymentMethod !== "top"
                      ? "Hanya aktif untuk TOP"
                      : dueLabel
                        ? `Jatuh tempo: ${dueLabel} — cocokkan dengan faktur`
                        : `Jatuh tempo = tanggal PO + sekian hari (1–${PAYMENT_TERM_MAX_DAYS})`
                  }
                />
              </>
            )}
            <Input
              label="No. Invoice"
              placeholder="mis. INV-2026-0042"
              value={invoiceNo}
              onChange={(e) => setInvoiceNo(e.target.value)}
              hint="Biasanya baru ada saat nota datang"
            />
          </div>

          <Input
            label="Catatan"
            placeholder="mis. harga menyusul nota dari supplier"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />

          {/* Sesi AE-209 — nota fisik hampir selalu datang SESUDAH PO dibuat
           * (PO dibikin dulu dengan harga Rp 0). Jadi tempat menempelkan
           * buktinya harus ada di sini, bukan cuma di Catat Pembelian. */}
          <PurchaseReceiptsField
            value={receipts}
            onChange={setReceipts}
            purchaseDate={purchaseDate}
            disabled={submitting}
            label="Bukti Pembelian / Transfer (opsional)"
          />

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-neutral-900">
                Daftar Bahan
              </h3>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setRows((prev) => [...prev, newRow()])}
              >
                <Plus className="size-4" aria-hidden /> Tambah Bahan
              </Button>
            </div>
            <div className="space-y-3 rounded-md border border-neutral-200 p-2">
              <div className="hidden gap-2 px-1 pt-1 text-[10px] font-semibold uppercase tracking-wide text-neutral-500 md:grid md:grid-cols-[minmax(260px,2.2fr)_90px_120px_180px_180px_44px]">
                <span>Bahan</span>
                <span>QTY</span>
                <span>Satuan</span>
                <span>Harga / Satuan</span>
                <span>Total</span>
                <span />
              </div>
              {rows.map((row, idx) => {
                const ing = row.ingredientId
                  ? ingredientById.get(row.ingredientId)
                  : null;
                const qtyN = parsePurchaseQty(row.qty);
                const costN = parseRupiahSafe(row.unitCost);
                const hasQty = Number.isFinite(qtyN) && qtyN > 0;
                /* Sesi AE-217 — satu sumber dengan Total Pembelian. */
                const lineTotal = effectiveLineTotal(row);
                const ingredientPacks = (ing?.packConversions ??
                  null) as IngredientPackConversion[] | null;
                const { options: unitOptions, value: unit } =
                  buildUnitSelectOptions({
                    presets: CANONICAL_UNIT_PRESETS,
                    packLabels: [
                      ing?.unit ?? "",
                      ing?.unitBelanja ?? "",
                      ing?.unitTracking ?? "",
                      ...(ingredientPacks?.map((p) => p.unitLabel) ?? []),
                    ],
                    current: row.unit || ing?.unit || "",
                  });
                return (
                  <div key={row.key} className="rounded-md bg-neutral-50 p-2">
                    <div className="grid gap-2 md:grid-cols-[minmax(260px,2.2fr)_90px_120px_180px_180px_44px]">
                      {(
                        <Combobox
                          ariaLabel={`Bahan ${idx + 1}`}
                          placeholder="Pilih bahan…"
                          searchPlaceholder="Cari bahan…"
                          clearable={false}
                          groups={[
                            {
                              label: "",
                              options: ingredientList.map((i) => ({
                                value: i.id,
                                label: i.name,
                                hint: displayUnit(i.unit),
                                keywords: [i.section ?? "", i.unit],
                              })),
                            } satisfies ComboboxGroup,
                          ]}
                          value={row.ingredientId || null}
                          onChange={(v) =>
                            patchRow(row.key, (r) => ({
                              ...r,
                              ingredientId: v ?? "",
                              unit:
                                r.unit ||
                                displayUnit(
                                  (v ? ingredientById.get(v)?.unit : "") ?? "",
                                ),
                            }))
                          }
                        />
                      )}
                      <Input
                        aria-label={`QTY baris ${idx + 1}`}
                        placeholder="QTY"
                        type="text"
                        inputMode="decimal"
                        value={row.qty}
                                  onChange={(e) =>
                          patchRow(row.key, (r) => ({
                            ...r,
                            ...applyQtyChange(r, e.target.value),
                          }))
                        }
                      />
                      <Select
                        ariaLabel={`Satuan baris ${idx + 1}`}
                        options={unitOptions}
                        value={unit}
                        disabled={!ing}
                        onValueChange={(v) =>
                          patchRow(row.key, (r) => ({
                            ...r,
                            ...applyUnitChange(r, r.unit, v),
                            unit: v,
                          }))
                        }
                      />
                      <div className="relative">
                        <Input
                          aria-label={`Harga per ${unit || "unit"} baris ${idx + 1}`}
                          placeholder={row.inputMode === "total" ? "auto" : "0"}
                          type="text"
                          inputMode="numeric"
                          value={row.unitCost}
                          onChange={(e) =>
                            patchRow(row.key, (r) => ({
                              ...r,
                              ...applyUnitCostChange(r, e.target.value),
                            }))
                          }
                          className={cn(
                            "pr-16",
                            row.inputMode === "total" &&
                              "bg-neutral-100 text-neutral-600",
                          )}
                        />
                        <span
                          className={cn(
                            "pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
                            row.inputMode === "total"
                              ? "bg-neutral-200 text-neutral-500"
                              : "bg-mahakan-green-100 text-mahakan-green-900",
                          )}
                          aria-hidden
                        >
                          {row.inputMode === "total"
                            ? "auto"
                            : `per ${unit || "—"}`}
                        </span>
                      </div>
                      <div className="relative">
                        <Input
                          aria-label={`Total baris ${idx + 1}`}
                          placeholder={row.inputMode === "unit" ? "auto" : "0"}
                          type="text"
                          inputMode="numeric"
                          value={row.total}
                          onChange={(e) =>
                            patchRow(row.key, (r) => ({
                              ...r,
                              ...applyTotalChange(r, e.target.value),
                            }))
                          }
                          className={cn(
                            "pr-16",
                            row.inputMode === "unit" &&
                              "bg-neutral-100 text-neutral-600",
                          )}
                        />
                        <span
                          className={cn(
                            "pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
                            row.inputMode === "unit"
                              ? "bg-neutral-200 text-neutral-500"
                              : "bg-mahakan-green-100 text-mahakan-green-900",
                          )}
                          aria-hidden
                        >
                          {row.inputMode === "unit" ? "auto" : "total"}
                        </span>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setRows((prev) =>
                            prev.length <= 1
                              ? prev
                              : prev.filter((r) => r.key !== row.key),
                          )
                        }
                        aria-label="Hapus baris"
                        title="Hapus baris"
                        className="text-danger-500 hover:bg-danger-100"
                        disabled={rows.length <= 1}
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </Button>
                    </div>
                    {hasQty ? (
                      <p className="mt-1.5 flex flex-wrap items-center justify-end gap-x-3 pr-12 text-right font-mono text-xs text-neutral-700">
                        <span>
                          {formatPurchaseQty(qtyN)} {unit || "unit"} ×{" "}
                          {formatRupiah(costN)} ={" "}
                          <strong className="text-mahakan-green-900">
                            {formatRupiah(lineTotal)}
                          </strong>
                        </span>
                        {/* Sesi AE-217 — mode total: tunjukkan arah hitungan
                          * yang sebenarnya (Total ÷ QTY = Harga), sama persis
                          * dengan layar Catat Pembelian. Tanpa ini baris di
                          * atas terbaca meleset, karena harga satuan memang
                          * hasil pembagian yang dibulatkan. */}
                        {row.inputMode === "total" ? (
                          <span className="text-[11px] text-neutral-500">
                            ({formatRupiah(parseTotalRupiah(row.total))} ÷{" "}
                            {formatPurchaseQty(qtyN)} = {formatRupiah(costN)}/
                            {unit || "unit"})
                          </span>
                        ) : null}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-3 rounded-md bg-mahakan-green-100/40 px-3 py-2 text-sm">
            {totalChanged ? (
              <span className="font-mono text-xs text-neutral-600">
                sebelumnya {formatRupiah(originalTotal)} →
              </span>
            ) : null}
            <span className="font-semibold text-mahakan-green-900">
              {settled ? "Total nota & nominal bayar" : "Total PO"}:{" "}
              {formatRupiah(total)}
            </span>
          </div>

          {/* Muncul hanya saat relevan, tepat di bawah total penyebabnya. */}
          {cogsClosedYm && totalChanged ? (
            <p className="text-right text-xs text-neutral-700">
              HPP {cogsClosedYm.slice(5)}/{cogsClosedYm.slice(0, 4)} sudah
              ditutup. Selisih {formatRupiah(Math.abs(total - originalTotal))}{" "}
              masuk ke HPP bulan berikutnya yang belum ditutup.
            </p>
          ) : null}

          {settled ? (
            <Input
              id="alasan-revisi"
              label="Alasan Revisi (wajib)"
              placeholder="mis. harga di nota Rp 32.000, terketik Rp 23.000"
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setReasonError(false);
              }}
              error={reasonError ? "Isi alasannya, minimal 5 karakter" : undefined}
              maxLength={200}
              hint="Minimal 5 karakter. Tersimpan di log audit."
            />
          ) : null}
        </div>
      )}
    </Modal>
  );
}
