import { expect, test } from "vite-plus/test";
import { encoderArguments, FlvPictures, linesFor, videoSize } from "./desktop-video.ts";

function tag(kind: number, body: readonly number[]): Buffer {
  const head = Buffer.alloc(11);
  head[0] = kind;
  head.writeUIntBE(body.length, 1, 3);
  return Buffer.concat([head, Buffer.from(body), Buffer.alloc(4)]);
}

const start = Buffer.concat([Buffer.from("FLV"), Buffer.of(1, 1, 0, 0, 0, 9, 0, 0, 0, 0)]);
const settings = tag(9, [23, 0, 0, 0, 0, 1, 66, 192, 31, 255, 225, 0, 2, 103, 1, 1, 0, 1, 104]);
const first = tag(9, [0x17, 1, 0, 0, 0, 0, 0, 0, 2, 0x65, 7, 0, 0, 0, 1, 0x06]);
const next = tag(9, [0x27, 1, 0, 0, 0, 0, 0, 0, 1, 0x41]);

function read(...parts: Buffer[]) {
  const pictures: { isFull: boolean; bytes: number[] }[] = [];
  const stream = new FlvPictures(({ isFull, bytes }) =>
    pictures.push({ isFull, bytes: [...bytes] }),
  );
  for (const part of parts) stream.push(part);
  return pictures;
}

test("each picture of the stream comes out at once, a full one with the settings in front", () => {
  const code = [0, 0, 0, 1];
  const pictures = [
    { isFull: true, bytes: [...code, 0x67, 1, ...code, 0x68, ...code, 0x65, 7, ...code, 0x06] },
    { isFull: false, bytes: [...code, 0x41] },
  ];
  const stream = [start, tag(18, [2, 0]), settings, first, next];
  expect(read(...stream)).toEqual(pictures);
  expect(read(...Array.from(Buffer.concat(stream), (byte) => Buffer.of(byte)))).toEqual(pictures);
  expect(read(...stream.slice(0, 4))).toEqual(pictures.slice(0, 1));
});

test("anything but a stream of H.264 is refused", () => {
  expect(() => read(Buffer.alloc(13))).toThrow(/FLV/);
  expect(() => read(start, tag(9, [0x12, 1, 0, 0, 0]))).toThrow(/H\.264/);
  expect(() => read(start, tag(9, [0x27, 1, 0, 0, 0, 0, 0, 0, 9, 1]))).toThrow(/half/);
});

test("a screen with odd sides is made even, and only one encoder takes a sharpness", () => {
  const odd = { width: 1279, height: 800 };
  expect(videoSize(odd)).toEqual({ width: 1280, height: 800 });
  expect(videoSize({ width: 1, height: 1 })).toEqual({ width: 2, height: 2 });
  const of = (encoder: "libx264" | "libopenh264") =>
    encoderArguments(encoder, "low", odd, videoSize(odd)).join(" ");
  expect(of("libx264")).toContain("-video_size 1279x800 -framerate 10");
  expect(of("libx264")).toContain("-c:v libx264 -preset veryfast -tune zerolatency -crf 28");
  expect(of("libopenh264")).not.toContain("-crf");
  expect(of("libx264")).toContain("-vf pad=1280:800,scale=out_color_matrix");
});

test.each([
  [1920, 1080, 1920, 1080],
  [3840, 2160, 1920, 1080],
  [2560, 1600, 1728, 1080],
  [1440, 2560, 1080, 1920],
  [3440, 1440, 1920, 804],
])("a desktop of %i by %i gives a video of %i by %i", (width, height, toWidth, toHeight) => {
  const video = videoSize({ width, height });
  expect(video).toEqual({ width: toWidth, height: toHeight });
  const filter = encoderArguments("libx264", "high", { width, height }, video).join(" ");
  const change = width === toWidth ? "pad" : "scale";
  expect(filter).toContain(`-vf ${change}=${toWidth}:${toHeight}`);
});

test.each([
  [400, 225, 540],
  [960, 540, 540],
  [961, 541, 720],
  [720, 1280, 720],
  [1500, 844, 1080],
  [3840, 2160, 1080],
])("a desktop shown at %i by %i gets %i lines", (width, height, lines) => {
  expect(linesFor({ width, height })).toBe(lines);
  expect(videoSize({ width: 1920, height: 1080 }, lines).height).toBe(lines);
});
