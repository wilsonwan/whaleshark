import { expect, test, vi } from "vite-plus/test";
import { mediaMethods, mediaPageBytes, mediaResponse, mediaTypeFor } from "./media.ts";
const info = {
  source: { attachment: "a1" },
  version: "a1",
  size: 5_000_000_000,
  name: "film.WEBM",
};
test("only a bounded part of a local file or attachment can be requested", () => {
  const params = { source: info.source, length: mediaPageBytes, offset: info.size };
  expect(mediaMethods["media.read"].params.parse(params)).toEqual(params);
  for (const patch of [
    { length: 0 },
    { length: mediaPageBytes + 1 },
    { offset: -1 },
    { source: { session: "s", path: "../away.mp3" } },
  ])
    expect(mediaMethods["media.read"].params.safeParse({ ...params, ...patch }).success).toBe(
      false,
    );
  expect(mediaTypeFor("clip.M4A")).toBe("audio/mp4");
  expect(mediaTypeFor("clip.mp4.txt")).toBeUndefined();
});
test("the player pulls just one part at a time and can cancel", async () => {
  const read = vi.fn(async (_offset: number, length: number) => new Uint8Array(length));
  const response = mediaResponse("bytes=4294967296-", info, read);
  expect(response.status).toBe(206);
  expect(response.headers.get("content-type")).toBe("video/webm");
  expect(response.headers.get("content-range")).toBe("bytes 4294967296-4999999999/5000000000");
  expect(read).not.toHaveBeenCalled();
  const reader = response.body!.getReader();
  await reader.read();
  await reader.cancel();
  expect(read).toHaveBeenCalledExactlyOnceWith(4294967296, mediaPageBytes);
});
test("closed, suffix, whole and unsatisfiable ranges", async () => {
  const file = { ...info, size: 4 };
  const serve = (range: string | null) =>
    mediaResponse(range, file, async (start, length) =>
      new TextEncoder().encode("abcd".slice(start, start + length)),
    );
  expect(await serve("bytes=1-2").text()).toBe("bc");
  expect(await serve("bytes=-2").text()).toBe("cd");
  expect(await serve("bytes=2-12").text()).toBe("cd");
  expect(await serve(null).text()).toBe("abcd");
  for (const range of ["bytes=4-", "bytes=1-0", "bytes=1-2,3-4", "bytes=-0"])
    expect(serve(range).status).toBe(416);
  await expect(mediaResponse(null, file, async () => new Uint8Array(2)).text()).rejects.toThrow();
});
