import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { codecOf, ScreenDecoder } from "./decoder";

class FakeDecoder {
  static made: FakeDecoder[] = [];
  state = "unconfigured";
  codec = "";
  decodeQueueSize = 0;
  readonly chunks: string[] = [];
  readonly output: (frame: unknown) => void;
  readonly error: () => void;

  constructor({ output, error }: { output: (frame: unknown) => void; error: () => void }) {
    this.output = output;
    this.error = error;
    FakeDecoder.made.push(this);
  }
  configure({ codec }: { codec: string }) {
    this.state = "configured";
    this.codec = codec;
  }
  decode({ type, timestamp }: { type: string; timestamp: number }) {
    this.chunks.push(`${type} ${timestamp}`);
  }
  close() {
    this.state = "closed";
  }
}

beforeEach(() => {
  FakeDecoder.made = [];
  vi.stubGlobal("VideoDecoder", FakeDecoder);
  vi.stubGlobal(
    "EncodedVideoChunk",
    class {
      constructor(init: object) {
        Object.assign(this, init);
      }
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

const settings = (level: number) => [0, 0, 0, 1, 0x67, 0x42, 0xc0, level, 9];
const full = (time: number, level = 0x29) => ({
  isFull: true,
  time,
  bytes: Uint8Array.from([...settings(level), 0, 0, 1, 0x65, 1]),
});
const change = (time: number) => ({ isFull: false, time, bytes: Uint8Array.of(0, 0, 1, 0x41) });

test("the codec comes from the first parameter set", () => {
  expect(codecOf(full(0).bytes)).toBe("avc1.42c029");
  expect(codecOf(change(0).bytes)).toBeUndefined();
});

test("begins with a full picture, and makes a new decoder only for another video", () => {
  const lost = vi.fn();
  const decoder = new ScreenDecoder(() => {}, lost);
  for (const picture of [change(1), full(2), change(3)]) decoder.decode(picture);
  expect(FakeDecoder.made[0]!.chunks).toEqual(["key 2000", "delta 3000"]);
  decoder.decode(full(4));
  expect(FakeDecoder.made).toHaveLength(1);
  decoder.restart();
  for (const picture of [change(5), full(6, 0x1f)]) decoder.decode(picture);
  expect(FakeDecoder.made.map(({ state, codec }) => [state, codec])).toEqual([
    ["closed", "avc1.42c029"],
    ["configured", "avc1.42c01f"],
  ]);
  decoder.close();
  expect(FakeDecoder.made[1]!.state).toBe("closed");
  expect(lost).not.toHaveBeenCalled();
});

test("asks for a full picture when it falls behind or breaks, and leaves out the ones before it", () => {
  const lost = vi.fn();
  const decoder = new ScreenDecoder(() => {}, lost);
  decoder.decode(full(1));
  FakeDecoder.made[0]!.decodeQueueSize = 9;
  decoder.decode(change(2));
  decoder.decode(change(3));
  expect(lost.mock.calls).toEqual([[false]]);
  decoder.decode(full(4));
  expect(FakeDecoder.made[0]!.chunks).toEqual(["key 1000", "key 4000"]);
  FakeDecoder.made[0]!.error();
  expect(lost.mock.calls).toEqual([[false], [true]]);
  decoder.decode(change(5));
  decoder.decode(full(6));
  expect(FakeDecoder.made[1]!.chunks).toEqual(["key 6000"]);
});

test("draws and frees each picture, but none of a decoder that was replaced", () => {
  const drawn: unknown[] = [];
  const decoder = new ScreenDecoder(
    (frame) => drawn.push(frame),
    () => {},
  );
  decoder.decode(full(1));
  const frame = { close: vi.fn() };
  FakeDecoder.made[0]!.output(frame);
  decoder.close();
  FakeDecoder.made[0]!.output(frame);
  expect(drawn).toEqual([frame]);
  expect(frame.close).toHaveBeenCalledTimes(2);
});
