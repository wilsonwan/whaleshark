import { expect, test } from "vite-plus/test";
import { accuracy, modelWords, orderModels, speedOn, speedShown } from "./measures";
import { sampleDictation } from "./mock-source";

const { models } = sampleDictation();
const measuresOf = (id: string) => models.find((model) => model.id === id)!.measured!;

test("a number comes with the steps it fills", () => {
  const unified = measuresOf("parakeet-unified-en");
  expect(accuracy(unified)).toEqual({ steps: 4, text: "96.0% of words" });
  expect(speedShown(unified, "cpu")).toEqual({ steps: 4, text: "30 s in 2.1 s" });
  expect(speedShown(unified, "gpu")).toEqual({ steps: 5, text: "30 s in 1.2 s" });
  expect(accuracy({ ...unified, wordErrors: 60 }).steps).toBe(1);
  expect(speedShown({ ...unified, cpuSpeed: 0.5 }, "cpu").steps).toBe(1);
});

test("the CPU's speed counts when it is chosen, and when there is no GPU that works", () => {
  expect(speedOn({ device: "auto", gpu: { state: "available" } })).toBe("gpu");
  expect(speedOn({ device: "cpu", gpu: { state: "available" } })).toBe("cpu");
  expect(speedOn({ device: "gpu", gpu: { state: "failed", message: "" } })).toBe("cpu");
  expect(speedOn({ device: "auto", gpu: { state: "none" } })).toBe("cpu");
});

test("the words follow the numbers, one for a model at most", () => {
  expect([...modelWords(models, "cpu")]).toEqual([
    ["parakeet-unified-en", "Best for English"],
    ["qwen3-asr-1.7b", "Most accurate"],
    ["cohere-2-nano", "Fastest"],
  ]);
  const perfect = models.map((model) =>
    model.id === "parakeet-tdt-v2"
      ? { ...model, measured: { wordErrors: 1, cpuSpeed: 90, gpuSpeed: 90 } }
      : model,
  );
  expect([...modelWords(perfect, "gpu")]).toEqual([["parakeet-tdt-v2", "Best for English"]]);
});

test("a model without measures comes last and gets no word", () => {
  const { measured: _, ...bare } = models[0]!;
  const some = [bare, ...models.slice(1)];
  for (const order of ["suggested", "accuracy", "speed"] as const)
    expect(orderModels(some, order, "gpu").at(-1)!.id).toBe(bare.id);
  expect(modelWords(some, "gpu").has(bare.id)).toBe(false);
});
