import { afterEach, describe, expect, it, vi } from "vitest";
import { PrinterClient } from "@/lib/printer/bluetooth";

/** `failures`: how many connects are refused before one works. */
function fakePrinter(name: string, failures = 0, failAt: "link" | "service" = "link") {
  const device = Object.assign(new EventTarget(), {
    id: name,
    name,
    gatt: {
      connected: false,
      attempts: 0,
      async connect() {
        this.attempts++;
        if (failAt === "link" && this.attempts <= failures)
          throw new Error("Connection attempt failed.");
        this.connected = true;
        return this;
      },
      disconnect() {
        if (!this.connected) return;
        this.connected = false;
        // Chrome delivers this event asynchronously.
        setTimeout(() =>
          device.dispatchEvent(new Event("gattserverdisconnected")),
        );
      },
      async getPrimaryService() {
        if (failAt === "service" && this.attempts <= failures)
          throw new Error("GATT Error Unknown.");
        return { getCharacteristic: async () => ({ writeValue: vi.fn() }) };
      },
    },
  });
  return device;
}

/** Each entry answers one requestDevice() call; an Error means it rejects. */
function stubChooser(...results: Array<object | Error>) {
  const requestDevice = vi.fn(async () => {
    const next = results.shift();
    if (next instanceof Error) throw next;
    return next;
  });
  vi.stubGlobal("navigator", { bluetooth: { requestDevice } });
}

const CANCELLED = new Error("User cancelled the requestDevice() chooser.");

afterEach(() => vi.unstubAllGlobals());

describe("PrinterClient.pair", () => {
  it("opens the connection before reporting success", async () => {
    stubChooser(fakePrinter("RPP02"));
    const client = new PrinterClient();
    await client.pair();
    expect(client.isConnected()).toBe(true);
    expect(client.getStatus()).toEqual({
      state: "connected",
      deviceName: "RPP02",
      error: null,
    });
  });

  it("rejects when the printer is picked but unreachable, and keeps it for retry", async () => {
    stubChooser(fakePrinter("RPP02", Infinity));
    const client = new PrinterClient();
    await expect(client.pair()).rejects.toThrow(/Gagal connect ke printer/);
    expect(client.getStatus().state).toBe("error");
    expect(client.isPaired()).toBe(true);
  });

  it("does not show an error when the chooser is closed", async () => {
    stubChooser(CANCELLED);
    const client = new PrinterClient();
    await expect(client.pair()).rejects.toThrow();
    expect(client.getStatus()).toMatchObject({ state: "idle", error: null });
  });

  it("keeps the working printer when a second chooser is closed", async () => {
    stubChooser(fakePrinter("RPP02"), CANCELLED);
    const client = new PrinterClient();
    await client.pair();
    await expect(client.pair()).rejects.toThrow();
    expect(client.getStatus().state).toBe("connected");
    expect(client.isConnected()).toBe(true);
  });

  it("still reports real failures such as Bluetooth being off", async () => {
    stubChooser(new Error("Bluetooth adapter not available."));
    const client = new PrinterClient();
    await expect(client.pair()).rejects.toThrow();
    expect(client.getStatus().state).toBe("error");
  });

  it("switching printers survives the old printer's late disconnect event", async () => {
    const old = fakePrinter("LAMA");
    stubChooser(old, fakePrinter("BARU"));
    const client = new PrinterClient();
    await client.pair();
    await client.pair();
    await new Promise((r) => setTimeout(r, 5));
    expect(old.gatt.connected).toBe(false);
    expect(client.isConnected()).toBe(true);
    expect(client.getStatus()).toMatchObject({
      state: "connected",
      deviceName: "BARU",
    });
  });
});

describe("PrinterClient.connect after a drop", () => {
  async function pairedThenDropped(printer: ReturnType<typeof fakePrinter>) {
    stubChooser(printer);
    const client = new PrinterClient();
    await client.pair();
    printer.gatt.disconnect();
    await new Promise((r) => setTimeout(r, 5));
    expect(client.getStatus().state).toBe("idle");
    printer.gatt.attempts = 0;
    return client;
  }

  it("retries when Android refuses the first connect", async () => {
    const printer = fakePrinter("RPP02");
    const client = await pairedThenDropped(printer);
    const connect = printer.gatt.connect;
    printer.gatt.connect = vi
      .fn(connect)
      .mockRejectedValueOnce(new Error("Connection attempt failed."));
    await client.connect();
    expect(client.getStatus().state).toBe("connected");
  });

  it("releases a half-open link so the printer shows up in the chooser again", async () => {
    const printer = fakePrinter("RPP02", Infinity, "service");
    stubChooser(printer);
    const client = new PrinterClient();
    await expect(client.pair()).rejects.toThrow(/Gagal connect/);
    expect(printer.gatt.connected).toBe(false);
  });

  it("does not repeat a slow timeout while a customer waits", async () => {
    const printer = fakePrinter("RPP02");
    const client = await pairedThenDropped(printer);
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    printer.gatt.connect = vi.fn(async () => {
      clock.mockReturnValue(start + 30_000);
      throw new Error("Connection attempt failed.");
    });
    await expect(client.connect()).rejects.toThrow();
    clock.mockRestore();
    expect(printer.gatt.connect).toHaveBeenCalledTimes(1);
  });

  it("shares one attempt between pre-warm and print", async () => {
    const printer = fakePrinter("RPP02");
    const client = await pairedThenDropped(printer);
    await Promise.all([client.prewarm(), client.send(new Uint8Array([1]))]);
    expect(printer.gatt.attempts).toBe(1);
    expect(client.isConnected()).toBe(true);
  });
});
