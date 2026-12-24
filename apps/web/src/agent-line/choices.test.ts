import { expect, test } from "vite-plus/test";
import type { ModelList } from "../new-session/models";
import type { Model } from "../sessions";
import { chosenModel, modelItems, modelProviders } from "./choices";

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

test("a list that marks no default starts with one row for the agent's default", () => {
  const items = modelItems(list(model("a"), model("b")), null);
  expect(labels(items)).toEqual(["Agent's default", "A", "B"]);
  expect(items[0]!.value).toBe("");
  expect(labels(modelItems(list(), null))).toEqual(["Agent's default"]);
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

test("only Claude Code's id for its own default counts as no choice", () => {
  expect(chosenModel("claudecode", "default")).toBeNull();
  expect(chosenModel("claudecode", "opus")).toBe("opus");
  expect(chosenModel("codex", "default")).toBe("default");
  expect(chosenModel("claudecode", null)).toBeNull();
});
