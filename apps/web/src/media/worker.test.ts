import { expect, test, vi } from "vite-plus/test";

test("a browser seek asks the page that owns the player for only the requested bytes", async () => {
  const postMessage = vi.fn(({ offset }: { offset?: number }, [port]: MessagePort[]) => {
    port.postMessage(
      offset === undefined ? { size: 4_000_000_000, name: "clip.wav" } : Uint8Array.of(7, 8),
    );
    port.close();
  });
  const get = vi.fn(async (id: string) => (id === "owner" ? { postMessage } : undefined));
  vi.stubGlobal("clients", { get });
  vi.stubGlobal("addEventListener", vi.fn());
  try {
    const { default: serve } = await import("./worker");
    const url = "https://example.test/whaleshark-media/123";
    const request = new Request(url, { headers: { range: "bytes=3999999998-" } });
    expect((await serve(request, "other")).status).toBe(404);
    const response = await serve(request, "owner");
    expect(response.headers.get("Content-Type")).toBe("audio/wav");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(Uint8Array.of(7, 8));
    expect(postMessage.mock.calls.map(([request]) => request)).toEqual([
      { url },
      { url, offset: 3999999998, length: 2 },
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});
