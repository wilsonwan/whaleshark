import { describe, expect, test } from "vite-plus/test";
import {
  dictationAudioParamsSchema,
  dictationEndedSchema,
  dictationPreviewSchema,
  dictationStateSchema,
  dictationTextSchema,
  maxAudioChunkSamples,
  maxDictationRecordingSamples,
  maxPieceTextLength,
  maxPreviewTentativeLength,
  pcmSchema,
  maxBeginTerms,
} from "./dictation.ts";
import { eventExamples, methodExamples } from "./examples.ts";
import { encodeMessage, errorCode } from "./messages.ts";
import { events, methods } from "./methods.ts";

const id = "5d2f6a3e-8c1b-4e7a-9b04-1f3c2a6d7e90";
const accepts = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;
const base64 = (bytes: number) => btoa("\u0001".repeat(bytes));
const pcm = (samples: number) => base64(samples * 2);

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

  test("a string far over the largest chunk is refused", () => {
    expect(accepts(pcmSchema, "A".repeat(1_000_000))).toBe(false);
  });

  test("the params need a dictation id, a number and the samples", () => {
    const params = { dictation: id, seq: 0, pcm: pcm(3200) };
    expect(accepts(dictationAudioParamsSchema, params)).toBe(true);
    expect(accepts(dictationAudioParamsSchema, { ...params, seq: -1 })).toBe(false);
    expect(accepts(dictationAudioParamsSchema, { ...params, seq: 1.5 })).toBe(false);
    expect(accepts(dictationAudioParamsSchema, { ...params, dictation: "a/b" })).toBe(false);
    expect(accepts(dictationAudioParamsSchema, { ...params, dictation: "a".repeat(65) })).toBe(
      false,
    );
    expect(maxDictationRecordingSamples).toBe(10 * 60 * 16_000);
  });
});

describe("the events", () => {
  test("a piece's text is 1 to 4,000 characters", () => {
    const text = (value: string) => ({ dictation: id, piece: 0, text: value });
    expect(accepts(dictationTextSchema, text("a"))).toBe(true);
    expect(accepts(dictationTextSchema, text("a".repeat(maxPieceTextLength)))).toBe(true);
    expect(accepts(dictationTextSchema, text("a".repeat(maxPieceTextLength + 1)))).toBe(false);
    expect(accepts(dictationTextSchema, text(""))).toBe(false);
  });

  test("a preview holds up to 4,000 and 1,000 characters, empty or not", () => {
    const preview = (committed: string, tentative: string) => ({
      dictation: id,
      piece: 3,
      committed,
      tentative,
    });
    expect(accepts(dictationPreviewSchema, preview("", ""))).toBe(true);
    expect(
      accepts(
        dictationPreviewSchema,
        preview("a".repeat(maxPieceTextLength), "b".repeat(maxPreviewTentativeLength)),
      ),
    ).toBe(true);
    expect(accepts(dictationPreviewSchema, preview("a".repeat(maxPieceTextLength + 1), ""))).toBe(
      false,
    );
    expect(
      accepts(dictationPreviewSchema, preview("", "b".repeat(maxPreviewTentativeLength + 1))),
    ).toBe(false);
  });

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

describe("the state and the table", () => {
  test("every example state says whether a dictation runs", () => {
    const states = methodExamples["dictation.subscribe"].result;
    expect(states.map((state) => (state as { dictating: boolean }).dictating)).toContain(true);
    expect(states.map((state) => (state as { dictating: boolean }).dictating)).toContain(false);
    const { dictating: _, ...without } = states[0] as { dictating: boolean };
    expect(accepts(dictationStateSchema, without)).toBe(false);
  });

  test("the methods and events are in their tables, with an example of each end", () => {
    for (const name of [
      "dictation.begin",
      "dictation.audio",
      "dictation.finish",
      "dictation.cancel",
    ] as const) {
      expect(methods[name].params.safeParse(methodExamples[name].params[0]).success).toBe(true);
    }
    const reasons = eventExamples["dictation.ended"].map(
      (data) => (data as { reason: string }).reason,
    );
    expect(reasons).toEqual(["finished", "cancelled", "limit", "too_slow", "failed"]);
  });

  test("the new error codes", () => {
    expect(errorCode.modelMissing).toBe("model_missing");
    expect(errorCode.audioOutOfOrder).toBe("audio_out_of_order");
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

test("a project on begin is optional, and only the list methods take null", () => {
  const schema = methods["dictation.begin"].params;
  expect(schema.parse({ project: id })).toEqual({ project: id });
  expect(schema.safeParse({ project: null }).success).toBe(false);
  expect(methods["dictation.wordList"].params.parse({ project: null })).toEqual({ project: null });
  expect(accepts(methods["dictation.updateTerm"].params, { id })).toBe(false);
  expect(accepts(methods["dictation.addTerm"].params, { project: null, term: "a" })).toBe(false);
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

test("begin takes an engine and one project's terms, both bounded", () => {
  const begin = methods["dictation.begin"].params;
  const term = { term: "Whaleshark", heardAs: ["whale shark"] };
  expect(begin.parse({ engine: "local" })).toEqual({ engine: "local" });
  expect(begin.parse({ engine: "groq", terms: [term] })).toEqual({ engine: "groq", terms: [term] });
  expect(accepts(begin, { engine: "cloud" })).toBe(false);
  expect(accepts(begin, { terms: Array.from({ length: maxBeginTerms }, () => term) })).toBe(true);
  expect(accepts(begin, { terms: Array.from({ length: maxBeginTerms + 1 }, () => term) })).toBe(
    false,
  );
  expect(accepts(begin, { terms: [{ term: "a", heardAs: ["A"] }] })).toBe(false);
});
