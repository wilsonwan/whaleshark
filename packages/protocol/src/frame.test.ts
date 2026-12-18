import { onTestFinished, describe, expect, test, vi } from "vite-plus/test";
import {
  encodeFrame,
  FrameDecoder,
  frameHeaderLength,
  frameKind,
  maxFrameLength,
  maxFrameLengthBeforeHello,
  preamble,
  type Frame,
  type StreamError,
} from "./frame.ts";
import { encodeMessage, parseMessage } from "./messages.ts";
import { concat, forEachSeed, Random } from "./test-random.ts";

const text = new TextEncoder();

function decode(pieces: readonly Uint8Array[], limit = maxFrameLength) {
  const decoder = new FrameDecoder(limit);
  const frames: Frame[] = [];
  let error: StreamError | undefined;
  let maxBuffered = 0;
  for (const piece of pieces) {
    decoder.push(piece);
    for (;;) {
      const result = decoder.next();
      if (result === undefined) break;
      if ("error" in result) {
        error = result.error;
        break;
      }
      frames.push({ kind: result.frame.kind, body: result.frame.body.slice() });
    }
    maxBuffered = Math.max(maxBuffered, decoder.bufferedBytes);
    if (error) break;
  }
  return { frames, error, maxBuffered };
}

function header(length: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, length);
  return bytes;
}

const sampleFrames: Frame[] = [
  { kind: frameKind.message, body: text.encode("{}") },
  {
    kind: frameKind.message,
    body: text.encode('{"type":"bye","reason":"x","message":"Größe 🐋 ✓"}'),
  },
  { kind: 0x02, body: new Uint8Array([0, 1, 2, 255]) },
  { kind: 0x7f, body: new Uint8Array() },
  { kind: frameKind.message, body: text.encode('{"type":"event","name":"a","data":{"t":"日本"}}') },
];

const sampleStream = concat(
  preamble,
  ...sampleFrames.map((frame) => encodeFrame(frame.kind, frame.body)),
);

describe("encoding", () => {
  test("encoding then decoding gives back the same frames", () => {
    const atLimit = new Uint8Array(maxFrameLength - 1).fill(0x41);
    const frames: Frame[] = [...sampleFrames, { kind: 0x09, body: atLimit }];
    const stream = concat(preamble, ...frames.map((frame) => encodeFrame(frame.kind, frame.body)));
    const decoded = decode([stream]);
    expect(decoded.error).toBeUndefined();
    const last = decoded.frames.at(-1);
    expect(decoded.frames.slice(0, -1)).toEqual(sampleFrames);
    expect(last?.kind).toBe(0x09);
    expect(last?.body.length).toBe(atLimit.length);
    expect(last?.body.every((byte) => byte === 0x41)).toBe(true);
  });

  test("the header holds the length of the kind and the body, big-endian", () => {
    expect([...encodeFrame(0x01, text.encode("{}"))]).toEqual([0, 0, 0, 3, 1, 0x7b, 0x7d]);
  });

  test("a frame over the limit is refused", () => {
    expect(() => encodeFrame(0x01, new Uint8Array(maxFrameLength))).toThrow(RangeError);
    expect(() => encodeFrame(0x01, new Uint8Array(10), 10)).toThrow(RangeError);
    expect(encodeFrame(0x01, new Uint8Array(9), 10)).toHaveLength(14);
  });

  test("a message over the limit is refused", () => {
    expect(() =>
      encodeMessage({ type: "bye", reason: "x", message: "a".repeat(maxFrameLength) }),
    ).toThrow(RangeError);
  });
});

