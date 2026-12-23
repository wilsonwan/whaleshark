import { describe, expect, test } from "vite-plus/test";
import type { Model } from "../sessions";
import { hide, hiding, hidingText, inGroups, matching, searchable, show } from "./model-view";
import { visibility, type AgentSetup } from "./preferences";

const model = (id: string, name: string, provider?: string, added = false): Model => ({
  id,
  name,
  description: null,
  isDefault: false,
  levels: [],
  ...(provider && { provider }),
  ...(added && { added }),
});
const models = [
  model("anthropic/opus", "Claude Opus", "Anthropic"),
  model("openai/large", "GPT Large", "OpenAI"),
  model("anthropic/haiku", "Claude Haiku", "Anthropic"),
  model("mine", "Mine", undefined, true),
];
const entries = searchable(models);
const ids = (found: readonly { model: Model }[]) => found.map((entry) => entry.model.id);

describe("the search in an agent's models", () => {
  test("wants every word in the name, the id or the provider, in any order and case", () => {
    expect(ids(matching(entries, "  "))).toEqual(models.map(({ id }) => id));
    expect(ids(matching(entries, "HAIKU claude"))).toEqual(["anthropic/haiku"]);
    expect(ids(matching(entries, "openai/"))).toEqual(["openai/large"]);
    expect(ids(matching(entries, "anthropic"))).toEqual(["anthropic/opus", "anthropic/haiku"]);
    expect(ids(matching(entries, "gpt opus"))).toEqual([]);
  });

  test("keeps to one provider, and groups what it leaves by provider", () => {
    expect(ids(matching(entries, "", "OpenAI"))).toEqual(["openai/large"]);
    expect(ids(matching(entries, "claude", "OpenAI"))).toEqual([]);
    expect(
      inGroups(entries).map(({ title, models }) => [title, models.map(({ id }) => id)]),
    ).toEqual([
      ["Anthropic", ["anthropic/opus", "anthropic/haiku"]],
      ["OpenAI", ["openai/large"]],
      ["Added by you", ["mine"]],
    ]);
  });
});

describe("hiding and showing many models", () => {
  const inUse = new Map([["anthropic/opus", "new sessions start with it"]]);
  const many = (length: number) =>
    Array.from({ length }, (_, i) => model("m" + i, "M" + i, i % 5 ? "Most" : "Few"));
  const listed = (setup: AgentSetup, all: readonly Model[]) =>
    all.filter(({ id }) => visibility(setup)(id)).length;
  const text = (result: ReturnType<typeof hiding>) => hidingText(result, inUse);

  test("leaves those in use, and says which and why", () => {
    const setup = { hidden: ["mine"], startWith: "mine", only: null };
    const result = hiding(setup, models, models.slice(0, 1).concat(models[2]!), inUse);
    expect(result.setup).toEqual({ ...setup, hidden: ["mine", "anthropic/haiku"] });
    expect(result.hidden).toEqual(["anthropic/haiku"]);
    expect(text(result)).toBe("1 hidden. Claude Opus stays: new sessions start with it.");
  });

  test("goes over to a list once only models in use are left, and back once all are shown together", () => {
    const { setup } = hiding({ only: null }, models, models, inUse);
    expect(setup).toEqual({
      hidden: ["openai/large", "anthropic/haiku", "mine"],
      only: ["anthropic/opus"],
    });
    expect(visibility(setup)("added-later")).toBe(false);
    const some = show(setup, models, ["mine"]);
    expect(some.only).toEqual(["anthropic/opus", "mine"]);
    const rest = ["openai/large", "anthropic/haiku"];
    expect(show(some, models, rest).only).toHaveLength(4);
    expect(show(some, models, rest, true)).toEqual({ hidden: [], only: null });
  });

  test("goes over to a list when more are hidden than the other way has room for", () => {
    const all = many(500);
    const most = all.filter(({ provider }) => provider === "Most");
    const result = hiding({ hidden: ["gone"], only: null }, all, most, inUse);
    expect(text(result)).toBe("400 hidden.");
    expect(result.setup.only).toHaveLength(100);
    expect(result.setup.hidden).toHaveLength(100);
    expect(listed(result.setup, all)).toBe(100);
    const full = { hidden: all.slice(0, 100).map(({ id }) => id), only: null };
    expect(listed(hide(full, all, ["m200"]), all)).toBe(399);
    expect(listed(hide(full, null, ["m200"]), all)).toBe(400);
  });

  test("hides as many as an older server keeps, and says how many stay", () => {
    const all = many(500);
    const result = hiding({ hidden: ["gone"] }, all, all, inUse);
    expect(result.setup).toEqual({ hidden: ["gone", ...all.slice(0, 99).map(({ id }) => id)] });
    expect(text(result)).toBe(
      "99 hidden. 401 more stay, because an agent can have 100 hidden models.",
    );
  });

  test("leaves the list when it is full and few enough are hidden", () => {
    const all = many(590);
    const only = all.slice(0, 500).map(({ id }) => id);
    const next = show({ only }, all, ["m550"]);
    expect(next.only).toBeNull();
    expect(next.hidden).toHaveLength(89);
    expect(listed(next, all)).toBe(501);
    const more = many(700);
    expect(listed(show({ only }, more, ["m550"]), more)).toBe(500);
  });
});
