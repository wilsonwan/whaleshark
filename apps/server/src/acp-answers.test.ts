import { describe, expect, test } from "vite-plus/test";
import { chooseMode, noFacts, readId, readInitialize, readSessionId } from "./acp-answers.ts";

describe("readId", () => {
  test("takes a string of 1 to 1,024 characters and nothing else", () => {
    expect(readId("a")).toBe("a");
    expect(readId("a".repeat(1024))).toBe("a".repeat(1024));
    expect(readId("")).toBeUndefined();
    expect(readId("a".repeat(1025))).toBeUndefined();
    expect(readId(5)).toBeUndefined();
    expect(readId(null)).toBeUndefined();
    expect(readId({})).toBeUndefined();
  });

  test("reads the session id of an answer with the same bound", () => {
    expect(readSessionId({ sessionId: "s1" })).toBe("s1");
    expect(readSessionId({ sessionId: "s".repeat(1025) })).toBeUndefined();
    expect(readSessionId({})).toBeUndefined();
    expect(readSessionId("s1")).toBeUndefined();
  });
});

describe("readInitialize", () => {
  test("reads the version and what the agent advertises", () => {
    expect(
      readInitialize({
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true, audio: false, embeddedContext: true },
          mcpCapabilities: { http: false, sse: true },
          sessionCapabilities: { resume: {}, close: {}, list: {}, fork: null },
        },
      }),
    ).toEqual({
      protocolVersion: 1,
      facts: {
        resume: true,
        load: true,
        close: true,
        prompt: { image: true, audio: false, embeddedContext: true },
        mcp: { http: false, sse: true },
        sessionCapabilities: ["resume", "close", "list"],
      },
    });
  });

  test("an agent that advertises nothing, or something that is not a capability, has none", () => {
    expect(readInitialize({ protocolVersion: 1 })).toEqual({ protocolVersion: 1, facts: noFacts });
    expect(
      readInitialize({
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: "yes",
          promptCapabilities: { image: "yes", audio: 1, embeddedContext: {} },
          mcpCapabilities: ["http", "sse"],
          sessionCapabilities: { resume: null, close: 1 },
        },
      })?.facts,
    ).toEqual(noFacts);
  });

  test("at most 64 session capabilities are kept, and none with a name over 1,024 characters", () => {
    const names = ["x".repeat(1025), ...Array.from({ length: 70 }, (_, index) => `c${index}`)];
    const facts = readInitialize({
      protocolVersion: 1,
      agentCapabilities: {
        sessionCapabilities: Object.fromEntries(names.map((name) => [name, {}])),
      },
    })?.facts;
    expect(facts?.sessionCapabilities).toEqual(names.slice(1, 65));
  });

  test("an answer that is not an object is not read", () => {
    expect(readInitialize(null)).toBeUndefined();
    expect(readInitialize([1])).toBeUndefined();
    expect(readInitialize("1")).toBeUndefined();
  });
});

describe("chooseMode", () => {
  const select = (extra: Record<string, unknown> = {}) => ({
    id: "mode",
    name: "Mode",
    type: "select",
    category: "mode",
    currentValue: "default",
    options: [
      { value: "default", name: "Default" },
      { value: "accept-edits", name: "Accept edits" },
    ],
    ...extra,
  });
  const modes = (currentModeId = "default") => ({
    currentModeId,
    availableModes: [
      { id: "default", name: "Default" },
      { id: "accept-edits", name: "Accept edits" },
    ],
  });

  test("the config option of category mode comes before the modes", () => {
    expect(chooseMode({ configOptions: [select()], modes: modes() }, "accept-edits")).toEqual({
      target: { type: "config", configId: "mode", value: "accept-edits" },
      current: false,
    });
  });

  test("the modes are used when no config option offers it", () => {
    expect(chooseMode({ modes: modes() }, "accept-edits")).toEqual({
      target: { type: "mode", modeId: "accept-edits" },
      current: false,
    });
    expect(
      chooseMode({ configOptions: [select({ category: "model" })], modes: modes() }, "accept-edits")
        ?.target,
    ).toEqual({
      type: "mode",
      modeId: "accept-edits",
    });
  });

  test("a mode the agent is in already is current", () => {
    expect(chooseMode({ modes: modes("accept-edits") }, "accept-edits")?.current).toBe(true);
    expect(
      chooseMode({ configOptions: [select({ currentValue: "accept-edits" })] }, "accept-edits")
        ?.current,
    ).toBe(true);
  });

  test("a value inside a group is found", () => {
    const grouped = select({
      options: [
        { group: "g", name: "G", options: [{ value: "accept-edits", name: "Accept edits" }] },
      ],
    });
    expect(chooseMode({ configOptions: [grouped] }, "accept-edits")?.target).toEqual({
      type: "config",
      configId: "mode",
      value: "accept-edits",
    });
  });

  test("nothing is chosen when the agent does not offer the mode, or answers badly", () => {
    expect(chooseMode({ modes: modes() }, "bypass")).toBeUndefined();
    expect(chooseMode({}, "accept-edits")).toBeUndefined();
    expect(chooseMode(null, "accept-edits")).toBeUndefined();
    expect(chooseMode({ configOptions: [select({ id: "" })] }, "accept-edits")).toBeUndefined();
    expect(
      chooseMode({ configOptions: [select({ type: "boolean" })] }, "accept-edits"),
    ).toBeUndefined();
  });

  test("a mode the agent names as plan mode is never chosen, by its id or its name", () => {
    expect(chooseMode({ modes: modes() }, "plan")).toBeUndefined();
    const planning = {
      currentModeId: "default",
      availableModes: [{ id: "accept-edits", name: "Plan, then edit" }],
    };
    expect(chooseMode({ modes: planning }, "accept-edits")).toBeUndefined();
    const namedPlan = select({ options: [{ value: "accept-edits", name: "Plan mode" }] });
    expect(chooseMode({ configOptions: [namedPlan] }, "accept-edits")).toBeUndefined();
    expect(
      chooseMode(
        { configOptions: [select({ options: [{ value: "plan", name: "Plan" }] })] },
        "plan",
      ),
    ).toBeUndefined();
  });
});

test("ambiguous, plan and oversized mode ids never identify a usable target", () => {
  const base = "x".repeat(1024);
  const option = {
    id: "mode",
    category: "mode",
    type: "select",
    currentValue: base,
    options: [{ value: base, name: "Normal" }],
  };
  expect(chooseMode({ configOptions: [option] }, base)?.current).toBe(true);
  expect(chooseMode({ configOptions: [option, option] }, base)).toBeUndefined();
  const modes = (id: string, name: string) => ({
    availableModes: [{ id, name }],
    currentModeId: id,
  });
  expect(chooseMode({ modes: modes(base + "x", "Normal") }, base + "x")).toBeUndefined();
  expect(
    chooseMode({ configOptions: [option], modes: modes(base, "Planning") }, base),
  ).toBeUndefined();
});
