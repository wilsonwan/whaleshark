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
  const begin = () => source.begin(() => {});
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
