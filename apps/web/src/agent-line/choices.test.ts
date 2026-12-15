import { expect, test } from "vite-plus/test";
import type { ModelList } from "../new-session/models";
import type { Model } from "../sessions/data";
import { chosenModel, levelItems, modelItems } from "./choices";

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

test("levels have a Default step only when the default level is not known", () => {
  expect(labels(levelItems(model("a"), null))).toEqual(["Default", "Low", "High"]);
  expect(labels(levelItems(model("a", { defaultLevel: "high" }), null))).toEqual(["Low", "High"]);
});

test("only Claude Code's id for its own default counts as no choice", () => {
  expect(chosenModel("claudecode", "default")).toBeNull();
  expect(chosenModel("claudecode", "opus")).toBe("opus");
  expect(chosenModel("codex", "default")).toBe("default");
  expect(chosenModel("claudecode", null)).toBeNull();
});
