import { expect, test } from "vite-plus/test";
import { agentSchema, agentsListResultSchema } from "./agents.ts";
import {
  maxSetupLogBytes,
  maxSetupReasonLength,
  setupEvents,
  setupMethods,
} from "./agent-setup.ts";
import { encodeMessage } from "./messages.ts";
import { maxFrameLength } from "./frame.ts";
import { methodExamples, eventExamples } from "./examples.ts";
import { maxOfferedModes, maxModeIdLength } from "./permissions.ts";

const run = {
  id: crypto.randomUUID(),
  agent: "a".repeat(64),
  action: "signIn",
  state: "running",
  started: Number.MAX_SAFE_INTEGER,
  ended: null,
  exitCode: null,
  check: null,
};
const ended = {
  ...run,
  state: "timed-out",
  ended: run.started,
  check: "signed-out",
  exitCode: 137,
};
const input = setupMethods["agents.setupInput"].params;
const changed = setupEvents["agents.setupChanged"].data;
const output = setupEvents["agents.setupOutput"].data;
const list = setupMethods["agents.setupRuns"].result;
const link = (length: number) => "https://example.org/" + "x".repeat(length - 20);
const command = "🐟".repeat(500);
const docs = link(300);

test("setup examples parse in full", () => {
  for (const [name, spec] of Object.entries(setupMethods)) {
    const examples = methodExamples[name as keyof typeof setupMethods];
    for (const params of examples.params) expect(spec.params.parse(params)).toEqual(params);
    for (const result of examples.result) expect(spec.result.parse(result)).toEqual(result);
  }
  for (const [name, spec] of Object.entries(setupEvents))
    for (const data of eventExamples[name as keyof typeof setupEvents])
      expect(spec.data.parse(data)).toEqual(data);
});

test("a setup input carries exactly one line or one of three terminal keys", () => {
  for (const key of ["enter", "up", "down"]) {
    const params = { run: run.id, key };
    expect(input.parse(params)).toEqual(params);
    expect(input.safeParse({ ...params, text: "yes" }).success).toBe(false);
  }
  for (const key of [undefined, null, "", "escape", "left", "Enter", "\x1b[A", 1])
    expect(input.safeParse({ run: run.id, key }).success).toBe(false);
  for (const text of ["\0", "\t", "\x1b[A", "\x7f", "\x9f"])
    expect(input.safeParse({ run: run.id, text }).success).toBe(false);
});

test("one complete input line, counted in code points, and a UUID", () => {
  for (const text of ["X", "🐋".repeat(4096)])
    expect(input.safeParse({ run: run.id, text }).success).toBe(true);
  for (const text of ["", "a\rb", "a\nb", "\u0085", "a\u2028", "\u2029", "x".repeat(4097)])
    expect(input.safeParse({ run: run.id, text }).success).toBe(false);
  expect(input.safeParse({ run: "abc", text: "ok" }).success).toBe(false);
  expect(setupMethods["agents.setupStop"].params.safeParse({ run: 1 }).success).toBe(false);
  for (const bad of [
    { id: "abc" },
    { agent: "/" },
    { action: "login" },
    { state: "other" },
    { started: -1 },
    { started: 1.5 },
    { started: 2 ** 53 },
    { ended: 0 },
    { exitCode: 0 },
    { check: "ready" },
  ])
    expect(changed.safeParse({ run: { ...run, ...bad } }).success).toBe(false);
  for (const bad of [{ ended: null }, { check: null }, { ended: -1 }, { exitCode: 1.2 }])
    expect(changed.safeParse({ run: { ...ended, ...bad } }).success).toBe(false);
  expect(changed.parse({ run: { ...ended, check: "new-state", text: "gone" } })).toEqual({
    run: { ...ended, check: "unknown" },
  });
});

function frame(result: Record<string, unknown>) {
  return encodeMessage({ type: "reply", id: Number.MAX_SAFE_INTEGER, result }).length;
}

test("four active runs and eight ended summaries including one escaped install tail fit under 2 MiB", () => {
  const text = "\0".repeat(256 * 1024);
  const install = { ...run, action: "install", text };
  const others = Array.from({ length: 3 }, () => ({ ...run, id: crypto.randomUUID() }));
  const past = Array.from({ length: 8 }, () => ({ ...ended, id: crypto.randomUUID() }));
  const runs = [install, ...others, ...past];
  expect(frame(list.parse({ runs }))).toBeLessThan(2 * 1024 * 1024);
  for (const invalid of [
    [...runs, ended],
    [...others, run, run],
    [...past, ended],
    [install, install],
    [{ ...run, text }],
    [{ ...ended, action: "install", text }],
    [{ ...install, text: text + "!" }],
    [{ ...install, text: "é".repeat(131073) }],
  ])
    expect(list.safeParse({ runs: invalid }).success).toBe(false);
  for (const result of [{ run }, { run: ended }, {}])
    expect(frame(result)).toBeLessThan(maxFrameLength);
  const data = { run: run.id, text: "\0".repeat(65536), link: link(2048), replace: true };
  expect(
    encodeMessage({ type: "event", name: "agents.setupOutput", data: output.parse(data) }).length,
  ).toBeLessThan(maxFrameLength);
  for (const bad of [
    { text: data.text + "a" },
    { text: "é".repeat(32769) },
    { run: "bad" },
    { link: link(2049) },
    { link: "http://example.org" },
    { link: "https://a b" },
  ])
    expect(output.safeParse({ ...data, ...bad }).success).toBe(false);
});

