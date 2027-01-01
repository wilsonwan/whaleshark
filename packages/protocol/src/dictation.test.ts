import { describe, expect, test } from "vite-plus/test";
import {
  dictationEndedSchema,
  dictationStateSchema,
  maxAudioChunkSamples,
  pcmSchema,
} from "./dictation.ts";
import { eventExamples } from "./examples.ts";
import { encodeMessage } from "./messages.ts";
import { events, methods } from "./methods.ts";

const id = "5d2f6a3e-8c1b-4e7a-9b04-1f3c2a6d7e90";
const accepts = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;
const base64 = (bytes: number) => btoa("\u0001".repeat(bytes));
const pcm = (samples: number) => base64(samples * 2);

test("final clean-up bounds count Unicode characters and allow reverting both settings", () => {
  const point = "🐋";
  const configure = methods["dictation.configure"].params;
  for (const [field, max] of [
    ["cleanUpInstructions", 2000],
    ["correctionPhrase", 100],
  ] as const) {
    for (const n of [0, max, max + 1])
      expect(accepts(configure, { [field]: point.repeat(n) })).toBe(n <= max);
  }
  for (const n of [250, 251]) {
    const text = point.repeat(n);
    expect(
      accepts(methods["dictation.begin"].params, {
        finalCleanUp: true,
        context: { before: text, after: text },
      }),
    ).toBe(n === 250);
  }
  for (const n of [0, 4000, 4001]) {
    expect(
      accepts(dictationEndedSchema, {
        dictation: id,
        message: null,
        reason: "finished",
        replacement: point.repeat(n),
      }),
    ).toBe(n === 4000);
  }
});

describe("the audio chunk", () => {
  test("takes 1 to 16,000 samples of whole 16-bit values", () => {
    expect(maxAudioChunkSamples).toBe(16_000);
    expect(accepts(pcmSchema, pcm(1))).toBe(true);
    expect(accepts(pcmSchema, pcm(3200))).toBe(true);
    expect(accepts(pcmSchema, pcm(maxAudioChunkSamples))).toBe(true);
    expect(accepts(pcmSchema, pcm(maxAudioChunkSamples + 1))).toBe(false);
    expect(accepts(pcmSchema, "")).toBe(false);
    expect(accepts(pcmSchema, base64(3))).toBe(false);
    expect(accepts(pcmSchema, base64(31_999))).toBe(false);
  });

  test("is canonical padded base64", () => {
    for (const bad of ["AAA", "AA=A", "AA==AA==", "AAA=\n", "A A=", "AA-=", "====", "AAAA=="]) {
      expect(accepts(pcmSchema, bad)).toBe(false);
    }
    expect(accepts(pcmSchema, "AAAAAAAA")).toBe(true);
    expect(accepts(pcmSchema, "AAAAAAA=")).toBe(false);
    expect(accepts(pcmSchema, 12)).toBe(false);
  });
});

describe("the events", () => {
  test("the end has a message exactly when it was not asked for", () => {
    const ended = (reason: string, message: unknown) => ({ dictation: id, reason, message });
    for (const reason of ["finished", "cancelled"]) {
      expect(accepts(dictationEndedSchema, ended(reason, null))).toBe(true);
      expect(accepts(dictationEndedSchema, ended(reason, "x"))).toBe(false);
    }
    for (const reason of ["limit", "too_slow", "failed"]) {
      expect(accepts(dictationEndedSchema, ended(reason, "x"))).toBe(true);
      expect(accepts(dictationEndedSchema, ended(reason, "a".repeat(300)))).toBe(true);
      expect(accepts(dictationEndedSchema, ended(reason, "a".repeat(301)))).toBe(false);
      expect(accepts(dictationEndedSchema, ended(reason, null))).toBe(false);
    }
    expect(accepts(dictationEndedSchema, ended("lost", null))).toBe(false);
  });
});

describe("cloud dictation", () => {
  test("keys use only non-space printable ASCII and stay within 1024 characters", () => {
    const valid = (key: string) =>
      accepts(methods["dictation.setKey"].params, { provider: "xai", key });
    expect(valid("!")).toBe(true);
    expect(valid("~".repeat(1024))).toBe(true);
    for (const key of ["", "a".repeat(1025), "a b", "a\n", "a\t", "\x7f", "é"])
      expect(valid(key)).toBe(false);
    expect(accepts(methods["dictation.removeKey"].params, { provider: "local" })).toBe(false);
    expect(methods["dictation.consent"].params.parse({ provider: "openai" }).given).toBe(true);
  });

  test("model names, providers, addresses and fallback are bounded", () => {
    const valid = (value: unknown) => accepts(methods["dictation.configure"].params, value);
    expect(valid({ cloudModels: { groq: "x".repeat(200), custom: "A0.b-/:_" } })).toBe(true);
    for (const model of ["", "x".repeat(201), "with space", "x\n", "a@b"])
      expect(valid({ cloudModels: { custom: model } })).toBe(false);
    for (const invalid of [
      { provider: "unknown" },
      { cloudModels: { local: "one" } },
      { customAddress: "a".repeat(2049) },
      { cloudFallback: 0 },
      {},
    ])
      expect(valid(invalid)).toBe(false);
    expect(valid({ customAddress: "a".repeat(2048) })).toBe(true);
    const result = (model: string) =>
      accepts(methods["dictation.begin"].result, { dictation: id, model, liveText: false });
    expect(result("cloud.openai")).toBe(true);
    expect(result("cloud:openai")).toBe(false);
    expect(valid({ model: "cloud:openai" })).toBe(false);
  });
});

