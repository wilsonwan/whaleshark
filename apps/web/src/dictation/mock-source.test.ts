import { describe, expect, test } from "vite-plus/test";
import { createMockDictationSource, ticksPerDownload } from "./mock-source";
import type { DictationStatus } from "./source";

function clock() {
  const ticks = new Set<() => void>();
  return {
    ticker: (tick: () => void) => {
      ticks.add(tick);
      return () => {
        ticks.delete(tick);
      };
    },
    advance: (times = 1) => {
      for (let i = 0; i < times; i++) for (const tick of ticks) tick();
    },
    running: () => ticks.size,
  };
}

function download(status: DictationStatus, id: string) {
  if (status.status !== "available") throw new Error("Dictation is not available");
  return status.state.models.find((model) => model.id === id)?.download;
}

describe("the mock dictation source", () => {
  test("is sample data with the seven models in the server's order, the first chosen", () => {
    const source = createMockDictationSource({ ticker: clock().ticker });
    const status = source.state();
    expect(source.sample).toBe(true);
    if (status.status !== "available") throw new Error("Dictation is not available");
    expect(status.state.models.map((model) => model.id)).toEqual([
      "cohere-2-nano",
      "cohere-2",
      "parakeet-unified-en",
      "parakeet-tdt-v2",
      "parakeet-tdt-v3",
      "qwen3-asr-0.6b",
      "qwen3-asr-1.7b",
    ]);
    expect(status.state.model).toBe("cohere-2-nano");
  });

  test("a download advances on its timer, and stops it once ready", async () => {
    const timer = clock();
    const source = createMockDictationSource({ ticker: timer.ticker });
    expect(await source.download("cohere-2")).toEqual({ ok: true, value: undefined });
    expect(download(source.state(), "cohere-2")).toEqual({
      state: "downloading",
      received: 0,
      total: 2352361856,
    });
    timer.advance();
    expect(download(source.state(), "cohere-2")).toMatchObject({ received: 235236186 });
    timer.advance(ticksPerDownload);
    expect(download(source.state(), "cohere-2")).toEqual({ state: "ready" });
    expect(timer.running()).toBe(0);
  });

  test("one download at a time, and cancel stops it", async () => {
    const timer = clock();
    const source = createMockDictationSource({ ticker: timer.ticker });
    await source.download("cohere-2");
    expect(await source.download("qwen3-asr-0.6b")).toMatchObject({
      ok: false,
      failure: { code: "download_busy" },
    });
    await source.cancelDownload("cohere-2");
    expect(download(source.state(), "cohere-2")).toEqual({ state: "absent" });
    expect(timer.running()).toBe(0);
  });

  test("refuses to delete the chosen model while a dictation runs", async () => {
    const source = createMockDictationSource({ ticker: clock().ticker });
    source.update({ dictating: true });
    expect(await source.deleteModel("cohere-2-nano")).toMatchObject({
      ok: false,
      failure: { code: "dictation_busy" },
    });
    source.update({ dictating: false });
    expect(await source.deleteModel("cohere-2-nano")).toEqual({ ok: true, value: undefined });
    expect(download(source.state(), "cohere-2-nano")).toEqual({ state: "absent" });
  });

  test("Try the GPU again forgets a failed GPU", async () => {
    const source = createMockDictationSource({ ticker: clock().ticker });
    source.update({ gpu: { state: "failed", message: "lost" } });
    await source.resetGpu();
    expect(source.state()).toMatchObject({ state: { gpu: { state: "available" } } });
  });
});

test("Custom needs both fields, consent for the current address and a key", async () => {
  const source = createMockDictationSource({ ticker: clock().ticker });
  const provider = "custom";
  const address = "https://example.test/v1";
  const begin = () => source.begin(() => {}, {});
  await source.configure({ provider });
  expect(await begin()).toMatchObject({ failure: { code: "invalid_params" } });
  await source.configure({ cloudModels: { custom: "model" }, customAddress: address });
  expect((await source.consent({ provider, address: "old", given: true })).ok).toBe(false);
  expect(await begin()).toMatchObject({ failure: { code: "cloud_consent_needed" } });
  await source.consent({ provider, address, given: true });
  expect(await begin()).toMatchObject({ failure: { code: "cloud_key_missing" } });
  await source.setKey({ provider, key: "dummy-custom" });
  expect(JSON.stringify(source.state()).includes("dummy-custom")).toBe(false);
  expect(await begin()).toMatchObject({ value: { model: "cloud.custom", liveText: false } });
  await source.configure({ customAddress: address + "/other" });
  expect(await begin()).toMatchObject({ failure: { code: "cloud_consent_needed" } });
  expect(source.state()).toMatchObject({
    state: {
      dictating: false,
      cloud: {
        providers: expect.arrayContaining([
          expect.objectContaining({ id: provider, keySet: true, consented: false }),
        ]),
      },
    },
  });
});

