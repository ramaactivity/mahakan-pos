import { afterEach, describe, expect, it, vi } from "vitest";
import { PrinterClient } from "@/lib/printer/bluetooth";

function fakePrinter(name: string, connectError?: string) {
  const device = Object.assign(new EventTarget(), {
    id: name,
    name,
    gatt: {
      connected: false,
      async connect() {
        if (connectError) throw new Error(connectError);
        this.connected = true;
        return this;
      },
      disconnect() {
        this.connected = false;
        // Chrome delivers this event asynchronously.
        setTimeout(() =>
          device.dispatchEvent(new Event("gattserverdisconnected")),
        );
      },
      async getPrimaryService() {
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
    stubChooser(fakePrinter("RPP02", "Connection attempt failed."));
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