describe("splits", () => {
  const whole = decode([sampleStream]);

  test("the whole stream gives every frame and the messages in them", () => {
    expect(whole.error).toBeUndefined();
    expect(whole.frames).toEqual(sampleFrames);
    const messages = whole.frames
      .filter((frame) => frame.kind === frameKind.message)
      .map((frame) => parseMessage(frame.body));
    expect(messages[1]).toEqual({
      kind: "message",
      message: { type: "bye", reason: "x", message: "Größe 🐋 ✓" },
    });
  });

  test("split into two pieces at every byte offset, the stream decodes the same", () => {
    for (let offset = 0; offset <= sampleStream.length; offset++) {
      const pieces = [sampleStream.subarray(0, offset), sampleStream.subarray(offset)];
      const { frames, error } = decode(pieces);
      expect({ frames, error }, `split at ${offset}`).toEqual({
        frames: whole.frames,
        error: whole.error,
      });
    }
  });

  test("one byte at a time, the stream decodes the same", () => {
    const pieces = Array.from(sampleStream, (_, i) => sampleStream.subarray(i, i + 1));
    expect(decode(pieces).frames).toEqual(whole.frames);
  });

  test("1,000 random streams cut into random pieces decode the same as whole", () => {
    forEachSeed(1000, 1, (random) => {
      const frames = Array.from({ length: random.int(0, 8) }, () => randomFrame(random));
      const stream = concat(
        preamble,
        ...frames.map((frame) => encodeFrame(frame.kind, frame.body)),
      );
      const result = decode(random.split(stream, random.pick([1, 3, 16, 300])));
      expect(result.error).toBeUndefined();
      expect(result.frames).toEqual(frames);
    });
  });

  test("a large frame in many pieces is not copied again for each piece", () => {
    const body = new Uint8Array(4 * 1024 * 1024).fill(7);
    const stream = concat(preamble, encodeFrame(0x01, body));
    const decoder = new FrameDecoder(maxFrameLength);
    const copies = vi.spyOn(Uint8Array.prototype, "set");
    onTestFinished(() => {
      copies.mockRestore();
    });
    let frame: Frame | undefined;
    for (let offset = 0; offset < stream.length; offset += 1024) {
      decoder.push(stream.subarray(offset, offset + 1024));
      const result = decoder.next();
      if (result && "frame" in result) frame = result.frame;
    }
    const copied = copies.mock.calls.reduce((total, [part]) => total + part.length, 0);
    expect(copied).toBeLessThanOrEqual(2 * stream.length);
    expect(frame?.body.length).toBe(body.length);
    expect(frame?.body.every((byte) => byte === 7)).toBe(true);
  });
});

function randomFrame(random: Random): Frame {
  const kind = random.pick([frameKind.message, frameKind.message, 0x02, 0xff]);
  if (kind !== frameKind.message) return { kind, body: random.bytes(random.int(0, 200)) };
  const words = ["ping", "Größe", "🐋", "日本語", "x", "\n", '"', "é"];
  const message = Array.from({ length: random.int(0, 12) }, () => random.pick(words)).join(" ");
  return { kind, body: text.encode(JSON.stringify({ type: "bye", reason: "r", message })) };
}

describe("random bytes", () => {
  test("10,000 random byte strings give frames or a stream error, never anything else", () => {
    forEachSeed(10_000, 100_000, (random) => {
      const junk = random.bytes(random.int(0, 400));
      const stream =
        random.int(0, 2) === 0
          ? junk
          : concat(
              preamble,
              random.int(0, 1) ? encodeFrame(1, text.encode("{}")) : new Uint8Array(),
              junk,
            );
      const limit = random.pick([maxFrameLengthBeforeHello, maxFrameLength, 300]);
      const result = decode(random.split(stream, random.pick([1, 7, 64, 500])), limit);
      expect(result.maxBuffered).toBeLessThanOrEqual(limit + frameHeaderLength);
      for (const frame of result.frames) {
        expect(frame.kind).toBeGreaterThanOrEqual(0);
        if (frame.kind === frameKind.message) {
          expect(["message", "unknown_type", "invalid"]).toContain(parseMessage(frame.body).kind);
        }
      }
    });
  });

  test("a stream that does not start with the preamble is refused at its first wrong byte", () => {
    expect(decode([text.encode("WHALESHARX\n")]).error).toEqual({ kind: "no_preamble" });
    expect(decode([text.encode("GET / HTTP/1.1\r\n")]).error).toEqual({ kind: "no_preamble" });
    const decoder = new FrameDecoder();
    decoder.push(text.encode("WHALE"));
    expect(decoder.next()).toBeUndefined();
    decoder.push(text.encode("x"));
    expect(decoder.next()).toEqual({ error: { kind: "no_preamble" } });
  });
});

