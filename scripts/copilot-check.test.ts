import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readdir, rm, writeFile, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, onTestFinished, test } from "vite-plus/test";
import { copilot, copilotPolicy } from "../apps/server/src/copilot.ts";
import type { TimelineItem } from "../packages/protocol/src/index.ts";
import {
  checkedAgents,
  maxListed,
  maxTextLength,
  runAcpCheck,
  type AcpLogged,
} from "./acp-check.ts";
import {
  command,
  commandAllowed,
  commandPrompt,
  copilotReport,
  copilotSettings,
  settingsNotes,
  checkQuestion,
} from "./copilot-check.ts";

async function temporary() {
  const home = await mkdtemp(join(tmpdir(), "check-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  return home;
}

test.each([false, true])(
  "the Copilot check against the stand-in, interrupted %s",
  async (interrupted) => {
    expect(checkedAgents.copilot).toEqual({ hooks: copilot, configFiles: [] });
    const home = await temporary();
    const shell = join(home, "shell");
    const bin = join(home, "bin");
    await mkdir(bin);
    const standIn = fileURLToPath(new URL("../apps/server/src/acp-stand-in.ts", import.meta.url));
    await writeFile(shell, '#!/bin/sh\nexec /bin/sh -c "$3"\n', { mode: 0o700 });
    await writeFile(
      join(bin, "env"),
      '#!/bin/sh\nexec /usr/bin/env -i HOME="$HOME" PATH="$PATH" /usr/bin/env "$@"\n',
      { mode: 0o700 },
    );
    await writeFile(
      join(bin, "copilot"),
      `#!/bin/sh
exec "${process.execPath}" --disable-sigusr1 "${standIn}" 'GitHub Copilot CLI 1.0.125.' 0 resume,close,check "$@"
`,
      { mode: 0o700 },
    );
    const output: string[] = [];
    const requests: string[] = [];
    const signals = new EventEmitter();
    const code = await runAcpCheck({
      agent: "copilot",
      env: { SHELL: shell, HOME: home, PATH: bin, TMPDIR: home },
      root: home,
      signals,
      out: (line) => output.push(line),
      answer: async ({ details }, signal) => {
        requests.push(details.kind);
        if (interrupted) {
          signals.emit("SIGINT", "SIGINT");
          signal.throwIfAborted();
        }
        if (details.kind === "approval")
          return { kind: "approval", choice: details.choices.find((c) => c.allows)!.id };
        return { kind: "question", answers: [{ chosen: ["Blue"], written: null }] };
      },
    });
    expect((await readdir(home)).some((name) => name.startsWith("ws-acp-"))).toBe(false);
    const report = output.join("\n");
    expect(report).not.toContain(home);
    expect(report).not.toMatch(/blue|stand-in-session|ask-\d/i);
    expect(code, report).toBe(interrupted ? 130 : 0);
    expect(requests).toEqual(interrupted ? ["approval"] : ["approval", "approval", "question"]);
    if (!interrupted) {
      expect(report).toContain("Folder trust request: observed");
      expect(report).toContain("pass  command permission");
      expect(report).toContain("pass  turn 6");
      expect(report).toContain("classification: not reported");
    }
  },
  60000,
);

test("the file comparison uses names and metadata alone, including unreadable and non-default locations", async () => {
  const home = await temporary();
  const dir = join(home, ".copilot");
  await mkdir(dir);
  const file = join(dir, "config.json");
  const snapshot = () => copilotSettings(home, undefined);
  const empty = await snapshot();
  await writeFile(file, "fake-account-A");
  await utimes(file, 42, 42);
  const before = await snapshot();
  expect(settingsNotes(empty, before)).toContain("config.json changed");
  await writeFile(file, "fake-account-B");
  await utimes(file, 42, 42);
  expect(settingsNotes(before, await snapshot())).toHaveLength(1);
  await utimes(file, 43, 43);
  expect(settingsNotes(before, await snapshot())).toContain("config.json changed");
  await writeFile(file, "longer-fake-account");
  await utimes(file, 42, 42);
  await mkdir(join(dir, "settings.json"));
  const notes = settingsNotes(before, await snapshot());
  expect(notes).toContain("config.json changed");
  expect(notes).toContain("settings.json unchecked");
  expect(notes.join("")).not.toMatch(/account|\//);
  const override = await copilotSettings(home, join(home, "elsewhere"));
  expect(settingsNotes(override, before).slice(0, -1)).toEqual([
    "config.json unchecked",
    "settings.json unchecked",
    "mcp-config.json unchecked",
    "permissions-config.json unchecked",
  ]);
});

const from = (message: Record<string, unknown>): AcpLogged => ({
  session: "local",
  direction: "from",
  message,
});
const to = (message: Record<string, unknown>): AcpLogged => ({ ...from(message), direction: "to" });
const update = (fields: object) =>
  from({
    method: "session/update",
    params: {
      sessionId: "agent",
      update: { sessionUpdate: "tool_call_update", toolCallId: "cmd", ...fields },
    },
  });
const prompt = to({
  method: "session/prompt",
  id: 1,
  params: { sessionId: "agent", prompt: [{ type: "text", text: commandPrompt }] },
});
const start = update({
  sessionUpdate: "tool_call",
  kind: "execute",
  rawInput: { command },
  status: "pending",
});
const option = { kind: "allow_once", optionId: "yes", name: "Once" };
const ask = (fields: object = {}) =>
  from({
    method: "session/request_permission",
    id: 2,
    params: { sessionId: "agent", toolCall: { toolCallId: "cmd" }, options: [option], ...fields },
  });
const grant = to({ id: 2, result: { outcome: { outcome: "selected", optionId: "yes" } } });
const end = update({ status: "completed" });
const done = from({ id: 1, result: { stopReason: "end_turn" } });
test("the one-off choice must be for this command, action, session, turn and RPC", () => {
  const matches = (...entries: AcpLogged[]) => commandAllowed(entries, "local", "agent");
  expect(matches(prompt, start, ask(), grant, end, done)).toBe(true);
  for (const unrelated of [
    ask({ sessionId: "other" }),
    ask({ requestId: 8 }),
    ask({ toolCall: { toolCallId: "other" } }),
    ask({ options: [option, option] }),
    ask({ options: [{ ...option, kind: "allow_always" }] }),
    { ...ask(), session: "other" },
  ]) {
    expect(matches(prompt, start, unrelated, grant, end, done)).toBe(false);
  }
  for (const turn of [
    [start, grant, end],
    [start, ask(), end, grant],
    [start, ask(), grant],
    [start, ask(), grant, update({ rawInput: { command: "other" } }), end],
    [start, ask(), to({ id: 3, result: grant.message.result }), end],
    [start, ask(), grant, update({ toolCallId: "another", status: "completed" })],
    [start, ask(), done, grant, end],
    [start, ask(), prompt, grant, end],
    [start, ask(), { ...grant, session: "other" }, end],
    [start, ask(), grant, update({ status: "failed" }), end],
    [start, ask(), ask(), grant, end],
  ])
    expect(matches(prompt, ...turn, done)).toBe(false);
});

test("only a form answered in this step and the matching later reply count", () => {
  const question = {
    id: "q",
    kind: "request",
    request: "q",
    seq: 1,
    outcome: "answered",
    details: { kind: "question", questions: [{ text: "Choose red or blue", options: [] }] },
    answers: [{ written: "Blue", chosen: [] }],
  };
  const reply = { kind: "agent", text: "Blue", seq: 2 };
  const matches = (items: object[], ids = ["q"]) =>
    checkQuestion(items as TimelineItem[], "done", new Set(ids)).passed;
  expect(matches([question, reply])).toBe(true);
  expect(matches([question, reply], ["other"])).toBe(false);
  for (const items of [
    [reply],
    [question],
    [question, { ...reply, seq: 0 }],
    [question, { ...reply, text: "Red" }],
    [{ ...question, outcome: "cancelled" }, reply],
    [
      {
        ...question,
        details: { kind: "question", questions: [{ text: "An unrelated question", options: [] }] },
      },
      reply,
    ],
  ])
    expect(matches(items)).toBe(false);
});

const sandbox = { id: "sandbox", type: "select", currentValue: "off", options: [{ value: "off" }] };
const permissions = { ...sandbox, id: "allow_all" };
const policy = [sandbox, permissions];
const modes = {
  currentModeId: "interactive",
  availableModes: [{ id: "interactive", name: "Interactive" }],
};
const session = { sessionId: "agent", modes, configOptions: policy };
const initialise = [
  to({
    method: "initialize",
    id: 0,
    params: { clientCapabilities: { _meta: copilot.clientMeta } },
  }),
  from({
    id: 0,
    result: {
      protocolVersion: 1,
      agentCapabilities: { loadSession: true, _meta: { name: "fake-account" } },
    },
  }),
];
const opening = [
  ...initialise,
  to({ method: "session/new", id: 8 }),
  from({ id: 8, result: session }),
];
const resume = [
  ...initialise,
  to({ method: "session/resume", id: 7, params: { sessionId: "agent" } }),
  from({ id: 7, result: { modes, configOptions: policy } }),
];

test("only explicit, unique off values for sandbox and permissions qualify", () => {
  expect(copilotPolicy(policy)).toBe(true);
  for (const invalid of [
    [],
    [sandbox],
    [permissions],
    [...policy, null],
    [...policy, {}],
    [...policy, sandbox],
    [...policy, { id: "assisted", category: "permissions", currentValue: "on" }],
    [{ ...sandbox, currentValue: true }, permissions],
    [{ ...sandbox, type: "other" }, permissions],
    [{ ...sandbox, options: null }, permissions],
    [{ ...sandbox, options: [{ value: "on" }] }, permissions],
    [sandbox, { ...permissions, currentValue: "on" }],
    [{ ...sandbox, currentValue: undefined }, permissions],
  ])
    expect(copilotPolicy(invalid)).toBe(false);
});

test("mode and sandbox must be verified for the original session and again on resume", () => {
  const checked = (...entries: AcpLogged[]) => copilotReport(entries, "local").checks[0].passed;
  expect(checked(...opening, prompt, ...resume, prompt)).toBe(true);
  expect(checked(...opening, prompt)).toBe(false);
  expect(checked(...opening, prompt, ...resume.slice(2), prompt)).toBe(false);
  expect(checked(...opening, ...resume, prompt)).toBe(false);
  expect(checked(...opening, prompt, ...resume)).toBe(false);
  expect(
    checked(...opening, prompt, ...resume.slice(0, -1), from({ id: 7, result: { modes } }), prompt),
  ).toBe(false);
  expect(
    checked(
      ...opening.slice(0, -1),
      from({ id: 8, result: { ...session, configOptions: [] } }),
      prompt,
      ...resume,
      prompt,
    ),
  ).toBe(false);
  expect(
    checked(
      ...opening,
      prompt,
      ...resume,
      update({ sessionUpdate: "current_mode_update", currentModeId: "plan" }),
      prompt,
    ),
  ).toBe(false);
  expect(
    checked(
      ...opening,
      prompt,
      ...resume,
      update({ sessionUpdate: "config_option_update", configOptions: [] }),
      prompt,
    ),
  ).toBe(false);
  expect(
    checked(
      ...opening,
      prompt,
      ...resume,
      prompt,
      from({ id: 1, result: { _meta: { "github.com/copilot": { interactive: false } } } }),
    ),
  ).toBe(false);
});

test("the report only lists known observations and limits kinds and requests", () => {
  const offers = Array.from({ length: maxListed + 1 }, (_, id) =>
    from({
      ...ask({ options: Array(maxListed + 1).fill({ ...option, kind: "allow_always" }) }).message,
      id,
    }),
  );
  const event = from({
    method: "github.com/copilot/sessionEvent",
    params: { sessionId: "agent", event: { type: "background_task.started" } },
  });
  const notes = copilotReport([...opening, event, ...offers, ...resume], "local").notes;
  expect(notes).toHaveLength(maxListed);
  expect(notes.every((n) => n.length <= maxTextLength)).toBe(true);
  expect(notes.at(-1)).toHaveLength(maxTextLength);
  expect(notes.join("")).not.toMatch(/fake-account|cmd|yes|local/);
  expect(notes).toContain("Background work: observed");
});

test("a command at the observation limits is matched and excess evidence is inconclusive", () => {
  const options = (count: number) =>
    Array.from({ length: count }, (_, i) =>
      i === 0 ? option : { ...option, optionId: "alt" + i },
    );
  const otherCalls = (count: number) =>
    Array.from({ length: count }, (_, i) => update({ toolCallId: "other" + i, kind: "read" }));
  const check = (other: number, choices: number) =>
    commandAllowed(
      [prompt, ...otherCalls(other), start, ask({ options: options(choices) }), grant, end, done],
      "local",
      "agent",
    );
  expect(check(maxListed - 1, maxListed)).toBe(true);
  expect(check(maxListed, maxListed)).toBe(false);
  expect(check(maxListed - 1, maxListed + 1)).toBe(false);
});

test("an incomplete handshake and excess outstanding requests cannot prove effective policy", () => {
  const pending = (count: number) =>
    Array.from({ length: count }, (_, i) => to({ id: i + 20, method: "test" }));
  const check = (count: number) =>
    copilotReport([...opening, ...pending(count), prompt, ...resume, prompt], "local").checks[0]
      .passed;
  expect(check(maxListed - 1)).toBe(true);
  expect(check(maxListed)).toBe(false);
  expect(
    copilotReport(
      [
        ...opening,
        prompt,
        ...resume.slice(0, -1),
        from({ id: 7, result: { configOptions: policy } }),
        prompt,
      ],
      "local",
    ).checks[0].passed,
  ).toBe(false);
});
