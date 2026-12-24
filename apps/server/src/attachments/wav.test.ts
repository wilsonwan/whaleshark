import { describe, expect, test } from "vite-plus/test";
import { isWav, wavDurationMs } from "./wav.ts";

function wav(seconds: number, { rate = 16000, extra = 0 } = {}) {
  const data = rate * 2 * seconds;
  const bytes = new Uint8Array(44 + extra + data);
  const view = new DataView(bytes.buffer);
  const put = (at: number, value: string) => bytes.set(Buffer.from(value, "latin1"), at);
  put(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  put(8, "WAVE");
  put(12, "fmt ");
  view.setUint32(16, 16 + extra, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  put(36 + extra, "data");
  view.setUint32(40 + extra, data, true);
  return bytes;
}

describe("a WAV recording", () => {
  test("is known by RIFF and WAVE, and not by RIFF alone", () => {
    expect(isWav(wav(0))).toBe(true);
    expect(isWav(Buffer.from("RIFF\u0024\0\0\0WEBPVP8 ", "latin1"))).toBe(false);
    expect(isWav(Buffer.from("RIFF", "latin1"))).toBe(false);
  });

  test("its length comes from the byte rate and the sound, past a longer format chunk", () => {
    expect(wavDurationMs(wav(2), wav(2).length)).toBe(2000);
    const longer = wav(1, { rate: 8000, extra: 2 });
    expect(wavDurationMs(longer, longer.length)).toBe(1000);
  });

  test("a data chunk that claims more than the file holds counts what is there", () => {
    const bytes = wav(2);
    expect(wavDurationMs(bytes.subarray(0, 4096), 44 + 16000)).toBe(500);
  });

  test("a file without a format or a data chunk has no length", () => {
    const bytes = wav(1);
    bytes.set(Buffer.from("junk", "latin1"), 12);
    expect(wavDurationMs(bytes, bytes.length)).toBeUndefined();
    expect(wavDurationMs(wav(1).subarray(0, 36), 36)).toBeUndefined();
    expect(wavDurationMs(Buffer.from("hello"), 5)).toBeUndefined();
  });
});
