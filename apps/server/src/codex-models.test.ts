import { plainText } from "./clean-text.ts";
import { expect, test } from "vite-plus/test";
import { configuredModels, readModel, type CodexModel } from "./codex-models.ts";

test("offers Fast only when Codex advertises a matching service tier", () => {
  const model = { model: "example", serviceTiers: [{ id: "priority", name: "Fast" }] };
  expect(readModel(model, plainText)).toMatchObject({
    fastTier: "priority",
    listed: { fast: true },
  });
  expect(readModel({ model: "example", additionalSpeedTiers: ["fast"] }, plainText)?.fastTier).toBe(
    "fast",
  );
  expect(
    readModel({ model: "example", serviceTiers: [{ id: "other" }] }, plainText)?.listed.fast,
  ).toBeUndefined();
});

test("capitalizes Ultra and Persistent without changing their effort IDs", () => {
  const model = readModel(
    {
      model: "example",
      supportedReasoningEfforts: [{ reasoningEffort: "ultra" }, { reasoningEffort: "persistent" }],
    },
    plainText,
  );
  expect(model?.listed.thinkingLevels).toEqual([
    { id: "ultra", name: "Ultra" },
    { id: "persistent", name: "Persistent" },
  ]);
});

const efforts = (...ids: string[]) => ids.map((reasoningEffort) => ({ reasoningEffort }));
const models = [
  readModel(
    {
      model: "big",
      isDefault: true,
      defaultReasoningEffort: "low",
      supportedReasoningEfforts: efforts("low", "max"),
    },
    plainText,
  ),
  readModel(
    {
      model: "small",
      defaultReasoningEffort: "medium",
      supportedReasoningEfforts: efforts("medium"),
    },
    plainText,
  ),
] as CodexModel[];
const defaults = (config?: Record<string, unknown>) =>
  configuredModels(models, config && { config }).map(({ effort, listed }) => [
    listed.id,
    listed.default,
    listed.defaultThinkingLevel,
    effort,
  ]);

test("each model keeps the level Codex lists for it when the person set none", () => {
  const own = [
    ["big", true, "low", "low"],
    ["small", false, "medium", "medium"],
  ];
  expect(defaults()).toEqual(own);
  expect(defaults({ model: null, model_reasoning_effort: null })).toEqual(own);
});

test("the person's model and level are the defaults, for each model that offers the level", () => {
  expect(defaults({ model: "small", model_reasoning_effort: "max" })).toEqual([
    ["big", false, "max", "max"],
    ["small", true, "medium", "medium"],
  ]);
});
