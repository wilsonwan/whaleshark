import { mediaPageBytes } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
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
