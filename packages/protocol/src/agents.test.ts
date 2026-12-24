import { describe, expect, test } from "vite-plus/test";
import {
  agentCapabilitiesSchema,
  agentModelSchema,
  agentModelsSchema,
  agentSchema,
  agentStates,
  agentsListParamsSchema,
  agentsListResultSchema,
  agentsModelsParamsSchema,
  agentsModelsResultSchema,
  maxAgents,
  maxAgentTextLength,
} from "./agents.ts";
import { methodExamples } from "./examples.ts";
import { maxFrameLength } from "./frame.ts";
import { encodeMessage } from "./messages.ts";
import { methods } from "./methods.ts";

const entry = { id: "fake", name: "Fake agent", state: "ready", version: null, message: null };

describe("agents.list", () => {
  test("is in the method table with these schemas", () => {
    expect(methods["agents.list"].params).toBe(agentsListParamsSchema);
    expect(methods["agents.list"].result).toBe(agentsListResultSchema);
  });

  test("the examples list one agent in each state", () => {
    const [result] = methodExamples["agents.list"].result;
    const parsed = agentsListResultSchema.parse(result);
    expect(parsed.agents.map((agent) => agent.state)).toEqual([...agentStates]);
    for (const agent of parsed.agents) {
      expect(agent.message === null, agent.id).toBe(agent.state === "ready");
    }
  });

  test("tools is a boolean, and the examples give it true and false", () => {
    expect(agentSchema.parse({ ...entry, tools: true }).tools).toBe(true);
    expect(agentSchema.parse({ ...entry, tools: false }).tools).toBe(false);
    expect(agentSchema.parse(entry).tools).toBeUndefined();
    expect(agentSchema.safeParse({ ...entry, tools: "yes" }).success).toBe(false);
    const tools = methodExamples["agents.list"].result.flatMap((result) =>
      agentsListResultSchema.parse(result).agents.map((agent) => agent.tools),
    );
    expect(tools).toContain(true);
    expect(tools).toContain(false);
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

  test("the examples hold an agent that steers and one that does not", () => {
    const steer = methodExamples["agents.list"].result.flatMap((result) =>
      agentsListResultSchema
        .parse(result)
        .agents.map((agent) => agent.capabilities?.steer)
        .filter((value) => value !== undefined),
    );
    expect(steer).toEqual(expect.arrayContaining([true, false]));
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

  test("more than 64 agents are refused", () => {
    const agents = (count: number) => ({ agents: Array.from({ length: count }, () => entry) });
    expect(agentsListResultSchema.safeParse(agents(maxAgents)).success).toBe(true);
    expect(agentsListResultSchema.safeParse(agents(maxAgents + 1)).success).toBe(false);
  });

  test.each(["name", "version", "message"])("a %s over 1,024 characters is refused", (field) => {
    const text = (length: number) => "é".repeat(length);
    expect(agentSchema.safeParse({ ...entry, [field]: text(maxAgentTextLength) }).success).toBe(
      true,
    );
    expect(agentSchema.safeParse({ ...entry, [field]: text(maxAgentTextLength + 1) }).success).toBe(
      false,
    );
  });
});

describe("capabilities", () => {
  test("keys an older server does not send read as false", () => {
    expect(agentCapabilitiesSchema.parse({ steer: true })).toEqual({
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
    });
  });

  test("the new keys are kept when sent", () => {
    const capabilities = {
      models: true,
      compact: true,
      contextUsage: true,
      limits: true,
      limitStop: true,
      spendReset: true,
      subagents: true,
      stopSubagent: true,
      relayedServers: true,
      commands: true,
      steer: false,
      images: true,
      files: true,
      audio: false,
      sideChat: false,
    };
    expect(agentCapabilitiesSchema.parse(capabilities)).toEqual(capabilities);
    expect(agentCapabilitiesSchema.safeParse({ steer: true, models: "yes" }).success).toBe(false);
  });

  test("commands is a boolean, kept when sent", () => {
    expect(agentCapabilitiesSchema.parse({ steer: false, commands: true }).commands).toBe(true);
    expect(agentCapabilitiesSchema.safeParse({ steer: false, commands: "yes" }).success).toBe(
      false,
    );
  });

  test("the examples hold an agent with commands and one without", () => {
    const commands = methodExamples["agents.list"].result.flatMap((result) =>
      agentsListResultSchema
        .parse(result)
        .agents.flatMap((agent) =>
          agent.capabilities === undefined ? [] : [agent.capabilities.commands],
        ),
    );
    expect(commands).toEqual(expect.arrayContaining([true, false]));
  });

  test("the examples hold an agent with all three and one with none", () => {
    const capabilities = methodExamples["agents.list"].result.flatMap((result) =>
      agentsListResultSchema.parse(result).agents.flatMap((agent) => agent.capabilities ?? []),
    );
    expect(capabilities).toContainEqual(
      expect.objectContaining({ models: true, compact: true, contextUsage: true }),
    );
    expect(capabilities).toContainEqual(
      expect.objectContaining({ models: false, compact: false, contextUsage: false }),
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

describe("agents.models", () => {
  test("is in the method table with these schemas", () => {
    expect(methods["agents.models"].params).toBe(agentsModelsParamsSchema);
    expect(methods["agents.models"].result).toBe(agentsModelsResultSchema);
  });

  test("a model can name its provider", () => {
    expect(agentModelSchema.parse(model({ provider: "OpenAI" })).provider).toBe("OpenAI");
    expect(agentModelSchema.parse(model())).not.toHaveProperty("provider");
    for (const provider of ["", null, "x".repeat(201)])
      expect(accepts(model({ provider }))).toBe(false);
  });

  test("takes an agent's id", () => {
    expect(agentsModelsParamsSchema.safeParse({ agent: "fake" }).success).toBe(true);
    expect(agentsModelsParamsSchema.safeParse({ agent: "Fake agent" }).success).toBe(false);
    expect(agentsModelsParamsSchema.safeParse({}).success).toBe(false);
  });

  test("the examples hold the fake's two models and an empty list", () => {
    const results = methodExamples["agents.models"].result.map((result) =>
      agentsModelsResultSchema.parse(result),
    );
    expect(results[0]?.models).toEqual([
      {
        id: "fake-small",
        name: "Fake small",
        description: null,
        default: false,
        thinkingLevels: [],
        defaultThinkingLevel: null,
      },
      expect.objectContaining({
        id: "fake-large",
        name: "Fake large",
        default: true,
        thinkingLevels: [level("low"), level("medium", "Medium"), level("high", "High")],
        defaultThinkingLevel: "medium",
      }),
    ]);
    expect(results.some((result) => result.models.length === 0)).toBe(true);
  });
});

describe("a model", () => {
  test("a model with every field at its largest parses", () => {
    expect(
      accepts(
        model({
          id: "m".repeat(100),
          name: "n".repeat(200),
          description: "d".repeat(1000),
          thinkingLevels: Array.from({ length: 10 }, (_, index) =>
            level(`l${index}`.padEnd(32, "x"), "n".repeat(100)),
          ),
          defaultThinkingLevel: "l9".padEnd(32, "x"),
        }),
      ),
    ).toBe(true);
  });

  test("an id is 1 to 100 characters", () => {
    expect(accepts(model({ id: "a" }))).toBe(true);
    expect(accepts(model({ id: "a".repeat(100) }))).toBe(true);
    expect(accepts(model({ id: "" }))).toBe(false);
    expect(accepts(model({ id: "a".repeat(101) }))).toBe(false);
  });

  test("an id holds characters from U+0021 to U+007E other than a quote and a backslash", () => {
    expect(accepts(model({ id: "!#[]~" }))).toBe(true);
    for (const id of ["a b", 'a"b', "a\\b", "\u007f", "\u0020", "é", "a\n"]) {
      expect(accepts(model({ id })), JSON.stringify(id)).toBe(false);
    }
  });

  test("a name is 1 to 200 characters", () => {
    expect(accepts(model({ name: "n".repeat(200) }))).toBe(true);
    expect(accepts(model({ name: "" }))).toBe(false);
    expect(accepts(model({ name: "n".repeat(200 + 1) }))).toBe(false);
  });

  test("a description is null or 1 to 1,000 characters", () => {
    expect(accepts(model({ description: null }))).toBe(true);
    expect(accepts(model({ description: "d".repeat(1000) }))).toBe(true);
    expect(accepts(model({ description: "" }))).toBe(false);
    expect(accepts(model({ description: "d".repeat(1000 + 1) }))).toBe(false);
  });

  test("it has 0 to 10 levels", () => {
    const levels = (count: number) =>
      Array.from({ length: count }, (_, index) => level(`l${index}`));
    expect(accepts(model({ thinkingLevels: [] }))).toBe(true);
    expect(accepts(model({ thinkingLevels: levels(10) }))).toBe(true);
    expect(accepts(model({ thinkingLevels: levels(11) }))).toBe(false);
  });

  test("a level's id is 1 to 32 characters from the same set as a model's id", () => {
    const withId = (id: string) => model({ thinkingLevels: [level(id)] });
    expect(accepts(withId("a".repeat(32)))).toBe(true);
    expect(accepts(withId("a".repeat(33)))).toBe(false);
    expect(accepts(withId(""))).toBe(false);
    for (const id of ["a b", 'a"b', "a\\b", "é"]) {
      expect(accepts(withId(id)), id).toBe(false);
    }
  });

  test("a level's name is 1 to 100 characters", () => {
    const withName = (name: string) => model({ thinkingLevels: [level("low", name)] });
    expect(accepts(withName("n".repeat(100)))).toBe(true);
    expect(accepts(withName(""))).toBe(false);
    expect(accepts(withName("n".repeat(100 + 1)))).toBe(false);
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
  const list = (count: number) =>
    Array.from({ length: count }, (_, index) => model({ id: `model-${index}` }));

  test("it holds 0 to 100 models", () => {
    expect(modelsAccepted([])).toBe(true);
    expect(modelsAccepted(list(100))).toBe(true);
    expect(modelsAccepted(list(101))).toBe(false);
  });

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
