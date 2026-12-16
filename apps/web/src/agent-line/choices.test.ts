import { expect, test } from "vite-plus/test";
import type { ModelList } from "../new-session/models";
import type { Model } from "../sessions/data";
import { chosenModel, hearsMark, levelItems, modelItems, modelProviders } from "./choices";

const model = (id: string, fields: Partial<Model> = {}): Model => ({
  id,
  name: id.toUpperCase(),
  description: null,
  isDefault: false,
  levels: [
    { id: "low", name: "Low" },
    { id: "high", name: "High" },
  ],
  ...fields,
});
const list = (...models: Model[]): ModelList => ({ status: "listed", models });
const labels = (items: { label: string }[]) => items.map((item) => item.label);

test("a list that marks a default holds its models only", () => {
  expect(labels(modelItems(list(model("a"), model("b", { isDefault: true })), null))).toEqual([
    "A",
    "B",
  ]);
});

test("a list that marks no default starts with one row for the agent's default", () => {
  const items = modelItems(list(model("a"), model("b")), null);
  expect(labels(items)).toEqual(["Agent's default", "A", "B"]);
  expect(items[0]!.value).toBe("");
  expect(labels(modelItems(list(), null))).toEqual(["Agent's default"]);
});

test("a current model the list does not hold is shown by its id, and cannot be chosen", () => {
  const items = modelItems(list(model("a", { isDefault: true })), "retired");
  expect(items[0]).toEqual({ value: "retired", label: "retired", disabled: true });
  expect(labels(items)).toEqual(["retired", "A"]);
});

test("the default model is marked, before its description", () => {
  const items = modelItems(
    list(model("a", { isDefault: true }), model("b", { isDefault: true, description: "Fast" })),
    null,
  );
  expect(items.map((item) => item.detail)).toEqual(["Default", "Default · Fast"]);
});

test("levels are the model's own, with the default one marked when it is known", () => {
  expect(levelItems(model("a"), null)).toEqual([
    { value: "low", label: "Low" },
    { value: "high", label: "High" },
  ]);
  expect(levelItems(model("a", { defaultLevel: "high" }), null)).toEqual([
    { value: "low", label: "Low" },
    { value: "high", label: "High", detail: "Default" },
  ]);
});

test("providers are given only for an agent that lists models of several", () => {
  const from = (id: string, provider: string, fields: Partial<Model> = {}) =>
    model(id, { provider, ...fields });
  const several = list(from("a", "One"), from("b", "Two"), model("c"));
  expect([...modelProviders(several)]).toEqual([
    ["a", "One"],
    ["b", "Two"],
  ]);
  expect(modelItems(several, null).map((item) => item.note)).toEqual([
    undefined,
    "One",
    "Two",
    undefined,
  ]);
  expect(modelProviders(list(from("a", "One"), from("b", "One"))).size).toBe(0);
  expect(modelProviders(list(model("a"), model("b"))).size).toBe(0);
});

test("a description that only repeats the provider is left out when the provider is named", () => {
  const description = "Provider: openai";
  const detail = (fields: Partial<Model>) => modelItems(list(model("a", fields)), "a")[1]!.detail;
  expect(detail({ description, provider: "OpenAI" })).toBeUndefined();
  expect(detail({ description })).toBe(description);
  expect(detail({ description: "Fast", provider: "OpenAI" })).toBe("Fast");
});

test("only Claude Code's id for its own default counts as no choice", () => {
  expect(chosenModel("claudecode", "default")).toBeNull();
  expect(chosenModel("claudecode", "opus")).toBe("opus");
  expect(chosenModel("codex", "default")).toBe("default");
  expect(chosenModel("claudecode", null)).toBeNull();
});

test("a model that hears recordings carries the mark, and the others none", () => {
  const items = modelItems(list(model("a", { isDefault: true, audio: true }), model("b")), null);
  expect(items.map((item) => item.mark?.label)).toEqual([hearsMark, undefined]);
  expect(hearsMark).toBe("Hears recordings");
});