test("eight failed installs with their reasons and logs, and 64 waiting ones, fit a frame", () => {
  const reason = "\0".repeat(maxSetupReasonLength);
  const log = "\0".repeat(maxSetupLogBytes);
  const failed = { ...ended, action: "install", state: "failed", reason, log };
  const waiting = { ...run, action: "install", waiting: true };
  const install = { ...run, action: "install", text: "\0".repeat(256 * 1024) };
  const full = {
    runs: [install, ...Array.from({ length: 8 }, () => failed)],
    waiting: Array.from({ length: 64 }, () => waiting),
  };
  expect(frame(list.parse(full))).toBeLessThan(maxFrameLength);
  for (const invalid of [
    { ...failed, reason: reason + "a" },
    { ...failed, log: log + "a" },
    { ...failed, action: "signIn" },
    { ...install, reason: "why" },
    { ...install, log: "why" },
    { ...failed, waiting: true },
    { ...run, waiting: true },
  ])
    expect(list.safeParse({ runs: [invalid] }).success).toBe(false);
});

test("64 fully populated agents fit a frame, old rows and documentation-only installs still parse", () => {
  const full = "\0".repeat(1024);
  const row = { id: run.agent, name: full, version: full, message: full, state: "unknown" };
  expect(agentSchema.parse(row)).toEqual(row);
  const setup = {
    install: { command, docs },
    signIn: {
      command,
      docs,
      provider: true,
      providerMethods: { canAdd: true, apiKeyCommand: command },
    },
  };
  const mode = "\0".repeat(maxModeIdLength);
  const agent = {
    ...row,
    setup,
    tools: true,
    permissionModes: Array(maxOfferedModes).fill({ mode, enforcedBy: mode }),
    capabilities: {
      models: false,
      compact: false,
      contextUsage: false,
      commands: false,
      steer: false,
      images: false,
      files: false,
      audio: false,
    },
  };
  const result = { agents: Array(64).fill(agent) };
  expect(agentsListResultSchema.parse(result).agents).toHaveLength(64);
  expect(frame(result)).toBeLessThan(maxFrameLength);
  expect(
    agentSchema.safeParse({ ...row, setup: { install: { command: null, docs }, signIn: null } })
      .success,
  ).toBe(true);
  for (const key of ["install", "signIn"] as const)
    for (const bad of [
      { command: command + "x" },
      { command: "two\nlines" },
      { docs: docs + "x" },
      { docs: "http://example.org" },
    ])
      expect(
        agentSchema.safeParse({ ...row, setup: { ...setup, [key]: { ...setup[key], ...bad } } })
          .success,
      ).toBe(false);
});

test("a replacement is explicit and links exclude quotation marks and brackets", () => {
  const event = { run: run.id, text: "progress", replace: true };
  expect(output.parse(event)).toEqual(event);
  expect(output.safeParse({ ...event, replace: false }).success).toBe(false);
  for (const end of ['"', "'", "<", ">", "\r"])
    expect(output.safeParse({ ...event, link: "https://example.org/b" + end }).success).toBe(false);
});

test("Pi providers fit both Pi setup and new session identifiers", () => {
  const schema = setupMethods["agents.setupProviders"].params;
  const provider = {
    id: "p",
    api: "openai-completions",
    baseUrl: link(2048),
    models: Array.from({ length: 100 }, (_, i) => String(i).padStart(98, "a")),
  };
  const accepts = (change: Record<string, unknown>) =>
    schema.safeParse({ agent: "example", action: "add", provider: { ...provider, ...change } })
      .success;
  expect(accepts({})).toBe(true);
  expect(
    accepts({ id: "a".repeat(64), models: ["x".repeat(35)], baseUrl: "http://localhost:1234" }),
  ).toBe(true);
  for (const change of [
    { id: "-x" },
    { id: "x".repeat(65) },
    { api: "unknown" },
    { models: [] },
    { models: ["a", "a"] },
    { models: ["a b"] },
    { models: ["a\n"] },
    { models: ["x".repeat(99)] },
    { models: [...provider.models, "a"] },
    { apiKey: "unused" },
    ...[
      "https://",
      "ftp://x",
      "http://user:pass@x",
      "https://x?q",
      "http://x#part",
      "http://x\n",
      link(2049),
    ].map((baseUrl) => ({ baseUrl })),
  ])
    expect(accepts(change)).toBe(false);
  const row = { id: "pi", account: true, apiKey: false, removable: false };
  const result = setupMethods["agents.setupProviders"].result;
  expect(result.safeParse({ providers: Array(512).fill(row) }).success).toBe(true);
  expect(result.safeParse({ providers: Array(513).fill(row) }).success).toBe(false);
});

test("only a failed sign-in can carry the API key retry flag", () => {
  const failed = { ...ended, state: "failed", apiKeyFailed: true };
  expect(changed.parse({ run: failed })).toEqual({ run: failed });
  for (const invalid of [
    { ...run, apiKeyFailed: true },
    { ...failed, action: "install" },
    { ...failed, state: "succeeded" },
    { ...failed, apiKeyFailed: "message" },
  ])
    expect(changed.safeParse({ run: invalid }).success).toBe(false);
});
