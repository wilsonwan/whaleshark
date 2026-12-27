import { maxModels } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { hiding } from "./model-view";
import { noCapabilities, type Agent, type Model } from "../sessions";
import {
  agentSetup,
  hidden,
  added,
  groupOf,
  offeredAgents,
  orderedModels,
  pickerModels,
  placed,
  removed,
  shown,
  withSetup,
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
    const preference = hidden({}, ["a1", "b2"]);
    expect(ids(pickerModels(listed, preference, null))).toEqual(["a2", "b1"]);
    expect(ids(pickerModels(listed, preference, "b2"))).toEqual(["a2", "b1", "b2"]);
    expect(ids(pickerModels(listed, shown(preference, ["a1", "b2"]), null))).toEqual([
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

  test("adding a displaced model after Hide all shows it again", () => {
    const full = Array.from({ length: maxModels - 1 }, (_, i) => model(`m${i}`)).concat(
      model("last"),
    );
    const { setup } = hiding({ only: null }, full, full, new Map());
    const first = added(setup, full, "extra", "");
    if ("error" in first) throw new Error(first.error);
    const extra = model("extra", undefined, { added: true });
    const next = added(first.preference, [...full.slice(0, -1), extra], "last", "");
    if ("error" in next) throw new Error(next.error);
    const restored = [...full.slice(0, -2), model("last"), extra];
    expect(ids(pickerModels(restored, next.preference, null))).toEqual(["last", "extra"]);
  });

  test("removing one forgets where it was shown and started", () => {
    const preference = {
      added: [{ id: "new" }],
      hidden: ["new"],
      order: ["new", "a1"],
      startWith: "new",
    };
    expect(
      withSetup({ agentPreferences: { x: preference } }, "x", (current) => removed(current, "new")),
    ).toEqual({
      agentPreferences: { x: { order: ["a1"] } },
      changed: { agentPreferences: ["x/added", "x/hidden", "x/order", "x/startWith"] },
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

describe("an agent limited to some models", () => {
  const choices = {
    agentPreferences: { x: { hidden: ["a2"], order: ["b2"] } },
    onlyModels: { x: ["a1", "a2"], other: ["z"] },
  };

  test("lists only those, without any an app that knows no list hid, and one in use", () => {
    const setup = agentSetup(choices, "x");
    expect(ids(pickerModels(listed, setup, null))).toEqual(["a1"]);
    expect(ids(pickerModels(listed, setup, "b1"))).toEqual(["a1", "b1"]);
  });

  test("shows a model added by id, and names it no more once it is removed", () => {
    const result = added(agentSetup(choices, "x"), listed, "new", "");
    if ("error" in result) throw new Error(result.error);
    expect(result.preference.only).toEqual(["a1", "a2", "new"]);
    expect(removed(result.preference, "new").only).toEqual(["a1", "a2"]);
  });

  test("is written only when it changes, and leaves the lists of other agents", () => {
    expect(withSetup(choices, "x", (setup) => ({ ...setup, off: true }))).toEqual({
      agentPreferences: { x: { hidden: ["a2"], order: ["b2"], off: true } },
      changed: { agentPreferences: ["x/off"] },
    });
    expect(withSetup(choices, "x", (setup) => ({ ...setup, only: null })).changed).toEqual({
      agentPreferences: [],
      onlyModels: ["x"],
    });
    expect(withSetup(choices, "x", (setup) => shown(setup, ["b1"])).onlyModels).toEqual({
      x: ["a1", "a2", "b1"],
      other: ["z"],
    });
    expect(withSetup(choices, "x", (setup) => ({ ...setup, only: null })).onlyModels).toEqual({
      other: ["z"],
    });
  });

  test("is never sent to a server that does not know it", () => {
    const older = { agentPreferences: {} };
    expect(agentSetup(older, "x")).toEqual({});
    expect(withSetup(older, "x", (setup) => hidden(setup, ["a1"]))).toEqual({
      agentPreferences: { x: { hidden: ["a1"] } },
      changed: { agentPreferences: ["x/hidden"] },
    });
  });
});

test("a change of an agent's variables names only those that differ", () => {
  const env = [
    { name: "A", value: "1" },
    { name: "B", value: "1" },
    { name: "KEY", secret: true as const },
  ];
  const next = [env[0]!, { name: "C", value: "1" }, env[2]!];
  const { changed } = withSetup({ agentPreferences: { x: { env } } }, "x", (setup) => ({
    ...setup,
    env: next,
  }));
  expect(changed).toEqual({ agentPreferences: ["x/env/B", "x/env/C"] });
});
