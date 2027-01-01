import { describe, expect, test } from "vite-plus/test";
import { parseChildMessage } from "./engine-messages.ts";

const system = { library: "1.2.3", gpu: { id: "gpu-0", name: "A GPU" } };

function accepted(value: unknown) {
  const parsed = parseChildMessage(value);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.message;
}

describe("messages from the child", () => {
  test("a ready message keeps the library and the GPU", () => {
    expect(accepted({ type: "ready", system, extra: 1 })).toEqual({ type: "ready", system });
    expect(accepted({ type: "ready", system: { library: "1", gpu: null } })).toEqual({
      type: "ready",
      system: { library: "1", gpu: null },
    });
  });

  test("each reply keeps what its request's result holds", () => {
    const loaded = { device: "gpu", liveText: true, wordList: false };
    const probs = Float32Array.of(0.5);
    const preview = { committed: "a", tentative: "b" };
    const results = [
      ["load", loaded],
      ["detectVoice", probs],
      ["resetVoice", undefined],
      ["loadVoiceDetection", undefined],
      ["transcribe", "text"],
      ["transcribe", { text: "Bonjour", language: "fr" }],
      ["load", { ...loaded, languageCodes: ["fr"], canTranslateToEnglish: true }],
      ["startPreview", undefined],
      ["feedPreview", preview],
      ["endPreview", undefined],
    ] as const;
    for (const [op, result] of results) {
      expect(accepted({ type: "reply", id: 3, ok: true, op, result })).toEqual({
        type: "reply",
        id: 3,
        ok: true,
        op,
        result,
      });
    }
  });

  test("a failure reply carries a message of at most 500 characters", () => {
    const failure = (message: string) => ({ type: "reply", id: 1, ok: false, message });
    expect(accepted(failure("x".repeat(500)))).toMatchObject({ ok: false });
    expect(parseChildMessage(failure("x".repeat(500 + 1))).ok).toBe(false);
  });

  test("texts are bounded at 8,000 characters", () => {
    const transcribe = (result: string) => ({
      type: "reply",
      id: 1,
      ok: true,
      op: "transcribe",
      result,
    });
    expect(parseChildMessage(transcribe("x".repeat(8000))).ok).toBe(true);
    expect(parseChildMessage(transcribe("x".repeat(8000 + 1))).ok).toBe(false);
    expect(parseChildMessage(transcribe("🐋".repeat(8000))).ok).toBe(true);
    expect(parseChildMessage(transcribe("🐋".repeat(8000 + 1))).ok).toBe(false);
    const feed = (committed: string, tentative: string) => ({
      type: "reply",
      id: 1,
      ok: true,
      op: "feedPreview",
      result: { committed, tentative },
    });
    expect(parseChildMessage(feed("x".repeat(8000), "y".repeat(8000))).ok).toBe(true);
    expect(parseChildMessage(feed("x".repeat(8000 + 1), "")).ok).toBe(false);
    expect(parseChildMessage(feed("", "y".repeat(8000 + 1))).ok).toBe(false);
  });

  test("the system's strings are bounded", () => {
    expect(
      parseChildMessage({ type: "ready", system: { library: "x".repeat(201), gpu: null } }).ok,
    ).toBe(false);
    expect(
      parseChildMessage({
        type: "ready",
        system: { library: "1", gpu: { id: "x".repeat(201), name: "n" } },
      }).ok,
    ).toBe(false);
    expect(
      parseChildMessage({
        type: "ready",
        system: { library: "1", gpu: { id: "i", name: "x".repeat(201) } },
      }).ok,
    ).toBe(false);
  });

  test("probabilities are bounded by what fits in a reply", () => {
    const probabilities = (count: number) => ({
      type: "reply",
      id: 1,
      ok: true,
      op: "detectVoice",
      result: new Float32Array(count),
    });
    expect(parseChildMessage(probabilities(262_144)).ok).toBe(true);
    expect(parseChildMessage(probabilities(262_144 + 1)).ok).toBe(false);
  });

  test.each([
    ["not an object", "text"],
    ["null", null],
    ["an array", []],
    ["an unknown type", { type: "other" }],
    ["a ready message without a system", { type: "ready" }],
    ["a reply without an id", { type: "reply", ok: true, op: "resetVoice" }],
    ["a reply with a fractional id", { type: "reply", id: 1.5, ok: true, op: "resetVoice" }],
    ["a reply of an unknown op", { type: "reply", id: 1, ok: true, op: "close" }],
    ["a reply with no ok", { type: "reply", id: 1, op: "resetVoice" }],
    [
      "a load with a wrong device",
      {
        type: "reply",
        id: 1,
        ok: true,
        op: "load",
        result: { device: "tpu", liveText: true, wordList: true },
      },
    ],
    [
      "a load with a missing flag",
      { type: "reply", id: 1, ok: true, op: "load", result: { device: "cpu", liveText: true } },
    ],
    [
      "probabilities that are an array",
      { type: "reply", id: 1, ok: true, op: "detectVoice", result: [0.5] },
    ],
    ["a transcribe with a number", { type: "reply", id: 1, ok: true, op: "transcribe", result: 3 }],
    [
      "a void reply with a result",
      { type: "reply", id: 1, ok: true, op: "endPreview", result: "x" },
    ],
  ])("it refuses %s", (_name, value) => {
    expect(parseChildMessage(value).ok).toBe(false);
  });

  test("the reason never holds the value", () => {
    const parsed = parseChildMessage({
      type: "reply",
      id: 1,
      ok: true,
      op: "transcribe",
      result: "secret".repeat(2000),
    });
    expect(parsed).toEqual({
      ok: false,
      reason: "a transcribe reply with an invalid or too long text",
    });
  });
});