test("the mock validates recording targets and clean-up leaves cloud settings intact", async () => {
  const source = createMockDictationSource({ ticker: clock().ticker });
  for (const params of [
    { project: "p".repeat(201) },
    { agent: "a".repeat(65) },
    { agent: "sample-" + "a".repeat(58) },
    { agent: "other-agent" },
    { agent: "" },
    { project: "" },
  ]) {
    expect(await source.begin(() => {}, params)).toMatchObject({
      ok: false,
      failure: { code: "invalid_params" },
    });
  }
  const begun = await source.begin(() => {}, { project: "p", agent: "sample-ready" });
  if (!begun.ok) throw new Error("Sample agent rejected");
  await source.cancel(begun.value.dictation);
  await source.configure({ provider: "groq" });
  await source.consent({ provider: "groq", given: true });
  const status = source.state();
  if (status.status !== "available") throw new Error("Missing state");
  expect(status.state.cleanUp).toBe(false);
  for (const cleanUp of [true, false]) {
    expect((await source.configure({ cleanUp })).ok).toBe(true);
    expect(source.state()).toEqual({ ...status, state: { ...status.state, cleanUp } });
  }
});

test("sample lists are independent, normalize changes and reserve both preferred and heard spellings", async () => {
  const source = createMockDictationSource({ ticker: clock().ticker });
  const invalid = source.wordList("");
  const release = invalid.subscribe(() => {});
  await Promise.resolve();
  expect(invalid.snapshot()).toMatchObject({ failure: { code: "invalid_params" } });
  expect(
    await source.addTerm({ project: "p".repeat(201), term: "Alpha", heardAs: [] }),
  ).toMatchObject({ failure: { code: "invalid_params" } });
  release();
  const personal = source.wordList(null);
  const project = "p";
  const list = source.wordList(project);
  const stop = personal.subscribe(() => {});
  let changes = 0;
  const off = list.subscribe(() => changes++);
  await Promise.resolve();
  const initial = personal.snapshot();
  if (!initial?.ok) throw new Error("Missing personal list");
  expect(initial.value.terms).toHaveLength(12);
  expect(list.snapshot()).toEqual({ ok: true, value: { project, limit: 500, terms: [] } });
  const add = (term: string, ...heardAs: string[]) => source.addTerm({ project, term, heardAs });
  const added = await add("  Cafe\u0301,  𐐀 ", "coffee");
  if (!added.ok) throw new Error("Add failed");
  const { id } = added.value;
  expect(added.value.term).toBe("Café, 𐐀");
  expect(await add("CAFÉ, 𐐀")).toMatchObject({ failure: { code: "term_exists" } });
  for (const refusal of [add("COFFEE"), add("Tea", "coffee"), add("Tea", "CAFÉ, 𐐀")]) {
    expect(await refusal).toMatchObject({ failure: { code: "heard_as_taken" } });
  }
  expect(await source.updateTerm({ id })).toMatchObject({ failure: { code: "invalid_params" } });
  expect(await source.updateTerm({ id, term: "Coffee" })).toMatchObject({
    failure: { code: "invalid_params" },
  });
  expect(await source.updateTerm({ id, term: "Shop" })).toMatchObject({
    value: { id, term: "Shop", heardAs: ["coffee"] },
  });
  expect(await source.updateTerm({ id, heardAs: ["store"] })).toMatchObject({
    value: { id, term: "Shop", heardAs: ["store"] },
  });
  expect(await source.removeTerm({ id })).toEqual({ ok: true, value: {} });
  expect(await source.removeTerm({ id })).toMatchObject({ failure: { code: "not_found" } });
  expect(await source.updateTerm({ id, term: "Gone" })).toMatchObject({
    failure: { code: "not_found" },
  });
  expect(changes).toBe(5);
  expect(personal.snapshot()).toBe(initial);
  expect(list.snapshot()).toMatchObject({ value: { terms: [] } });
  stop();
  off();
});

test("a full sample list still accepts aliases, including a repeat at eight", async () => {
  const source = createMockDictationSource({ ticker: clock().ticker });
  const project = "p";
  const add = (term: string) => source.addTerm({ project, term, heardAs: [] });
  const learn = (heardAs: string) => source.addHeardAs({ project, term: "New", heardAs });
  expect(await learn("NEW")).toMatchObject({ failure: { code: "invalid_params" } });
  expect(await learn("knew")).toMatchObject({ value: { term: "New", heardAs: ["knew"] } });
  for (let i = 1; i < 500; i++) expect((await add("term" + i)).ok).toBe(true);
  expect(await add("More")).toMatchObject({ failure: { code: "word_list_full" } });
  expect(await source.addHeardAs({ project, term: "More", heardAs: "Moor" })).toMatchObject({
    failure: { code: "word_list_full" },
  });
  for (let i = 1; i < 8; i++) expect((await learn("alias" + i)).ok).toBe(true);
  expect(await learn("alias8")).toMatchObject({ failure: { code: "invalid_params" } });
  const repeated = await source.addHeardAs({ project, term: "new", heardAs: "KNEW" });
  if (!repeated.ok) throw new Error("Duplicate alias failed");
  expect(repeated.value.term).toBe("New");
  expect(repeated.value.heardAs).toHaveLength(8);
});
