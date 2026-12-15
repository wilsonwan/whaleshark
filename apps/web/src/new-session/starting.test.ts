import { expect, test } from "vite-plus/test";
import { noCapabilities, type Agent } from "../sessions/data";
import { startingChoice, type AgentChoice } from "./starting";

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
const last = { agent: "c", pickedModel: { agent: "c", model: "last", level: "low" } };
const first = { agent: "a", model: null, level: null, fast: false };
const lastPick = { agent: "c", model: "last", level: "low", fast: false };

test("a pick for the session being prepared comes before what is set", () => {
  const picked = { ...last, prepared: true };
  expect(startingChoice(agents, picked, { choice: set, problem: null })).toEqual(lastPick);
});

test("what is set comes before the pick of an earlier session", () => {
  const earlier = { ...last, prepared: false };
  expect(startingChoice(agents, earlier, { choice: set, problem: null })).toEqual(set);
});

test.each(["missing", "cannot-run", "no-model"] as const)(
  "what is set is passed over while it has the problem %s",
  (problem) => {
    const earlier = { ...last, prepared: false };
    expect(startingChoice(agents, earlier, { choice: set, problem })).toEqual(lastPick);
    const nothing = { agent: null, prepared: false };
    expect(startingChoice(agents, nothing, { choice: set, problem })).toEqual(first);
  },
);

test("with nothing set, the last pick carries over, then the first agent that can run", () => {
  const unset = { choice: null, problem: null };
  expect(startingChoice(agents, { ...last, prepared: false }, unset)).toEqual(lastPick);
  expect(startingChoice(agents, { agent: "off", prepared: false }, unset)).toEqual(first);
});

test("a picked agent that can no longer run gives way to what is set", () => {
  const picked = { agent: "off", prepared: true };
  expect(startingChoice(agents, picked, { choice: set, problem: null })).toEqual(set);
});

test("no agent that can run gives no choice", () => {
  const nothing = { agent: null, prepared: false };
  expect(startingChoice([agent("off", "missing")], nothing, { choice: null, problem: null })).toBe(
    null,
  );
});
