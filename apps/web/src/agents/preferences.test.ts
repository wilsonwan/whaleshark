import { describe, expect, test } from "vite-plus/test";
import { noCapabilities, type Agent, type Model } from "../sessions/data";
import {
  added,
  groupOf,
  moved,
  movedTo,
  offeredAgents,
  orderedModels,
  pickerModels,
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
    const up = moved({}, listed, "a2", -1);
    expect(ids(orderedModels(listed, up.order))).toEqual(["a2", "a1", "b1", "b2"]);
    expect(moved({}, listed, "a2", 1)).toEqual({});
    const dragged = movedTo({}, listed, "b2", "b1");
    expect(ids(orderedModels(listed, dragged.order))).toEqual(["a1", "a2", "b2", "b1"]);
    expect(movedTo({}, listed, "b2", "a1")).toEqual({});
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
