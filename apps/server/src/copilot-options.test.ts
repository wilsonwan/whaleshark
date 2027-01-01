import { RequestError } from "@agentclientprotocol/sdk";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect, vi } from "vite-plus/test";
import { copilotAgentsResultSchema, preferredContextTier } from "@whaleshark/protocol";
import { inspectModelLevels } from "./acp-listing.ts";
import { AcpModels } from "./acp-models.ts";
import { isObject } from "./acp-updates.ts";
import { plainText } from "./clean-text.ts";
import { copilot } from "./copilot.ts";
import { discoverCopilot, checkedTier } from "./copilot-agents.ts";

test("only trusted folders contribute local agent metadata and target ids cannot travel", () => {
  const home = mkdtempSync(join(tmpdir(), "copilot-options-"));
  try {
    const root = join(home, "repo");
    const folder = join(root, "nested");
    mkdirSync(folder, { recursive: true });
    mkdirSync(join(root, ".git"));
    for (const [base, sub, name] of [
      [home, ".copilot", "mine"],
      [root, ".github", "ours"],
    ] as const) {
      const dir = join(base, sub, "agents");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, name + ".agent.md"),
        "---\nname: Editor\ndescription: Edits drafts\n---\nPrivate body",
      );
    }
    const local = discoverCopilot(home, "p", folder, true);
    const data = copilotAgentsResultSchema.parse(local);
    expect(data.agents.map((a) => a.source)).toEqual(["user", "project"]);
    expect(data.agents[1]).toMatchObject({ name: "Editor", description: "Edits drafts" });
    expect(JSON.stringify(data)).not.toContain("Private body");
    expect(JSON.stringify(data)).not.toContain(home);
    const id = data.agents[1]!.id;
    expect(local.resolve(id)).toBe("ours");
    const second = join(home, "second");
    mkdirSync(second);
    expect(() => local.forWorktree(id, second)).toThrow();
    const mine = local.forWorktree(data.agents[0]!.id, second);
    expect(mine).not.toBe(data.agents[0]!.id);
    expect(discoverCopilot(home, "p", second, true).resolve(mine)).toBe("mine");
    const untrusted = discoverCopilot(home, "p", folder, false);
    expect(untrusted.agents).toHaveLength(1);
    expect(untrusted.message).toContain("trust");
    expect(() => untrusted.resolve(id)).toThrow();
    expect(() => discoverCopilot(home, "q", folder, true).resolve(id)).toThrow();
    expect(() => local.resolve(join(folder, "ours.md"))).toThrow();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("headless metadata retains prices, cleans text and rejects incompatible windows", async () => {
  const detail = {
    id: "custom",
    retentionNote: "One\nweek",
    retirementDate: "2030-12-31",
    defaultContextTier: "large",
    contextTiers: [
      { id: "small", tokens: 200000, extraCost: false },
      { id: "large", tokens: 936000, extraCost: true, priceNote: "2×\nper token" },
      { id: "unknown", tokens: 1000000 },
      { id: "bad id", tokens: 1 },
      { id: "none", tokens: -1 },
    ],
  };
  const inspect = new Set<string>();
  const [model] = await copilot.headlessModels!(
    async () => JSON.stringify({ result: { models: [detail] } }),
    plainText,
    inspect,
  );
  expect(inspect.has("custom")).toBe(true);
  expect(model).toMatchObject({
    retentionNote: "One week",
    retirementDate: detail.retirementDate,
    contextTiers: [
      { id: "small" },
      { id: "large", priceNote: "2× per token" },
      { id: "unknown", extraCost: null },
    ],
  });
  expect(checkedTier(model, null)).toBe("small");
  expect(() => checkedTier(model, "other")).toThrow();
  expect(
    preferredContextTier({
      contextTiers: [
        { id: "s", tokens: 1, extraCost: false },
        { id: "l", tokens: 2, extraCost: false },
      ],
    })?.id,
  ).toBe("l");
});

test("Copilot model pricing describes total windows, retention and the cost of each token type", async () => {
  const prices = { maxPromptTokens: 136000, inputPrice: 2, outputPrice: 10, cacheReadPrice: 1 };
  const model = (id: string, rates: object) => ({
    id,
    name: id,
    capabilities: { limits: { max_output_tokens: 64000 } },
    billing: { tokenPrices: { ...prices, longContext: { maxPromptTokens: 936000, ...rates } } },
    warningText: { dataRetention: "Kept for\none day" },
    metadata: { retirementDate: "2030-12-31" },
  });
  const models = [
    model("premium", { inputPrice: 4, outputPrice: 15, cacheReadPrice: 1 }),
    model("equal", { inputPrice: 2, outputPrice: 10, cacheReadPrice: 1 }),
    model("partial", { inputPrice: 2, outputPrice: 10 }),
    model("unknown", {}),
    {
      id: "advertised",
      supportedContextTiers: ["default", "long_context"],
      capabilities: {
        limits: {
          max_prompt_tokens: 208000,
          max_output_tokens: 64000,
          max_context_window_tokens: 936000,
        },
      },
    },
  ];
  const [premium, equal, partial, unknown, advertised] = await copilot.headlessModels!(
    async () => JSON.stringify({ result: { models } }),
    plainText,
    new Set(),
  );
  expect(premium).toMatchObject({
    contextTiers: [
      { id: "default", tokens: 200000, extraCost: false },
      { id: "long_context", tokens: 1000000, extraCost: true, priceNote: "2× input, 1.5× output" },
    ],
    defaultContextTier: "default",
    retentionNote: "Kept for one day",
    retirementDate: "2030-12-31",
  });
  expect(checkedTier(premium, null)).toBe("default");
  expect(checkedTier(equal, null)).toBe("long_context");
  for (const incomplete of [partial, unknown, advertised]) {
    expect(incomplete?.contextTiers?.[1]?.extraCost).toBeNull();
    expect(checkedTier(incomplete, null)).toBe("default");
  }
  expect(advertised?.contextTiers?.map((t) => t.tokens)).toEqual([272000, 936000]);
});

function option(id: string, category: string, currentValue: string, values: string[]) {
  return {
    id,
    category,
    type: "select",
    currentValue,
    options: values.map((value) => ({ value, name: value })),
  };
}
test("a custom model reads only its own live reasoning options", async () => {
  const state = (id: string, level: string) => ({
    configOptions: [
      option("model", "model", id, ["first", "second", "third"]),
      option("level", "thought_level", level, [level]),
    ],
  });
  const models = await copilot.headlessModels!(
    async () => JSON.stringify({ result: { models: [{ id: "second" }, { id: "third" }] } }),
    plainText,
    new Set(),
  );
  await inspectModelLevels(
    {
      answer: state("first", "low"),
      sessionId: "s",
      ask: async (_, params) =>
        isObject(params) && params.value === "second"
          ? state("second", "high")
          : state("first", "low"),
    },
    { clean: plainText },
    models,
    new Set(["second", "third"]),
  );
  expect(models[0]).toMatchObject({
    id: "second",
    defaultThinkingLevel: "high",
    thinkingLevels: [{ id: "high" }],
  });
  expect(models[1]).toMatchObject({ id: "third", defaultThinkingLevel: null, thinkingLevels: [] });
});
test.each(["accept", "refuse", "wrong-effort", "policy", "missing"])(
  "context selection verifies the full answer on %s",
  async (scenario) => {
    const models = new AcpModels(copilot, plainText, () => {});
    let tier = "small";
    let effort = "low";
    const answer = () => ({
      configOptions: [
        option("model", "model", "one", ["one"]),
        option("reasoning_effort", "thought_level", effort, ["low", "high"]),
        option("contextTier", "other", tier, ["small", "large"]),
      ],
    });
    models.observe(answer(), true);
    const stop = vi.fn();
    const writes: string[] = [];
    const result = await models.change(
      "one",
      "high",
      {
        async request(_method, params, _ms, receive) {
          if (!isObject(params) || typeof params.value !== "string")
            throw new Error("missing choice");
          writes.push(params.value);
          if (params.configId === "contextTier") {
            if (scenario === "refuse") throw new RequestError(-32602, "Unavailable");
            tier = params.value;
            if (scenario === "wrong-effort" && tier === "large") effort = "low";
          } else effort = params.value;
          const reply = scenario === "missing" && tier === "large" ? {} : answer();
          receive?.(reply);
          return reply;
        },
        async settled() {},
      },
      "s",
      () => scenario !== "policy" || tier === "small",
      stop,
      "large",
    );
    expect(writes.slice(0, 2)).toEqual(["high", "large"]);
    if (scenario === "accept") {
      expect(result.outcome).toBe("switched");
      expect(models.selection).toEqual({ model: "one", level: "high", tier: "large" });
    } else if (scenario === "policy" || scenario === "missing") {
      expect(result.outcome).toBe("failed");
      expect(stop).toHaveBeenCalled();
    } else {
      expect(result.outcome).toBe("refused");
      expect(models.selection).toEqual({ model: "one", level: "low", tier: "small" });
    }
  },
);
