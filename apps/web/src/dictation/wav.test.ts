import { expect, test } from "vite-plus/test";
import { decodeWav, durationOf, encodeWav, lengthText, levelsOf } from "./wav";

test("a recording becomes a 16 kHz mono WAV file and comes back the same", () => {
  const chunks = [Int16Array.from([0, 1000, -1000]), Int16Array.from([32767, -32768])];
  const bytes = encodeWav(chunks);
  expect(bytes.length).toBe(44 + 10);
  expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe("RIFF");
  expect(String.fromCharCode(...bytes.subarray(8, 16))).toBe("WAVEfmt ");
  expect(Array.from(decodeWav(bytes)!)).toEqual([0, 1000, -1000, 32767, -32768]);
  expect(decodeWav(bytes.subarray(0, 20))).toBeNull();
  expect(decodeWav(new TextEncoder().encode("x".repeat(60)))).toBeNull();
});

test("its length, levels and the way the length is written", () => {
  const second = new Int16Array(16000).fill(8192);
  expect(durationOf([second, new Int16Array(8000)])).toBe(1500);
  expect(levelsOf([second, new Int16Array(16000)], 4)).toEqual([1, 1, 0, 0]);
  expect(levelsOf([], 2)).toEqual([0, 0]);
  expect(lengthText(7400)).toBe("0:07");
  expect(lengthText(161_000)).toBe("2:41");
});