describe("limits", () => {
  test("a header over the limit is refused after its 4 bytes, before any body", () => {
    const decoder = new FrameDecoder(maxFrameLength);
    decoder.push(concat(preamble, header(0xffff_ffff).subarray(0, 3)));
    expect(decoder.next()).toBeUndefined();
    decoder.push(header(0xffff_ffff).subarray(3));
    expect(decoder.next()).toEqual({
      error: { kind: "frame_length", length: 0xffff_ffff, limit: maxFrameLength },
    });
    expect(decoder.bufferedBytes).toBe(0);
  });

  test("a header of 0 is refused", () => {
    expect(decode([preamble, header(0)]).error).toEqual({
      kind: "frame_length",
      length: 0,
      limit: maxFrameLength,
    });
  });

  test("the limit is 64 KiB before the hello and 16 MiB after it", () => {
    expect(maxFrameLengthBeforeHello).toBe(65_536);
    expect(maxFrameLength).toBe(16_777_216);
    const decoder = new FrameDecoder();
    expect(decoder.limit).toBe(maxFrameLengthBeforeHello);
    const big = encodeFrame(0x01, new Uint8Array(70 * 1024));
    decoder.push(concat(preamble, encodeFrame(0x01, new Uint8Array(65_535)), big));
    expect(decoder.next()).toMatchObject({ frame: { kind: 1 } });
    expect(decoder.next()).toEqual({
      error: { kind: "frame_length", length: 70 * 1024 + 1, limit: maxFrameLengthBeforeHello },
    });

    const after = new FrameDecoder();
    after.push(preamble);
    after.next();
    after.limit = maxFrameLength;
    after.push(big);
    expect(after.next()).toMatchObject({ frame: { kind: 1 } });
    after.push(header(maxFrameLength + 1));
    expect(after.next()).toMatchObject({ error: { kind: "frame_length" } });
  });

  test("memory grows with the bytes that arrived, not with the length a header declares", () => {
    const block = 64 * 1024;
    const decoder = new FrameDecoder(maxFrameLength);
    decoder.push(concat(preamble, header(maxFrameLength)));
    expect(decoder.next()).toBeUndefined();
    expect(decoder.allocatedBytes).toBe(0);
    let received = 0;
    for (const size of [10, 1000, 100_000, 300_000]) {
      decoder.push(new Uint8Array(size));
      received += size;
      expect(decoder.next()).toBeUndefined();
      expect(decoder.bufferedBytes).toBe(received + 4);
      expect(decoder.allocatedBytes).toBeGreaterThanOrEqual(received);
      expect(decoder.allocatedBytes).toBeLessThanOrEqual(received + block);
    }
  });

  test("many pieces pushed before reading are read without shifting the remaining pieces", () => {
    const frame = encodeFrame(frameKind.message, new Uint8Array(200_000).fill(0x20));
    const stream = concat(preamble, frame);
    const decoder = new FrameDecoder(maxFrameLength);
    const shifts = vi.spyOn(Array.prototype, "shift");
    onTestFinished(() => {
      shifts.mockRestore();
    });
    for (let i = 0; i < stream.length; i++) decoder.push(stream.subarray(i, i + 1));
    expect(decoder.bufferedBytes).toBe(stream.length);
    expect(decoder.next()).toMatchObject({ frame: { kind: frameKind.message } });
    expect(decoder.next()).toBeUndefined();
    expect(shifts).not.toHaveBeenCalled();
  });
});
