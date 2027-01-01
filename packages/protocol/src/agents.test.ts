import { describe, expect, test } from "vite-plus/test";
import {
  agentCapabilitiesSchema,
  agentModelSchema,
  agentModelsSchema,
  agentSchema,
  agentsListParamsSchema,
  agentsListResultSchema,
  agentsModelsResultSchema,
  maxAgents,
  maxAgentTextLength,
} from "./agents.ts";
import { maxFrameLength } from "./frame.ts";
import { encodeMessage } from "./messages.ts";

const entry = { id: "fake", name: "Fake agent", state: "ready", version: null, message: null };

describe("agents.list", () => {
  test("a fresh check is opt-in and its result is independent of local health", () => {
    expect(agentsListParamsSchema.parse({ checkUpdates: true })).toEqual({ checkUpdates: true });
    expect(agentsListParamsSchema.safeParse({ checkUpdates: false }).success).toBe(false);
    const release = { latestVersion: null, checkedAt: 1000, newer: false };
    expect(agentSchema.parse({ ...entry, release })).toEqual({ ...entry, release });
    expect(
      agentSchema.safeParse({ ...entry, release: { ...release, checkedAt: -1 } }).success,
    ).toBe(false);
  });

  test("a state this version does not know is read as unknown", () => {
    expect(agentSchema.parse({ ...entry, state: "rate-limited" }).state).toBe("unknown");
  });

  test("unknown fields of an entry and of the result are dropped", () => {
    const parsed = agentsListResultSchema.parse({
      agents: [{ ...entry, path: "/usr/bin/fake" }],
      cached: true,
    });
    expect(parsed).toEqual({ agents: [entry] });
  });

  test("an agent without capabilities still parses, and with them keeps steer", () => {
    expect(agentSchema.parse(entry)).toEqual(entry);
    const capabilities = {
      models: false,
      compact: false,
      contextUsage: false,
      limits: false,
      limitStop: false,
      spendReset: false,
      subagents: false,
      stopSubagent: false,
      relayedServers: false,
      commands: false,
      steer: true,
      images: false,
      files: false,
      audio: false,
      sideChat: false,
    };
    expect(agentSchema.parse({ ...entry, capabilities: { steer: true, fork: true } })).toEqual({
      ...entry,
      capabilities,
    });
    expect(agentSchema.safeParse({ ...entry, capabilities: { steer: "yes" } }).success).toBe(false);
  });

  test("relay support is independent of tools and the largest list fits in one frame", () => {
    const text = "\0".repeat(maxAgentTextLength);
    const capabilities = agentCapabilitiesSchema.parse({ steer: false, relayedServers: true });
    expect(
      agentCapabilitiesSchema.safeParse({ steer: false, relayedServers: "true" }).success,
    ).toBe(false);
    const agents = Array.from({ length: maxAgents }, () => ({
      ...entry,
      id: "a".repeat(64),
      name: text,
      version: text,
      message: text,
      capabilities,
      tools: false,
      permissionModes: Array.from({ length: 64 }, () => ({
        mode: "accept-edits",
        enforcedBy: "agent",
      })),
      setup: {
        install: { command: "a".repeat(500), docs: "https://" + "a".repeat(292) },
        signIn: { command: "a".repeat(500), docs: "https://" + "b".repeat(292), provider: true },
      },
    }));
    expect(agentsListResultSchema.parse({ agents }).agents[0]?.capabilities?.relayedServers).toBe(
      true,
    );
    expect(encodeMessage({ type: "reply", id: 1, result: { agents } }).length).toBeLessThanOrEqual(
      maxFrameLength + 4,
    );
  });
});

const level = (id: string, name = "Low") => ({ id, name });
const model = (fields: Record<string, unknown> = {}) => ({
  id: "fake-large",
  name: "Fake large",
  description: null,
  default: false,
  thinkingLevels: [level("low"), level("high", "High")],
  defaultThinkingLevel: null,
  ...fields,
});
const accepts = (value: unknown) => agentModelSchema.safeParse(value).success;
const modelsAccepted = (value: unknown) => agentModelsSchema.safeParse(value).success;

describe("a model", () => {
  test("context tiers need valid counts, pricing and unique ids and retirement uses a calendar date", () => {
    const tier = { id: "standard", tokens: 200000, extraCost: null };
    const full = model({
      contextTiers: [tier],
      defaultContextTier: "standard",
      retirementDate: "2028-02-29",
      retentionNote: "30 days",
    });
    expect(accepts(full)).toBe(true);
    for (const fields of [
      { contextTiers: [tier, tier] },
      { defaultContextTier: "unknown" },
      { retirementDate: "2027-02-29" },
      { contextTiers: [{ ...tier, tokens: 0 }] },
      { contextTiers: [{ ...tier, tokens: 1.1 }] },
      { contextTiers: [{ ...tier, extraCost: 1 }] },
    ])
      expect(accepts({ ...full, ...fields })).toBe(false);
  });
  test("level ids are unique within the model", () => {
    expect(accepts(model({ thinkingLevels: [level("low"), level("high")] }))).toBe(true);
    expect(accepts(model({ thinkingLevels: [level("low"), level("low", "Again")] }))).toBe(false);
  });

  test("the default level is null or one of the model's levels", () => {
    expect(accepts(model({ defaultThinkingLevel: "high" }))).toBe(true);
    expect(accepts(model({ defaultThinkingLevel: "medium" }))).toBe(false);
    expect(accepts(model({ thinkingLevels: [], defaultThinkingLevel: "low" }))).toBe(false);
  });
});

describe("a list of models", () => {
  test("model ids are unique", () => {
    expect(modelsAccepted([model({ id: "a" }), model({ id: "b" })])).toBe(true);
    expect(modelsAccepted([model({ id: "a" }), model({ id: "a", name: "Again" })])).toBe(false);
  });

  test("at most one model is the default", () => {
    const one = [model({ id: "a", default: true }), model({ id: "b" })];
    expect(modelsAccepted(one)).toBe(true);
    expect(modelsAccepted([model({ id: "a" }), model({ id: "b" })])).toBe(true);
    expect(modelsAccepted([...one.slice(0, 1), model({ id: "b", default: true })])).toBe(false);
  });

  test("the largest result fits in one frame", () => {
    const largest = Array.from({ length: 100 }, (_, index) =>
      model({
        id: `${index}`.padStart(100, "m"),
        name: "n".repeat(200),
        description: "\u{1F600}".repeat(1000),
        thinkingLevels: Array.from({ length: 10 }, (_, at) =>
          level(`${at}`.padStart(32, "l"), "\u{1F600}".repeat(100)),
        ),
      }),
    );
    expect(agentsModelsResultSchema.safeParse({ models: largest }).success).toBe(true);
    const reply = encodeMessage({ type: "reply", id: 1, result: { models: largest } });
    expect(reply.length).toBeLessThanOrEqual(maxFrameLength + 4);
  });
});
