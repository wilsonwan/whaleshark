import { describe, expect, test } from "vite-plus/test";
import {
  matchedWords,
  parseCheckArgs,
  readWav,
  requiredWords,
  sampleClip,
  words,
} from "./dictation-check.ts";

function wav(samples: readonly number[], options: { rate?: number; extraChunk?: boolean } = {}) {
  const extra = options.extraChunk ? 8 + 3 + 1 : 0;
  const bytes = new Uint8Array(44 + extra + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const tag = (at: number, text: string) => bytes.set(new TextEncoder().encode(text), at);
  tag(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, options.rate ?? 16000, true);
  view.setUint32(28, (options.rate ?? 16000) * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  let at = 36;
  if (options.extraChunk) {
    tag(at, "LIST");
    view.setUint32(at + 4, 3, true);
    at += 12;
  }
  tag(at, "data");
  view.setUint32(at + 4, samples.length * 2, true);
  samples.forEach((sample, index) => view.setInt16(at + 8 + index * 2, sample, true));
  return bytes;
}

describe("the text comparison", () => {
  test("the known text has 22 words", () => {
    expect(words(sampleClip.text)).toHaveLength(22);
  });

  test("case and punctuation do not count", () => {
    expect(
      matchedWords(
        sampleClip.text,
        "and so my fellow americans ask not what your country can do for you ask what you can do for your country",
      ),
    ).toBe(22);
  });

  test("each heard word counts once, so a repeated word does not match twice", () => {
    expect(matchedWords("ask not ask", "ask")).toBe(1);
    expect(matchedWords("ask not ask", "Ask, ask!")).toBe(2);
  });

  test("15 matched words pass and 14 do not", () => {
    const heard15 = "And so, my fellow Americans, ask not what your country can do for you, ask.";
    expect(matchedWords(sampleClip.text, heard15)).toBe(15);
    expect(matchedWords(sampleClip.text, heard15) >= requiredWords).toBe(true);
    const heard14 = "And so, my fellow Americans, ask not what your country can do for you.";
    expect(matchedWords(sampleClip.text, heard14) >= requiredWords).toBe(false);
  });
});

describe("the clip", () => {
  test("its samples are read past other chunks", () => {
    expect(Array.from(readWav(wav([1, -2, 32767], { extraChunk: true })))).toEqual([1, -2, 32767]);
  });

  test("a clip that is not 16 kHz is refused", () => {
    expect(() => readWav(wav([1], { rate: 44100 }))).toThrow("16 kHz mono 16-bit PCM");
  });
});

describe("the arguments", () => {
  test("the defaults are the default model on auto, in a new folder", () => {
    expect(parseCheckArgs([])).toEqual({ data: undefined, device: "auto", model: "cohere-2-nano" });
  });

  test("an unknown device or model is refused", () => {
    expect(parseCheckArgs(["--device", "tpu"])).toContain("--device is one of");
    expect(parseCheckArgs(["--model", "whisper"])).toContain("--model is one of");
  });
});
