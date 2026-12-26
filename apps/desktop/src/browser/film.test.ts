import { runInNewContext } from "node:vm";
import { expect, test, vi } from "vite-plus/test";
import { filmSize, studio } from "./film";

test.each([
  [
    { width: 1, height: 4096 },
    { width: 2, height: 1920 },
  ],
  [
    { width: 800, height: 600 },
    { width: 800, height: 600 },
  ],
  [
    { width: 890, height: 761 },
    { width: 890, height: 762 },
  ],
  [
    { width: 1920, height: 1080 },
    { width: 1920, height: 1080 },
  ],
  [
    { width: 3840, height: 2160 },
    { width: 1920, height: 1080 },
  ],
  [
    { width: 1000, height: 4000 },
    { width: 480, height: 1920 },
  ],
])("a page of %o is filmed at %o", (shown, expected) => {
  expect(filmSize(shown)).toEqual(expected);
});

test("any page fits what phones play, in its own shape", () => {
  for (let width = 200; width < 4000; width += 137)
    for (let height = 200; height < 4000; height += 151) {
      const size = filmSize({ width, height });
      expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(1920);
      expect(Math.ceil(size.width / 16) * Math.ceil(size.height / 16)).toBeLessThanOrEqual(8192);
      expect([size.width % 2, size.height % 2]).toEqual([0, 0]);
      expect(size.width).toBeLessThanOrEqual(width + 1);
      expect(size.width / size.height / (width / height)).toBeCloseTo(1, 1);
    }
});

test.each([
  { width: 820, height: 1180 },
  { width: 1440, height: 900 },
])("a reduced page fills the chosen frame and still pictures at %o", async (size) => {
  const frame = { displayWidth: size.width / 2, displayHeight: size.height / 2, close: vi.fn() };
  const drawImage = vi.fn();
  const configure = vi.fn();
  const track = { stop: vi.fn() };
  const page = runInNewContext(`(${studio.toString()})(size,true); studio`, {
    size,
    performance,
    navigator: {
      mediaDevices: { getDisplayMedia: async () => ({ getVideoTracks: () => [track] }) },
    },
    MediaStreamTrackProcessor: class {
      readable = new ReadableStream({
        start(controller) {
          controller.enqueue(frame);
        },
      });
    },
    VideoEncoder: class {
      configure = configure;
      addEventListener = vi.fn();
      encode = vi.fn();
      flush = vi.fn();
    },
    VideoFrame: class {
      close = vi.fn();
    },
    OffscreenCanvas: class {
      width: number;
      height: number;
      constructor(width: number, height: number) {
        this.width = width;
        this.height = height;
      }
      getContext = () => ({ drawImage });
      convertToBlob = async () => new Blob(["still"]);
    },
  }) as { begin(): Promise<void>; next(): Promise<unknown>; finish(): Promise<void> };
  await page.begin();
  expect(await page.next()).toEqual({ type: "size", size });
  expect(configure).toHaveBeenCalledWith(expect.objectContaining(size));
  expect(await page.next()).toMatchObject({ type: "picture", isImage: true });
  expect(drawImage).toHaveBeenNthCalledWith(1, frame, 0, 0, size.width, size.height);
  expect(drawImage).toHaveBeenNthCalledWith(2, expect.anything(), 0, 0, size.width, size.height);
  await page.finish();
  expect(drawImage).toHaveBeenNthCalledWith(3, expect.anything(), 0, 0, size.width, size.height);
});