test("a full list of maximum length spellings fits in two megabytes", () => {
  const long = (index: number) => "𐐀".repeat(60) + String(index).padStart(4, "0");
  const terms = Array.from({ length: 500 }, (_, i) => ({
    id: id.slice(0, -4) + String(i).padStart(4, "0"),
    term: long(i * 9),
    heardAs: Array.from({ length: 8 }, (_, j) => long(i * 9 + j + 1)),
    updated: Number.MAX_SAFE_INTEGER,
  }));
  const schema = methods["dictation.wordList"].result;
  const result = schema.parse({ project: id, terms, limit: 500 });
  expect(encodeMessage({ type: "reply", id: 1, result }).byteLength).toBeLessThan(2_000_000);
  expect(accepts(schema, { ...result, terms: [...terms, terms[0]] })).toBe(false);
});

test("old states preserve missing clean-up, old endings default to none and the switch works alone", () => {
  const { cleanUp: _, ...old } = dictationStateSchema.parse(eventExamples["dictation.changed"][0]);
  for (const schema of [methods["dictation.subscribe"].result, events["dictation.changed"].data]) {
    expect(schema.parse(old)).not.toHaveProperty("cleanUp");
    expect(schema.parse({ ...old, cleanUp: false }).cleanUp).toBe(false);
  }
  expect(accepts(dictationStateSchema, { ...old, cleanUp: 1 })).toBe(false);
  const configure = methods["dictation.configure"].params;
  for (const cleanUp of [true, false]) expect(configure.parse({ cleanUp })).toEqual({ cleanUp });
  for (const cleanUp of [undefined, null, "yes"])
    expect(accepts(configure, { cleanUp })).toBe(false);
  const begin = methods["dictation.begin"].params;
  for (const agent of ["a", "a" + "1".repeat(63)])
    expect(begin.parse({ agent, project: id })).toEqual({ agent, project: id });
  for (const agent of ["", "a".repeat(65), "a-b", "0a", "A", "é", null])
    expect(accepts(begin, { agent })).toBe(false);
});

test("each end reason accepts bounded counts and an optional summary", () => {
  const counts = { revised: 0, unchanged: 0, discarded: 0, skipped: 0, failure: null };
  for (const data of eventExamples["dictation.ended"]) {
    const { cleanUp: _, ...old } = dictationEndedSchema.parse(data);
    expect(dictationEndedSchema.parse(old).cleanUp).toBeNull();
    const valid = (change: object) =>
      accepts(dictationEndedSchema, { ...old, cleanUp: { ...counts, ...change } });
    for (const key of ["revised", "unchanged", "discarded", "skipped"]) {
      expect(valid({ [key]: Number.MAX_SAFE_INTEGER })).toBe(true);
      for (const value of [undefined, -1, 0.1, Number.MAX_SAFE_INTEGER + 1])
        expect(valid({ [key]: value })).toBe(false);
    }
    expect(valid({ failure: "🙂".repeat(300) })).toBe(true);
    for (const failure of [undefined, "", "🙂".repeat(301)]) expect(valid({ failure })).toBe(false);
  }
});

test("a revision uses the piece bounds even with maximum escaping", () => {
  const schema = events["dictation.revised"].data;
  const data = schema.parse({
    dictation: "x".repeat(64),
    piece: Number.MAX_SAFE_INTEGER,
    text: "\u0001".repeat(4000),
  });
  expect(encodeMessage({ type: "event", name: "dictation.revised", data }).byteLength).toBeLessThan(
    25 * 1024,
  );
  for (const change of [
    { dictation: "" },
    { dictation: "a".repeat(65) },
    { piece: -1 },
    { piece: 0.1 },
    { piece: Number.MAX_SAFE_INTEGER + 1 },
    { text: "" },
    { text: "x".repeat(4001) },
  ])
    expect(accepts(schema, { ...data, ...change })).toBe(false);
});

test("recognition settings are independent, including explicit false and null", () => {
  const old = dictationStateSchema.parse(eventExamples["dictation.changed"][0]);
  const options = {
    language: "fr",
    translateToEnglish: true,
    filterSilence: false,
    removeFillers: false,
    liveText: false,
    unloadAfterMinutes: null,
  };
  const extended = {
    ...old,
    ...options,
    models: old.models.map((model) => ({
      ...model,
      languageCodes: ["en", "fr"],
      canTranslateToEnglish: true,
    })),
  };
  for (const schema of [methods["dictation.subscribe"].result, events["dictation.changed"].data]) {
    expect(schema.parse(old)).toEqual(old);
    expect(schema.parse(extended)).toEqual(extended);
  }
  const configure = methods["dictation.configure"].params;
  for (const [key, value] of Object.entries(options))
    expect(configure.parse({ [key]: value })).toEqual({ [key]: value });
  expect(
    configure.parse({ language: null, translateToEnglish: false, unloadAfterMinutes: 0 }),
  ).toEqual({ language: null, translateToEnglish: false, unloadAfterMinutes: 0 });
  for (const bad of [
    { language: "FR" },
    { language: "french" },
    { unloadAfterMinutes: 3 },
    { liveText: null },
    { removeFillers: 1 },
    { filterSilence: "yes" },
  ]) {
    expect(accepts(configure, bad)).toBe(false);
    expect(accepts(dictationStateSchema, { ...old, ...bad })).toBe(false);
  }
  expect(methods["dictation.unload"].params.parse({})).toEqual({});
  expect(methods["dictation.unload"].result.parse({})).toEqual({});
});
