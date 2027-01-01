import { AcpModes } from "./acp-modes.ts";
import { TestClock } from "./test-sessions.ts";
import { acpTest } from "./test-acp-hooks.ts";
import { test, expect } from "vite-plus/test";
import { methods } from "@whaleshark/protocol";
import { TextCleaner } from "./clean-text.ts";
import {
  confirmedMode,
  selectedOptions,
  methodsOffered,
  selections,
  invalidChoice,
  legacyMode,
} from "./acp-offers.ts";

const clean = new TextCleaner();
test("grouped profile choices coexist with the model and legacy modes", () => {
  const select = {
    type: "select",
    name: "Profile",
    currentValue: "one",
    options: [
      { name: "Roles", options: [{ value: "one", name: "Reader", description: "Read first" }] },
    ],
  };
  const options = selections(
    {
      configOptions: [
        { ...select, id: "model", category: "model" },
        { ...select, id: "effort", category: "thought_level" },
        { ...select, id: "profile", category: "agent" },
      ],
      modes: {
        currentModeId: "plan",
        availableModes: [{ id: "plan", name: "Plan", description: "Make a plan" }],
      },
    },
    clean,
  );
  expect(options).toEqual([
    {
      id: "profile",
      name: "Profile",
      currentValue: "one",
      choices: [{ value: "one", name: "Reader", group: "Roles", description: "Read first" }],
    },
    {
      id: legacyMode,
      name: "Mode",
      currentValue: "plan",
      choices: [{ value: "plan", name: "Plan", description: "Make a plan" }],
    },
  ]);
  expect(invalidChoice(options, [{ id: "profile", value: "gone" }])).toContain("Profile");
  expect(invalidChoice(options, [{ id: "model", value: "one" }])).toContain("model");
  const choice = { id: "profile", value: "one" };
  expect(
    methods["sessions.setModel"].params.safeParse({
      session: "s",
      model: null,
      thinkingLevel: null,
      acpOptions: [choice, choice],
    }).success,
  ).toBe(false);
});
test("authentication advertises names only and rejects duplicate ids and malformed methods", () => {
  const method = { id: "duplicate", name: "Login" };
  const result = methodsOffered(
    {
      authMethods: [
        method,
        { ...method, type: "terminal" },
        { id: "a", name: "Sign in" },
        { id: "t", type: "terminal", args: ["login"], env: { KEY: "private" }, name: "Terminal" },
        {
          id: "e",
          type: "environment",
          name: "Key",
          variables: [{ name: "TOKEN", value: "private" }],
        },
        { id: "invalid", type: "terminal", args: 42, name: "Invalid" },
      ],
    },
    clean,
  );
  expect(result.auth).toEqual([
    { id: "a", kind: "agent", name: "Sign in" },
    { id: "t", kind: "terminal", name: "Terminal" },
    { id: "e", kind: "environment", name: "Key", variables: ["TOKEN"] },
  ]);
  expect(result.terminals.get("t")?.args).toEqual(["login"]);
  expect(
    methods["agents.setupStart"].params.safeParse({ agent: "a", action: "install", acpMethod: "t" })
      .success,
  ).toBe(false);
});

test("a legacy mode acknowledgement cannot override a conflicting report", () => {
  expect(confirmedMode({}, "plan")).toBe(true);
  expect(confirmedMode({}, "plan", "write")).toBe(false);
  expect(confirmedMode({ currentModeId: "write" }, "plan")).toBe(false);
  expect(confirmedMode({ modes: { currentModeId: "write" } }, "plan")).toBe(false);
  expect(confirmedMode(null, "plan")).toBe(false);
});

test.each(["ask", "accept-edits", "auto", "full-access"] as const)(
  "an explicit plan keeps the verified %s permission but rejects an unrelated switch",
  (mode) => {
    const hooks = { ...acpTest, custom: true, modes: { [mode]: mode } };
    const modes = new AcpModes(hooks, mode, new TestClock(), clean);
    const state = (currentValue: string) => ({
      sessionUpdate: "config_option_update",
      configOptions: [
        {
          type: "select",
          category: "mode",
          id: "work",
          currentValue,
          options: [{ value: mode }, { value: "plan" }, { value: "other" }],
        },
      ],
    });
    expect(modes.open(state(mode))).toEqual({ outcome: "switched" });
    modes.choices = [{ id: "work", value: "plan" }];
    expect(modes.update(state("plan"))).toBe(false);
    expect(modes.verified).toBe(true);
    expect(modes.mode).toBe(mode);
    expect(modes.canAdvance(false)).toBe(false);
    expect(modes.update(state("other"))).toBe(true);
    expect(modes.verified).toBe(false);
  },
);

test("an unrelated plan choice cannot excuse permission drift", () => {
  const modes = new AcpModes(
    { ...acpTest, custom: true, modes: { auto: "auto" } },
    "auto",
    new TestClock(),
    clean,
  );
  modes.open({
    modes: { currentModeId: "auto", availableModes: [{ id: "auto" }, { id: "plan" }] },
  });
  modes.choices = [{ id: "profile", value: "plan" }];
  expect(modes.update({ sessionUpdate: "current_mode_update", currentModeId: "plan" })).toBe(true);
  expect(modes.verified).toBe(false);
});

test("a retired choice cannot replace the current value of a different model", () => {
  const options = [
    { id: "ink", name: "Ink", currentValue: "blue", choices: [{ value: "blue", name: "Blue" }] },
  ];
  expect(selectedOptions(options, [{ id: "ink", value: "green" }])).toEqual(options);
});

test("a selected legacy mode cannot grant a different permission", () => {
  const modes = new AcpModes(
    { ...acpTest, custom: true, modes: { ask: "ask", "full-access": "full-access" } },
    "ask",
    new TestClock(),
    clean,
  );
  const availableModes = ["ask", "architect", "full-access"].map((id) => ({ id }));
  modes.open({ modes: { currentModeId: "ask", availableModes } });
  modes.choices = [{ id: legacyMode, value: "architect" }];
  expect(modes.update({ sessionUpdate: "current_mode_update", currentModeId: "architect" })).toBe(
    false,
  );
  expect(modes.mode).toBe("ask");
  expect(modes.canAdvance(false)).toBe(false);
  modes.choices = [{ id: legacyMode, value: "full-access" }];
  expect(modes.update({ sessionUpdate: "current_mode_update", currentModeId: "full-access" })).toBe(
    true,
  );
  expect(modes.verified).toBe(false);
});
