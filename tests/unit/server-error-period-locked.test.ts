import { describe, expect, it, vi } from "vitest";
import { logAndSanitize } from "@/lib/server-error";

/* Sesi AE-268 — PERIOD_LOCKED from recordJournal must reach the owner as a
 * readable message, also when wrapped in a cause chain. */
describe("logAndSanitize PERIOD_LOCKED", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});

  it("translates the sentinel", () => {
    expect(logAndSanitize(new Error("PERIOD_LOCKED:2026-07"), "t", "gagal")).toBe(
      "Periode Juli 2026 sudah ditutup buku. Buka kembali periodenya di Akuntansi → Periode, lalu ulangi.",
    );
  });

  it("finds it inside a cause chain", () => {
    const e = new Error("outer", { cause: new Error("PERIOD_LOCKED:2026-12") });
    expect(logAndSanitize(e, "t", "gagal")).toContain("Desember 2026");
  });

  it("other errors keep the fallback", () => {
    expect(logAndSanitize(new Error("Failed query: select 1"), "t", "gagal")).toBe("gagal");
  });

  it("ALREADY_PROCESSED → pesan klik dobel", () => {
    expect(logAndSanitize(new Error("ALREADY_PROCESSED"), "t", "gagal")).toContain("sudah diproses");
  });
});
