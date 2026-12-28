"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Mail,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Skeleton,
  toast,
} from "@/components/ui";
// Direct imports (not via barrel) so client bundle doesn't see server-only
// deps from actions.ts → @/lib/email/send.
import {
  listApprovalCodes,
  revokeApprovalCode,
  sendTestEmail,
  verifyEmailConfig,
} from "@/features/approval-codes/actions";
import { isOk, type ApprovalCode } from "@/features/approval-codes/types";

const ACTION_LABEL: Record<string, string> = {
  "pos.transaction.void": "Void",
  "pos.transaction.refund": "Refund",
};

type CodeStatus = "active" | "consumed" | "revoked" | "expired";

function deriveStatus(code: ApprovalCode): CodeStatus {
  if (code.consumedAt) return "consumed";
  if (code.revokedAt) return "revoked";
  if (new Date(code.expiresAt).getTime() < Date.now()) return "expired";
  return "active";
}

function fmtTime(d: Date | string): string {
  return new Intl.DateTimeFormat("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Jakarta",
  }).format(new Date(d));
}

function fmtDateTime(d: Date | string): string {
  return new Intl.DateTimeFormat("id-ID", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Jakarta",
  }).format(new Date(d));
}

export function ApprovalCodesPanel() {
  const [rows, setRows] = useState<ApprovalCode[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [diagnostic, setDiagnostic] = useState<{
    provider: string;
    ok: boolean;
    error?: string;
    errorCode?: string;
    gmailUser?: string | null;
    hasAppPassword?: boolean;
  } | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);

  async function load() {
    setLoading(true);
    const res = await listApprovalCodes(50);
    if (isOk(res)) setRows(res.data);
    setLoading(false);
  }

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    void load();
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  const stats = useMemo(() => {
    if (!rows) return { active: 0, consumed: 0, expired: 0, revoked: 0 };
    let active = 0,
      consumed = 0,
      expired = 0,
      revoked = 0;
    for (const r of rows) {
      const s = deriveStatus(r);
      if (s === "active") active++;
      else if (s === "consumed") consumed++;
      else if (s === "expired") expired++;
      else if (s === "revoked") revoked++;
    }
    return { active, consumed, expired, revoked };
  }, [rows]);

  async function runDiagnostic() {
    setDiagnosing(true);
    const r = await verifyEmailConfig();
    setDiagnosing(false);
    if (!isOk(r)) {
      toast.error(r.error.message);
      setDiagnostic(null);
      return;
    }
    setDiagnostic(r.data);
    if (r.data.ok) {
      toast.success(`Email config OK — provider: ${r.data.provider}`);
    } else {
      toast.error(`Email config bermasalah — ${r.data.errorCode ?? r.data.error}`);
    }
  }

  async function handleSendTest() {
    setSendingTest(true);
    const r = await sendTestEmail();
    setSendingTest(false);
    if (!isOk(r)) {
      toast.error(r.error.message);
      return;
    }
    if (r.data.mode === "sent") {
      toast.success(
        `Test email terkirim ke ${r.data.targetMasked} (${r.data.provider})`,
      );
    } else if (r.data.mode === "logged") {
      toast.info("Dev mode — cek server console");
    } else {
      toast.error(
        `Gagal kirim: ${r.data.errorCode ?? "UNKNOWN"} — ${r.data.error ?? ""}`,
      );
    }
  }

  async function handleRevoke(id: string) {
    if (revokingId) return;
    setRevokingId(id);
    const res = await revokeApprovalCode(id);
    setRevokingId(null);
    if (!isOk(res)) {
      toast.error(res.error.message);
      return;
    }
    toast.success("Kode di-revoke");
    await load();
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle>
              <ShieldCheck className="mr-2 inline size-5" aria-hidden /> Approval
              Codes (Void / Refund)
            </CardTitle>
            <CardDescription>
              Kode 6-digit yang dikirim ke email Owner saat staff minta approval
              void/refund. Owner-only.
            </CardDescription>
          </div>
          <Button variant="ghost" size="sm" onClick={() => void load()}>
            <RefreshCw className="size-4" /> Refresh
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        <div className="mb-4 rounded-md border border-neutral-200 bg-neutral-50 p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-medium text-neutral-700">
              <Mail className="size-4" aria-hidden /> Diagnostic Email
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void runDiagnostic()}
                disabled={diagnosing}
              >
                {diagnosing ? "Mengecek..." : "Cek Konfigurasi"}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleSendTest()}
                disabled={sendingTest}
              >
                <Send className="size-3.5" />
                {sendingTest ? "Mengirim..." : "Kirim Test Email"}
              </Button>
            </div>
          </div>
          {diagnostic ? (
            <div className="space-y-2 text-xs">
              {diagnostic.gmailUser ? (
                <div className="flex items-start gap-2 rounded-md bg-white/60 px-2 py-1.5">
                  <Mail
                    className="mt-0.5 size-3.5 shrink-0 text-neutral-500"
                    aria-hidden
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-[10px] uppercase tracking-wide text-neutral-500">
                      GMAIL_USER (akun yang authenticate)
                    </p>
                    <p className="break-all font-mono text-xs font-medium text-neutral-900">
                      {diagnostic.gmailUser}
                    </p>
                    <p className="mt-0.5 text-[10px] text-neutral-500">
                      App Password harus generate dari akun INI persis. Mismatch
                      = AUTH_FAILED.
                    </p>
                  </div>
                </div>
              ) : null}
              {diagnostic.ok ? (
                <div className="flex items-start gap-2 text-mahakan-green-900">
                  <CheckCircle2
                    className="mt-0.5 size-4 shrink-0"
                    aria-hidden
                  />
                  <span>
                    Provider <strong>{diagnostic.provider}</strong> aktif dan
                    auth valid. Approval code akan terkirim normal.
                  </span>
                </div>
              ) : (
                <div className="flex items-start gap-2 text-danger-500">
                  <AlertTriangle
                    className="mt-0.5 size-4 shrink-0"
                    aria-hidden
                  />
                  <div className="min-w-0">
                    <p className="font-medium">
                      Provider <strong>{diagnostic.provider}</strong> bermasalah
                      ({diagnostic.errorCode ?? "UNKNOWN"})
                    </p>
                    {diagnostic.error ? (
                      <p className="mt-1 break-words font-mono text-[10px] text-neutral-600">
                        {diagnostic.error}
                      </p>
                    ) : null}
                    <p className="mt-2 text-neutral-700">
                      {diagnostic.errorCode === "AUTH_FAILED" ? (
                        <>
                          <strong>3 hal yang harus dicek:</strong>
                          <br />
                          1. App Password di-generate dari akun{" "}
                          <span className="font-mono">
                            {diagnostic.gmailUser ?? "GMAIL_USER"}
                          </span>{" "}
                          (BUKAN dari akun lain).
                          <br />
                          2. App Password di Vercel env benar — re-paste 16-char
                          yang ke-copy waktu generate (kalau gak yakin,
                          re-generate baru di myaccount.google.com/apppasswords
                          dan paste ulang).
                          <br />
                          3. <strong>Setelah update env, redeploy</strong>{" "}
                          (Vercel Dashboard → Deployments → ... → Redeploy)
                          supaya value baru kepake.
                        </>
                      ) : diagnostic.errorCode === "CONNECTION_TIMEOUT" ? (
                        "Vercel function timeout sebelum SMTP handshake. Coba ulang sekali — biasanya cold start. Persistent → cek firewall."
                      ) : diagnostic.errorCode === "RATE_LIMITED" ? (
                        "Gmail rate-limit account. Tunggu 1-2 jam atau reset App Password."
                      ) : (
                        "Cek Vercel deployment logs untuk stack trace lengkap."
                      )}
                    </p>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <p className="text-[11px] text-neutral-500">
              Tap &ldquo;Cek Konfigurasi&rdquo; untuk verifikasi auth tanpa kirim
              email, atau &ldquo;Kirim Test Email&rdquo; untuk email beneran ke
              email Owner.
            </p>
          )}
        </div>

        <div className="mb-3 flex flex-wrap gap-2 text-xs">
          <Badge variant="success">Aktif: {stats.active}</Badge>
          <Badge variant="info">Consumed: {stats.consumed}</Badge>
          <Badge variant="warning">Kedaluwarsa: {stats.expired}</Badge>
          <Badge variant="danger">Revoked: {stats.revoked}</Badge>
        </div>

        {loading ? (
          <div className="space-y-2">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        ) : !rows || rows.length === 0 ? (
          <p className="rounded-md bg-neutral-50 p-4 text-center text-sm text-neutral-500">
            Belum ada approval code di-issue.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-neutral-200 bg-neutral-50 text-xs uppercase tracking-wide text-neutral-500">
                <tr>
                  <th className="px-3 py-2 text-left">Waktu</th>
                  <th className="px-3 py-2 text-left">Aksi</th>
                  <th className="px-3 py-2 text-left">Kode</th>
                  <th className="px-3 py-2 text-left">Status</th>
                  <th className="px-3 py-2 text-left">Expiry</th>
                  <th className="px-3 py-2 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {rows.map((r) => {
                  const status = deriveStatus(r);
                  return (
                    <tr key={r.id} className="hover:bg-neutral-50">
                      <td className="px-3 py-3 text-xs text-neutral-700">
                        {fmtDateTime(r.createdAt)}
                      </td>
                      <td className="px-3 py-3 text-sm">
                        {ACTION_LABEL[r.actionType] ?? r.actionType}
                      </td>
                      <td className="px-3 py-3 font-mono text-xs">
                        {r.codeFirstTwo}…
                      </td>
                      <td className="px-3 py-3 text-xs">
                        <StatusBadge status={status} />
                      </td>
                      <td className="px-3 py-3 text-xs text-neutral-600">
                        {fmtTime(r.expiresAt)} WIB
                      </td>
                      <td className="px-3 py-3 text-right">
                        {status === "active" ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={revokingId === r.id}
                            onClick={() => void handleRevoke(r.id)}
                          >
                            <ShieldX className="size-3.5" />
                            {revokingId === r.id ? "..." : "Revoke"}
                          </Button>
                        ) : (
                          <span className="text-neutral-400 text-xs">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function StatusBadge({ status }: { status: CodeStatus }) {
  if (status === "active") {
    return (
      <Badge variant="success">
        <ShieldCheck className="size-3" aria-hidden /> Aktif
      </Badge>
    );
  }
  if (status === "consumed") {
    return (
      <Badge variant="info">
        <ShieldCheck className="size-3" aria-hidden /> Consumed
      </Badge>
    );
  }
  if (status === "revoked") {
    return (
      <Badge variant="danger">
        <ShieldX className="size-3" aria-hidden /> Revoked
      </Badge>
    );
  }
  return (
    <Badge variant="warning">
      <ShieldAlert className="size-3" aria-hidden /> Kedaluwarsa
    </Badge>
  );
}
