import type { DevicePicture } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { ScrcpyStream, type ScreenSize } from "./scrcpy-stream.ts";
import { codec, packet, session } from "./test-video.ts";

function reading() {
  const seen: (ScreenSize | DevicePicture)[] = [];
  const stream = new ScrcpyStream({
    size: (size) => seen.push(size),
    picture: (picture) => seen.push({ ...picture, bytes: Uint8Array.from(picture.bytes) }),
  });
  return { seen, stream };
}

const video = Buffer.concat([
  codec,
  session(576, 1280),
  packet({ settings: true }, [1, 2]),
  packet({ full: true, micros: 5_000_000n }, [3, 4, 5]),
  packet({ micros: 5_016_000n }, [6]),
  session(1280, 576),
]);
const expected = [
  { width: 576, height: 1280 },
  { isFull: true, isImage: false, time: 5000, bytes: Uint8Array.of(1, 2, 3, 4, 5) },
  { isFull: false, isImage: false, time: 5016, bytes: Uint8Array.of(6) },
  { width: 1280, height: 576 },
];

describe("the video of a device", () => {
  test("gives sizes and pictures, with the decoder's settings in front of a full one", () => {
    const { seen, stream } = reading();
    stream.push(video);
    expect(seen).toEqual(expected);
  });

  test("reads the same from pieces of any size", () => {
    for (const size of [1, 5, 13]) {
      const { seen, stream } = reading();
      for (let from = 0; from < video.length; from += size)
        stream.push(video.subarray(from, from + size));
      expect(seen).toEqual(expected);
    }
  });

  test("refuses another codec and a picture without bounds", () => {
    expect(() => reading().stream.push(Buffer.from("h265"))).toThrow("no H.264");
    const large = packet({}, []);
    large.writeUInt32BE(0xffff_ffff, 8);
    expect(() => reading().stream.push(Buffer.concat([codec, large]))).toThrow("too large");
  });
});
