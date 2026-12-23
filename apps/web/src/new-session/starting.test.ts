import { describe, expect, test } from "vite-plus/test";
import type { PermissionMode } from "../permissions";
import { noCapabilities, type Agent } from "../sessions";
import { modeToStart, startingChoice, type AgentChoice } from "./starting";

const agent = (id: string, state: Agent["state"] = "ready"): Agent => ({
  id,
  name: id,
  state,
  version: null,
  message: null,
  modes: null,
  capabilities: { ...noCapabilities, models: true },
});
const agents = [agent("a"), agent("b"), agent("c"), agent("off", "signed-out")];
const set: AgentChoice = { agent: "b", model: "set", level: "high", fast: true };
const picked = { agent: "c", model: "last", level: "low" };
const first = { agent: "a", model: null, level: null, fast: false };
const off = { agent: "off", model: null, level: null };

test("what was picked comes before what is set, also when its agent cannot run", () => {
  const preset = { choice: set, problem: null };
  expect(startingChoice(agents, picked, preset)).toEqual({ ...picked, fast: false });
  expect(startingChoice(agents, off, preset)).toEqual({ ...off, fast: false });
});

test("what is set counts while nothing is picked, or the picked agent is gone", () => {
  const preset = { choice: set, problem: null };
  expect(startingChoice(agents, undefined, preset)).toEqual(set);
  expect(startingChoice(agents, { ...picked, agent: "gone" }, preset)).toEqual(set);
});

test.each(["missing", "no-model"] as const)(
  "what is set is passed over while it has the problem %s",
  (problem) => {
    expect(startingChoice(agents, undefined, { choice: set, problem })).toEqual(first);
  },
);

test("what is set stays while its agent is installed but cannot run, as nothing is checked before sending", () => {
  expect(startingChoice(agents, undefined, { choice: set, problem: "cannot-run" })).toEqual(set);
});

test("with nothing picked or set, the first agent that can run is chosen, else the first listed", () => {
  const unset = { choice: null, problem: null };
  expect(startingChoice(agents, undefined, unset)).toEqual(first);
  expect(startingChoice([agent("off", "signed-out")], undefined, unset)).toEqual({
    ...off,
    fast: false,
  });
  expect(startingChoice([], undefined, unset)).toBe(null);
});

describe("the permission level", () => {
  const offering = (...modes: PermissionMode[]) => ({
    name: "Pi",
    modes: modes.map((mode) => ({ mode, enforcedBy: "agent" as const })),
  });

  test("is the picked one, else the default", () => {
    const pi = offering("ask", "auto", "full-access");
    expect(modeToStart("auto", "ask", pi)).toEqual({ mode: "auto", note: null });
    expect(modeToStart(undefined, "ask", pi)).toEqual({ mode: "ask", note: null });
  });

  test("goes to the nearest stricter one, and says so when it was picked", () => {
    const pi = offering("ask", "full-access");
    expect(modeToStart("auto", "full-access", pi)).toEqual({
      mode: "ask",
      note: "Pi does not offer Auto; using Ask for everything.",
    });
    expect(modeToStart(undefined, "auto", pi)).toEqual({ mode: "ask", note: null });
  });

  test("waits for the person rather than going to a looser one", () => {
    const pi = offering("full-access");
    const waits = {
      mode: null,
      note: "Pi does not offer Ask for everything. Choose a permission level to start.",
    };
    expect(modeToStart("ask", "full-access", pi)).toEqual(waits);
    expect(modeToStart(undefined, "ask", pi)).toEqual(waits);
  });

  test("is left to an agent that offers no choice", () => {
    expect(modeToStart("ask", null, { name: "Pi", modes: null })).toEqual({
      mode: null,
      note: null,
    });
  });
});
