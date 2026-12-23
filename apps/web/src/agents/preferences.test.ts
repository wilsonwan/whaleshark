import { describe, expect, test } from "vite-plus/test";
import { noCapabilities, type Agent, type Model } from "../sessions";
import {
  added,
  groupOf,
  offeredAgents,
  orderedModels,
  pickerModels,
  placed,
  removed,
  shown,
  withPreference,
} from "./preferences";

const model = (id: string, provider?: string, more: Partial<Model> = {}): Model => ({
  id,
  name: id.toUpperCase(),
  description: null,
  isDefault: false,
  levels: [],
  ...(provider && { provider }),
  ...more,
});
const ids = (models: readonly Model[]) => models.map((entry) => entry.id);
const listed = [model("a1", "A"), model("b1", "B"), model("a2", "A"), model("b2", "B")];

describe("the order of models", () => {
  test("keeps providers where first listed and applies the saved order inside each", () => {
    expect(ids(orderedModels(listed, undefined))).toEqual(["a1", "a2", "b1", "b2"]);
    expect(ids(orderedModels(listed, ["b2", "a2"]))).toEqual(["a2", "a1", "b2", "b1"]);
  });

  test("moves a model within its group only", () => {
    const order = (id: string, place: number, before = {}) =>
      ids(orderedModels(listed, placed(before, listed, id, place)?.order));
    expect(order("a2", 0)).toEqual(["a2", "a1", "b1", "b2"]);
    expect(order("b2", 0)).toEqual(["a1", "a2", "b2", "b1"]);
    expect(order("b2", 0, { order: ["a2", "a1"] })).toEqual(["a2", "a1", "b2", "b1"]);
    expect(placed({}, listed, "a2", 2)).toBeNull();
    expect(placed({}, listed, "a2", 1)).toBeNull();
  });

  test("names no more models than it must, and refuses what a server would not keep", () => {
    const many = Array.from({ length: 300 }, (_, i) => model("m" + i));
    const top = placed({}, many, "m2", 0)!;
    expect(top.order).toEqual(["m2", "m0", "m1"]);
    expect(placed(top, many, "m99", 3)!.order).toHaveLength(100);
    expect(placed({}, many, "m250", 0)).toBeNull();
  });

  test("puts an added model without a provider under Added by you", () => {
    expect(groupOf(model("x", undefined, { added: true }))).toBe("Added by you");
    expect(groupOf(model("x", "A", { added: true }))).toBe("A");
  });
});

describe("the picker's models", () => {
  test("leave out hidden models, but not the one in use", () => {
    const preference = shown({}, ["a1", "b2"], false);
    expect(ids(pickerModels(listed, preference, null))).toEqual(["a2", "b1"]);
    expect(ids(pickerModels(listed, preference, "b2"))).toEqual(["a2", "b1", "b2"]);
    expect(ids(pickerModels(listed, shown(preference, ["a1", "b2"], true), null))).toEqual([
      "a1",
      "a2",
      "b1",
      "b2",
    ]);
  });
});

describe("adding a model", () => {
  test("refuses an empty, malformed or duplicate id", () => {
    expect(added({}, listed, "  ", "")).toEqual({ error: "Enter the model's id." });
    expect(added({}, listed, "two words", "")).toHaveProperty("error");
    expect(added({}, listed, "a1", "")).toEqual({
      error: "The agent already lists this model.",
    });
    const once = added({}, listed, " new ", " New ");
    expect(once).toEqual({ preference: { added: [{ id: "new", name: "New" }] } });
    if ("error" in once) throw new Error(once.error);
    expect(added(once.preference, listed, "new", "")).toEqual({
      error: "You already added this model.",
    });
  });

  test("removing one forgets where it was shown and started", () => {
    const preference = {
      added: [{ id: "new" }],
      hidden: ["new"],
      order: ["new", "a1"],
      startWith: "new",
    };
    expect(withPreference({ x: preference }, "x", (current) => removed(current, "new"))).toEqual({
      x: { order: ["a1"] },
    });
  });
});

test("an agent turned off is left out of the list, unless kept", () => {
  const agent = (id: string): Agent => ({
    id,
    name: id,
    state: "ready",
    version: null,
    message: null,
    modes: null,
    capabilities: noCapabilities,
  });
  const list = { status: "listed" as const, agents: [agent("on"), agent("off")] };
  const preferences = { off: { off: true } };
  expect(offeredAgents(list, preferences)).toEqual({ status: "listed", agents: [agent("on")] });
  expect(offeredAgents(list, preferences, "off")).toBe(list);
});
