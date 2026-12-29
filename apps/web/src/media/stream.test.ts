import { mediaPageBytes } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { startupDesktop } from "../desktop";
import { stream } from "./stream";

test("saving an unsupported video streams the original bytes to the browser download", async () => {
  const name = "film.avi";
  const original = Uint8Array.from({ length: 2 * mediaPageBytes + 7 }, (_, i) => i % 251);
  const read = vi.fn(async (offset: number, length: number) =>
    original.slice(offset, offset + length),
  );
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const file = {
    createWritable: async () =>
      new WritableStream<Uint8Array<ArrayBuffer>>({
        write(data) {
          parts.push(data);
        },
      }),
    getFile: async () => new Blob(parts),
  };
  const folder = { getFileHandle: async () => file, removeEntry: vi.fn() };
  const link = { download: "", href: "", click: vi.fn() };
  vi.useFakeTimers();
  vi.stubGlobal("document", { createElement: () => link });
  vi.stubGlobal("location", new URL("https://example.test/"));
  vi.stubGlobal("navigator", {
    serviceWorker: {
      controller: {},
      register: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
    storage: { getDirectory: async () => folder },
  });
  try {
    const player = await stream(
      { name, size: original.length, source: { attachment: "a" }, version: "v" },
      "remote",
      1,
      read,
    );
    expect(await player.save()).toBe(true);
    expect(read.mock.calls).toEqual([
      [0, mediaPageBytes],
      [mediaPageBytes, mediaPageBytes],
      [2 * mediaPageBytes, 7],
    ]);
    expect(link.download).toBe(name);
    expect(link.click).toHaveBeenCalledOnce();
    const downloaded = await fetch(link.href);
    expect(Buffer.from(await downloaded.arrayBuffer()).equals(original)).toBe(true);
    player.close();
    vi.runAllTimers();
    expect(folder.removeEntry).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

test("the desktop app saves a file that it does not play from its bytes", async () => {
  const { media } = startupDesktop;
  const desktop = vi.fn();
  Object.assign(startupDesktop, { media: desktop });
  const link = { download: "", href: "", click: vi.fn() };
  vi.stubGlobal("document", { createElement: () => link });
  vi.stubGlobal("location", new URL("file:///app/index.html"));
  try {
    const original = Uint8Array.from({ length: mediaPageBytes + 3 }, (_, i) => i % 251);
    const info = { name: "menu.pdf", size: original.length, source: { attachment: "a" } };
    const saved = await stream({ ...info, version: "v" }, "remote", 1, async (offset, length) =>
      original.slice(offset, offset + length),
    );
    expect(await saved.save()).toBe(true);
    expect(link.download).toBe("menu.pdf");
    expect(await (await fetch(link.href)).bytes()).toEqual(original);
    const lost = await stream({ ...info, version: "v" }, "remote", 1, async () => {
      throw new Error("The connection was lost.");
    });
    expect(await lost.save()).toBe(false);
    expect(link.click).toHaveBeenCalledOnce();
    expect(desktop).not.toHaveBeenCalled();
  } finally {
    Object.assign(startupDesktop, { media });
    vi.unstubAllGlobals();
  }
});
