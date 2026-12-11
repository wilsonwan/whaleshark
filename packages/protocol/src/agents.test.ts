import { describe, expect, test } from "vite-plus/test";
import {
  agentSchema,
  agentStates,
  agentsListParamsSchema,
  agentsListResultSchema,
  maxAgents,
  maxAgentTextLength,
} from "./agents.ts";
import { methodExamples } from "./examples.ts";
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
    const capabilities = { steer: true };
    expect(agentSchema.parse({ ...entry, capabilities: { ...capabilities, fork: true } })).toEqual({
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
