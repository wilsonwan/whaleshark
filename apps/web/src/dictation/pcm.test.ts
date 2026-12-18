import { expect, test } from "vite-plus/test";
import { pcm16, pcmChunks } from "./pcm";

test("signed samples round to the nearest integer and saturate at either end", () => {
  expect([-2, -1, -0.501, 0, 0.501, 1, 2].map(pcm16)).toEqual([
    -32768, -32768, -16417, 0, 16417, 32767, 32767,
  ]);
});

test("stereo mixes to mono across blocks, with only a short tail on stop", () => {
  const chunks: Int16Array[] = [];
  const pcm = pcmChunks(16000, (chunk) => chunks.push(chunk));
  for (let i = 0; i < 51; i++)
    pcm.write([new Float32Array(128).fill(1), new Float32Array(128).fill(-0.5)]);
  expect(chunks.map((c) => c.length)).toEqual([3200, 3200]);
  pcm.flush();
  expect(chunks.map((c) => c.length)).toEqual([3200, 3200, 128]);
  expect(chunks.every((c) => c.every((n) => n === 8192))).toBe(true);
});

test.each([48000, 44100, 16000])(
  "a 1 kHz tone at %i Hz keeps its pitch and amplitude across block boundaries",
  (rate) => {
    const tone = Float32Array.from({ length: rate }, (_, i) =>
      Math.sin((i * 2000 * Math.PI) / rate),
    );
    const chunks: Int16Array[] = [];
    const pcm = pcmChunks(rate, (chunk) => chunks.push(chunk));
    for (let i = 0; i < rate; i += 128) pcm.write([tone.subarray(i, i + 128)]);
    pcm.flush();
    expect(chunks.map((c) => c.length)).toEqual([3200, 3200, 3200, 3200, 3200]);
    const samples = chunks.flatMap((c) => Array.from(c));
    expect(
      Math.max(...samples.map((n, i) => Math.abs(n / 32768 - Math.sin((i * Math.PI) / 8)))),
    ).toBeLessThan(0.01);
  },
);
