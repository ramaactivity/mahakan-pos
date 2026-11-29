"use client";

import { useCallback, useState, type ReactNode } from "react";
import { Button } from "./Button";
import { Input } from "./Input";
import { Modal } from "./Modal";

/**
 * Sesi AE-268 — in-app replacement for window.confirm / window.prompt.
 * Native dialogs can't be styled, can't show a clean summary of the amounts,
 * and are banned by the owner's UI rules. Usage mirrors the native calls:
 *
 *   const { confirm, ask, dialog } = useConfirm();
 *   if (!(await confirm({ title: "Bayar cicilan?", rows: [["Total", "Rp 1.000.000"]] }))) return;
 *   const reason = await ask({ title: "Batalkan distribusi?", inputLabel: "Alasan", minLength: 3 });
 *   …
 *   return <>{…}{dialog}</>;
 */

export type ConfirmRow = [label: string, value: ReactNode];

export interface ConfirmOptions {
  title: string;
  /** Plain sentence shown under the title. */
  message?: ReactNode;
  /** Label → value summary (amounts, names) shown as a compact table. */
  rows?: ConfirmRow[];
  /** Small note under the summary (consequence / irreversibility). */
  note?: ReactNode;
  confirmLabel?: string;
  tone?: "default" | "danger";
}

export interface AskOptions extends ConfirmOptions {
  inputLabel: string;
  placeholder?: string;
  minLength?: number;
}

type Pending = (ConfirmOptions & Partial<AskOptions>) & {
  withInput: boolean;
  resolve: (value: string | boolean | null) => void;
};

export function useConfirm() {
  const [pending, setPending] = useState<Pending | null>(null);
  const [text, setText] = useState("");

  const confirm = useCallback(
    (o: ConfirmOptions) =>
      new Promise<boolean>((resolve) =>
        setPending({ ...o, withInput: false, resolve: (v) => resolve(v === true) }),
      ),
    [],
  );

  const ask = useCallback((o: AskOptions) => {
    setText("");
    return new Promise<string | null>((resolve) =>
      setPending({
        ...o,
        withInput: true,
        resolve: (v) => resolve(typeof v === "string" ? v : null),
      }),
    );
  }, []);

  const close = (value: string | boolean | null) => {
    pending?.resolve(value);
    setPending(null);
  };

  const minLength = pending?.minLength ?? 0;
  const inputOk = !pending?.withInput || text.trim().length >= minLength;

  const dialog = (
    <Modal
      open={pending !== null}
      onClose={() => close(null)}
      title={pending?.title}
      size="md"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button variant="ghost" onClick={() => close(null)}>
            Batal
          </Button>
          <Button
            variant={pending?.tone === "danger" ? "destructive" : "primary"}
            disabled={!inputOk}
            onClick={() => close(pending?.withInput ? text.trim() : true)}
          >
            {pending?.confirmLabel ?? "Lanjutkan"}
          </Button>
        </div>
      }
    >
      {pending ? (
        <div className="space-y-4">
          {pending.message ? (
            <p className="text-sm text-neutral-700">{pending.message}</p>
          ) : null}
          {pending.rows && pending.rows.length > 0 ? (
            <dl className="divide-y divide-neutral-100 rounded-xl border border-neutral-200">
              {pending.rows.map(([label, value], i) => (
                <div key={i} className="flex items-baseline justify-between gap-4 px-3 py-2 text-sm">
                  <dt className="text-neutral-500">{label}</dt>
                  <dd className="text-right font-medium tabular-nums text-neutral-900">{value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {pending.note ? (
            <p className="text-xs text-neutral-500">{pending.note}</p>
          ) : null}
          {pending.withInput ? (
            <Input
              label={pending.inputLabel}
              placeholder={pending.placeholder}
              value={text}
              autoFocus
              onChange={(e) => setText(e.target.value.slice(0, 300))}
              hint={minLength > 0 ? `Minimal ${minLength} huruf` : undefined}
            />
          ) : null}
        </div>
      ) : null}
    </Modal>
  );

  return { confirm, ask, dialog };
}
