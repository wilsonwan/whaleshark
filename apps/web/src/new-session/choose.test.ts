import { describe, expect, test } from "vite-plus/test";
import { noCapabilities } from "../sessions/data";
import type { Agent, AgentState } from "../sessions/data";
import { project } from "../test/sessions";
import { startingAgent, startingProject } from "./choose";

const agent = (id: string, state: AgentState = "ready"): Agent => ({
  id,
  name: id,
  state,
  version: null,
  message: state === "ready" ? null : "Not ready",
  modes: null,
  capabilities: noCapabilities,
});

describe("the starting project", () => {
  const projects = [project("p1"), project("p2"), project("p3")];

  test("is the remembered project while it exists", () => {
    expect(startingProject(projects, "p2")).toBe("p2");
  });

  test("is the first project in order when nothing is remembered or the project is gone", () => {
    expect(startingProject(projects, null)).toBe("p1");
    expect(startingProject(projects, "gone")).toBe("p1");
  });

  test("is none when there are no projects", () => {
    expect(startingProject([], "p1")).toBeNull();
  });
});

describe("the starting agent", () => {
  test("is the remembered agent while it is ready", () => {
    expect(startingAgent([agent("a"), agent("b")], "b")).toBe("b");
  });

  test("is the first ready agent when nothing is remembered or the remembered agent cannot run", () => {
    const agents = [agent("a", "missing"), agent("b"), agent("c")];
    expect(startingAgent(agents, null)).toBe("b");
    expect(startingAgent(agents, "a")).toBe("b");
    expect(startingAgent([agent("a"), agent("b", "outdated")], "b")).toBe("a");
    expect(startingAgent(agents, "gone")).toBe("b");
  });

  test("is none when no agent is ready, whatever the state", () => {
    const agents = (["missing", "outdated", "signed-out", "unknown"] as const).map((state) =>
      agent(state, state),
    );
    expect(startingAgent(agents, "missing")).toBeNull();
    expect(startingAgent([], null)).toBeNull();
  });
});
