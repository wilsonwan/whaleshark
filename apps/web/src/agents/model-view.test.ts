import { describe, expect, test } from "vite-plus/test";
import type { Model } from "../sessions";
import { hiding, hidingText, inGroups, matching, searchable } from "./model-view";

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

describe("hiding many models", () => {
  const inUse = new Map([["anthropic/opus", "new sessions start with it"]]);

  test("leaves those in use, and says which and why", () => {
    const result = hiding({ hidden: ["mine"], startWith: "mine" }, models, inUse);
    expect(result.preference).toEqual({
      hidden: ["mine", "openai/large", "anthropic/haiku"],
      startWith: "mine",
    });
    expect(result.hidden).toEqual(["openai/large", "anthropic/haiku"]);
    expect(hidingText(result, inUse)).toBe(
      "2 hidden. Claude Opus stays: new sessions start with it.",
    );
  });

  test("hides as many as a server keeps, and says how many stay", () => {
    const many = Array.from({ length: 500 }, (_, i) => model("m" + i, "M" + i));
    const result = hiding({ hidden: ["gone"] }, many, inUse);
    expect(result.preference.hidden).toHaveLength(100);
    expect(hidingText(result, inUse)).toBe(
      "99 hidden. 401 more stay, because an agent can have 100 hidden models.",
    );
  });
});
