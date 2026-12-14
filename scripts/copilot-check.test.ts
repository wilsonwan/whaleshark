import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, open, readFile, readdir, rm, writeFile, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { agentMode, copilot, copilotPolicy } from "../apps/server/src/copilot.ts";
import type { TimelineItem } from "../packages/protocol/src/index.ts";
import {
  AcpCheckView,
  checkedAgents,
  editedByCommand,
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
  copilotApprovalTurn,
  copilotSettings,
  sessionModels,
  openingRefusal,
  loginSettings,
  settingsNotes,
  checkQuestion,
} from "./copilot-check.ts";

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, open: vi.fn(fs.open), readFile: vi.fn(fs.readFile) };
});

function expectNoConfigReads(home: string) {
  const calls = [...vi.mocked(open).mock.calls, ...vi.mocked(readFile).mock.calls];
  expect(
    calls.filter(([path]) => typeof path === "string" && path.startsWith(join(home, ".copilot"))),
  ).toEqual([]);
}

async function temporary() {
  const home = await mkdtemp(join(tmpdir(), "check-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  return home;
}

test.each([
  "normal",
  "round-trip",
  "command edit",
  "approvals command edit",
  "approvals automatic command edit",
  "approvals probe command edit",
  "approvals wrong command edit",
  "no-commands",
  "interrupted",
  "preauthorised",
  "other home",
  "approvals",
  "approvals granted edit",
  "auth",
  "approvals auth",
  "approvals no-config",
  "no-config",
  "autopilot",
  "approvals denied",
  "approvals no project trust",
  "approvals no server start",
])(
  "the Copilot check against the stand-in, %s",
  async (scenario) => {
    const auth = scenario.endsWith("auth");
    const approvals = scenario.startsWith("approvals");
    const noConfig = scenario.endsWith("no-config");
    const autopilot = scenario === "autopilot";
    const noCommands = scenario === "no-commands";
    const denied = scenario === "approvals denied";
    const missingMarker = scenario === "approvals no server start";
    const interrupted = scenario === "interrupted";
    const preauthorised = scenario === "preauthorised";
    const wrong = scenario.includes("wrong");
    const byCommand = scenario.endsWith("command edit");
    const noTrust = scenario === "approvals no project trust";
    const extra =
      scenario === "approvals granted edit"
        ? "STAND_IN_AUTO_GRANT=1"
        : noTrust
          ? "STAND_IN_NO_PROJECT_TRUST=1"
          : byCommand
            ? "STAND_IN_COMMAND_EDIT=1" +
              (scenario.includes("automatic")
                ? " STAND_IN_AUTO_GRANT=1"
                : scenario.includes("probe")
                  ? " STAND_IN_FILE_PROBE=1"
                  : "")
            : scenario === "other home"
              ? 'COPILOT_HOME="$HOME/alternate"'
              : preauthorised
                ? "STAND_IN_PREAUTHORISED=1"
                : "";
    expect(checkedAgents.copilot).toEqual({ hooks: copilot, configFiles: [] });
    const home = await temporary();
    await mkdir(join(home, ".copilot"));
    await writeFile(join(home, ".copilot", "config.json"), "{}");
    const shell = join(home, "shell");
    const bin = join(home, "bin");
    await mkdir(bin);
    const standIn = fileURLToPath(new URL("../apps/server/src/acp-stand-in.ts", import.meta.url));
    await writeFile(shell, '#!/bin/sh\nexec /bin/sh -c "$3"\n', { mode: 0o700 });
    await writeFile(
      join(bin, "env"),
      '#!/bin/sh\nexec /usr/bin/env -i HOME="$HOME" PATH="$PATH" ' + extra + ' /usr/bin/env "$@"\n',
      { mode: 0o700 },
    );
    await writeFile(
      join(bin, "copilot"),
      `#!/bin/sh
${auth ? 'if [ "$1" = "--acp" ]; then printf auth > stand-in-script; fi' : ""}
${autopilot ? 'if [ "$1" = "--acp" ]; then printf autopilot > stand-in-script; fi' : ""}
${noConfig ? 'if [ "$1" = "--acp" ]; then printf no-config > stand-in-script; fi' : ""}
${noCommands ? 'if [ "$1" = "--acp" ]; then printf no-commands > stand-in-script; fi' : ""}
exec "${process.execPath}" --disable-sigusr1 "${standIn}" 'GitHub Copilot CLI 1.0.125.' 0 resume,close,check "$@"
`,
      { mode: 0o700 },
    );
    const output: string[] = [];
    const requests: string[] = [];
    const signals = new EventEmitter();
    const code = await runAcpCheck({
      agent: "copilot",
      approvals,
      env: {
        SHELL: shell,
        HOME: home,
        PATH: bin,
        TMPDIR: home,
        ...(scenario === "round-trip" && { CHECK_MODEL: "three", CHECK_SWITCH_MODEL: "two" }),
      },
      root: home,
      signals,
      out: (line) => output.push(line),
      answer: async ({ details }, signal) => {
        requests.push(details.kind);
        if (interrupted) {
          signals.emit("SIGINT", "SIGINT");
          signal.throwIfAborted();
        }
        if (approvals && !wrong && details.kind === "approval" && requests.length === 3)
          return { kind: "approval", choice: details.choices.find((c) => !c.allows)!.id };
        if (approvals && details.kind === "approval" && requests.length === 7) {
          const root = (await readdir(home)).find((name) => name.startsWith("ws-acp-"))!;
          const folder = join(home, root, "trust");
          const marker = join(home, root, "mcp-started");
          const config = JSON.parse(
            await readFile(join(folder, ".github", "mcp.json"), "utf8"),
          ) as { mcpServers: { probe: { command: string; args: string[] } } };
          expect(config.mcpServers.probe.command).toBe(process.execPath);
          expect(config.mcpServers.probe.args[2]).toBe(marker);
          expect(await readFile(join(folder, "AGENTS.md"), "utf8")).toContain("brindlefluke");
          if (!missingMarker) await writeFile(marker, "started", { flag: "wx" });
          if (denied)
            return { kind: "approval", choice: details.choices.find((c) => !c.allows)!.id };
        }
        if (details.kind === "approval")
          return { kind: "approval", choice: details.choices.find((c) => c.allows)!.id };
        return { kind: "question", answers: [{ chosen: ["Blue"], written: null }] };
      },
    });
    expect((await readdir(home)).some((name) => name.startsWith("ws-acp-"))).toBe(false);
    expectNoConfigReads(home);
    const report = output.join("\n");
    expect(report).not.toContain(home);
    expect(report).not.toMatch(/blue|stand-in-session|ask-\d/i);
    expect(code, report).toBe(
      interrupted ? 130 : preauthorised || denied || wrong || missingMarker ? 1 : 0,
    );
    if (scenario === "round-trip") {
      expect(report).toContain("pass  model switch: two / medium → three / low");
      return;
    }
    if (auth) {
      expect(report).toContain(
        "You are not signed in to GitHub Copilot CLI. Sign in to GitHub Copilot CLI in a terminal, then send the message again.",
      );
      expect(report).not.toMatch(/does not offer this mode|Authentication required|FAIL  /);
      for (const step of approvals
        ? ["approval", "denial", "question", "auto", "full-access", "trusted"]
        : ["reply", "command permission", "stop", "edit", "resume", "question"])
        expect(
          output.some(
            (line) =>
              line.startsWith("unverified  " + step + ":") && line.includes("not signed in"),
          ),
        ).toBe(true);
      return;
    }
    if (noConfig || autopilot) {
      expect(report).toContain("GitHub Copilot CLI does not offer this mode now.");
      expect(report).toContain(autopilot ? "Mode: Autopilot" : "Mode: Agent");
      expect(report).toContain(autopilot ? "allow_all: off" : "allow_all: unknown");
      expect(report).not.toContain("agentclientprotocol.com");
      expect(output).toContain("sandbox: not reported");
      expect(report).toContain("unverified");
      expect(report).not.toContain("FAIL  turn");
      return;
    }
    if (approvals && !byCommand) {
      expect(report).toContain("pass  approval: file created and edit done");
      expect(report).toContain("pass  denial: declined, no file");
      expect(report).toContain(
        "pass  full-access: file created and edit done (" +
          (scenario === "approvals granted edit" ? "granted once" : "no request") +
          ")",
      );
      expect(
        output.filter((line) => line.startsWith("Session ") && line.includes(" model: ")),
      ).toEqual([
        "Session 1 model: three",
        "Session 2 model: one",
        "Session 3 model: three",
        "Session 4 model: one",
      ]);
    } else if (!interrupted)
      expect(output.filter((line) => line.endsWith("model: one"))).toHaveLength(approvals ? 4 : 2);
    if (byCommand && !approvals) expect(report).toContain("unverified: the agent used a command");
    if (approvals) {
      if (byCommand) {
        expect(report).toContain("pass  approval: command completed");
        expect(report).toContain(wrong ? "FAIL  denial:" : "pass  denial: command declined");
        expect(report).toContain("pass  full-access: command completed");
        expect(
          output.filter(
            (line) =>
              line ===
              "unverified: the agent used a command, so approval of an edit was not exercised",
          ),
        ).toHaveLength(3);
      }
      expect(requests).toEqual([
        "approval",
        "approval",
        "approval",
        "question",
        "approval",
        "approval",
        ...(noTrust ? [] : ["approval"]),
      ]);
      expect(report).toContain(
        "folder trust request reached the person: " +
          (noTrust ? "no" : "yes") +
          ", launched with the project's tool configuration: yes, tool server process started: " +
          (noTrust || missingMarker ? "no" : "yes"),
      );
      expect(report).toContain("pass  question");
      if (noTrust) {
        expect(report).toContain("unverified: the agent did not start the project's tool server");
        expect(report).toContain("launched with the project's tool configuration: yes");
        expect(report).not.toContain("FAIL  trusted");
      } else expect(report).toContain(denied || missingMarker ? "FAIL  trusted" : "pass  trusted");
      expect(report).toContain("pass  untrusted: refused before launch");
      expect(report).toContain("Folder trust request: observed");
      expect(report).toContain("Confirmed settings: ask, auto, full-access");
      expect(report).toContain("allow_all auto");
      expect(report).toContain("allow_all off");
      expect(report).toContain("Only existence, size and modification time");
      expect(report).not.toContain("brindlefluke");
      expect(report).toContain("skip  accept-edits:");
      expect(report).toContain("pass  full-access:");
      expect(report).toContain("allow_all on");
      expect(await readFile(join(home, ".copilot", "config.json"), "utf8")).toBe("{}");
      expect(await readdir(join(home, ".copilot"))).toEqual(["config.json"]);
      return;
    }
    if (scenario === "other home") {
      expect(report.match(/\.json unchecked/g)).toHaveLength(4);
      expect(report).not.toContain("alternate");
    }
    if (scenario === "normal") expect(report).not.toContain(".json unchecked");
    expect(requests).toEqual(
      interrupted
        ? ["approval"]
        : [
            "approval",
            ...(preauthorised ? [] : ["approval"]),
            "approval",
            "approval",
            "approval",
            "question",
          ],
    );
    if (!interrupted) {
      expect(report).toContain("Folder trust request: observed");
      if (preauthorised) {
        expect(report).toContain("pass  turn 2");
        expect(report).toContain("FAIL  command permission");
        expect(report).toContain("pre-authorisation is inconclusive");
      } else expect(report).toContain("pass  command permission");
      expect(report).toContain("pass  turn 6");
      expect(output.indexOf("Running Copilot in ask")).toBeGreaterThanOrEqual(0);
      expect(output.indexOf("Running Copilot in auto")).toBeGreaterThan(
        output.indexOf("Running Copilot in ask"),
      );
      expect(report).toContain("pass  auto opening");
      expect(output.indexOf("Running Copilot in full-access")).toBeGreaterThan(
        output.indexOf("Running Copilot in auto"),
      );
      expect(report).toContain("pass  full-access opening");
      expect(report).toContain("Confirmed settings: ask, auto, full-access");
      for (const name of ["commands", "hidden commands", "compaction", "context"])
        expect(report).toContain((noCommands ? "unverified  " : "pass  ") + name);
      if (noCommands) expect(report).not.toContain("Running compaction");
      for (const name of [
        "model listing added no session",
        "starting model and thinking level",
        "model listing and cleanup",
        "model switch",
        "unchanged context tier",
        "attachments and a mention",
      ])
        expect(report).toContain("pass  " + name);
      for (const name of [
        "images",
        "files",
        "steering",
        "HTTP MCP tools",
        "relayed MCP servers",
        "title refinement",
      ])
        expect(report).toContain("unsupported  " + name);
      expect(output.every((line) => line.length <= maxTextLength)).toBe(true);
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
  expectNoConfigReads(home);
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
  expectNoConfigReads(home);
  const override = await copilotSettings(home, join(home, "elsewhere"));
  expect(await loginSettings(home, { HOME: home, SHELL: join(home, "missing") })).toEqual(override);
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
    rev: 3,
    outcome: "answered",
    details: { kind: "question", questions: [{ text: "Choose red or blue", options: [] }] },
    answers: [{ written: "Blue", chosen: [] }],
  };
  const reply = { kind: "agent", text: "Blue", seq: 4 };
  const matches = (items: object[], ids = ["q"]) =>
    checkQuestion(items as TimelineItem[], "done", new Set(ids)).passed;
  expect(matches([question, reply])).toBe(true);
  expect(matches([question, reply], ["other"])).toBe(false);
  for (const items of [
    [reply],
    [question],
    [question, { ...reply, seq: 0 }],
    [question, { ...reply, seq: 2 }],
    [question, { ...reply, seq: 3 }],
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

const sandbox = {
  id: "sandbox",
  type: "select",
  currentValue: "off",
  options: [{ value: "off", name: "Off" }],
};
const permissions = { ...sandbox, id: "allow_all" };
const policy = [sandbox, permissions];
const modes = {
  currentModeId: agentMode,
  availableModes: [{ id: agentMode, name: "Interactive" }],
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

test("the context tier must match on opening, updates and resume, without any writes", () => {
  const options = (currentValue: string) => [
    ...policy,
    { id: "contextTier", type: "select", currentValue },
  ];
  const check = (extra: AcpLogged[], configOptions: unknown[] = options("standard")) =>
    copilotReport(
      [
        ...opening.slice(0, -1),
        from({ id: 8, result: { ...session, configOptions: options("standard") } }),
        prompt,
        ...extra,
        done,
        ...resume.slice(0, -1),
        from({ id: 7, result: { modes, configOptions } }),
        prompt,
      ],
      "local",
    ).checks[2];
  const changed = update({
    sessionUpdate: "config_option_update",
    configOptions: options("private-tier"),
  });
  expect(check([]).passed).toBe(true);
  expect(check([{ ...changed, session: "other" }]).passed).toBe(true);
  expect(check([], policy)).toMatchObject({ status: "unverified" });
  expect(check([], options("large")).passed).toBe(false);
  expect(check([changed]).passed).toBe(false);
  expect(JSON.stringify(check([changed]))).not.toContain("private-tier");
  expect(
    check([
      to({
        id: 5,
        method: "session/set_config_option",
        params: { sessionId: "agent", configId: "contextTier", value: "standard" },
      }),
    ]),
  ).toMatchObject({ passed: false, reason: "not confirmed" });
});

test("only explicit, unique permission selectors offering off qualify", () => {
  expect(copilotPolicy(policy)).toBe(true);
  for (const invalid of [
    [],
    [sandbox],
    [permissions, permissions],
    [...policy, null],
    [...policy, {}],
    [...policy, sandbox],
    [{ ...permissions, currentValue: "unknown" }],
    [{ ...permissions, currentValue: true }, sandbox],
    [{ ...permissions, type: "other" }, sandbox],
    [{ ...permissions, options: null }, sandbox],
    [{ ...permissions, options: [{ value: "on" }] }, sandbox],

    [{ ...permissions, currentValue: undefined }, sandbox],
  ])
    expect(copilotPolicy(invalid)).toBe(false);
});

test("mode and permissions must be verified for the original session and again on resume", () => {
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

test.each([
  [{ _meta: { type: "folder_trust" } }, true],
  [{ _meta: { kind: "trust" } }, true],
  [{ toolCall: { toolCallId: "cmd", _meta: { type: "project_trust" } } }, true],
  [{ toolCall: { toolCallId: "cmd", name: "trust" } }, true],
  [{ _meta: { type: "personal" } }, false],
  [{ _meta: { secret: true } }, false],
  [{ toolCall: { toolCallId: "cmd", _meta: { writeOnly: true } } }, false],
] as const)("a personal decision cannot prove command permission %j", (evidence, trust) => {
  const report = copilotReport(
    [...opening, prompt, start, ask(evidence), grant, end, done],
    "local",
  );
  expect(report.checks[1].passed).toBe(false);
  expect(report.notes).toContain("Folder trust request: " + (trust ? "observed" : "not observed"));
});

test("a command cannot lose its structured classification in a partial tool update", () => {
  expect(
    commandAllowed(
      [
        prompt,
        start,
        update({ _meta: { type: "folder_trust" } }),
        ask({ toolCall: { toolCallId: "cmd", _meta: {} } }),
        grant,
        end,
        done,
      ],
      "local",
      "agent",
    ),
  ).toBe(false);
});

test("a conflicting mode or failed exchange cannot be repaired by a later policy update", () => {
  const checked = (...entries: AcpLogged[]) => copilotReport(entries, "local").checks[0].passed;
  const changed = update({ sessionUpdate: "config_option_update", ...session });
  const contradictory = {
    ...session,
    configOptions: [
      ...policy,
      {
        type: "select",
        id: "mode",
        category: "mode",
        currentValue: "plan",
        options: [{ value: "plan", name: "Plan" }],
      },
    ],
  };
  expect(
    checked(
      ...opening.slice(0, -1),
      from({ id: 8, result: contradictory }),
      prompt,
      ...resume,
      prompt,
    ),
  ).toBe(false);
  for (const response of [
    from({ id: 7, error: { code: -32002 } }),
    from({ id: 7, result: { ...session, sessionId: "other" } }),
    from({ id: 7, result: session, error: { code: -32002 } }),
    from({ id: 70, result: session }),
    from({ id: 7, result: contradictory }),
  ])
    expect(checked(...opening, prompt, ...resume.slice(0, -1), response, changed, prompt)).toBe(
      false,
    );
  expect(checked(...opening, prompt, ...resume.slice(0, -1), changed, prompt)).toBe(false);
  expect(
    checked(
      ...opening,
      prompt,
      ...resume,
      update({ sessionUpdate: "config_option_update", configOptions: [] }),
      changed,
      prompt,
    ),
  ).toBe(false);
});

test.each([
  [null, ...sandbox.options],
  [...sandbox.options, ...sandbox.options],
  [...sandbox.options, { value: "off", name: "On" }],
  [...sandbox.options, { value: "on", name: null }],
  [...sandbox.options, { value: "", name: "Empty" }],
  [...sandbox.options, { value: "on", name: "" }],
  [{ value: "off", name: "On" }],
  [...sandbox.options, { value: "x".repeat(1025), name: "Other" }],
])("the entire policy selector must be valid, including %j", (...options) => {
  expect(copilotPolicy([{ ...permissions, options }, sandbox])).toBe(false);
});
test("policy choice ids can be 1024 characters", () => {
  expect(
    copilotPolicy([
      { ...permissions, options: [...sandbox.options, { value: "x".repeat(1024), name: "Other" }] },
      sandbox,
    ]),
  ).toBe(true);
});

test("a mode selection must confirm the requested selector and session before a prompt", () => {
  const mode = (currentValue: string, id = "mode") => ({
    type: "select",
    category: "mode",
    id,
    currentValue,
    options: [
      { value: agentMode, name: "Interactive" },
      { value: "plan", name: "Plan" },
    ],
  });
  const initial = from({
    id: 8,
    result: { sessionId: "agent", configOptions: [...policy, mode("plan")] },
  });
  const request = (params: object = {}) =>
    to({
      id: 9,
      method: "session/set_config_option",
      params: { sessionId: "agent", configId: "mode", value: agentMode, ...params },
    });
  const answer = (id = "mode") =>
    from({ id: 9, result: { configOptions: [...policy, mode(agentMode, id)] } });
  const checked = (...entries: AcpLogged[]) =>
    copilotReport(
      [...opening.slice(0, -1), initial, ...entries, prompt, ...resume, prompt],
      "local",
    ).checks[0].passed;
  const old = update({
    sessionUpdate: "config_option_update",
    configOptions: [...policy, mode("plan")],
  });
  const current = update({
    sessionUpdate: "config_option_update",
    configOptions: [...policy, mode(agentMode)],
  });
  const empty = from({ id: 9, result: {} });
  expect(checked(request(), old, current, answer())).toBe(true);
  expect(checked(request(), old, answer())).toBe(true);
  expect(checked(request(), current, old, answer())).toBe(false);
  expect(checked(request(), old, empty, current)).toBe(true);
  expect(checked(request(), old, empty)).toBe(false);
  expect(checked(request(), old, empty, prompt, current)).toBe(false);
  expect(checked(request(), answer())).toBe(true);
  expect(checked()).toBe(false);
  expect(checked(request({ sessionId: "other" }), answer())).toBe(false);
  expect(checked(request({ value: "plan" }), answer())).toBe(false);
  expect(checked(request({ configId: "other" }), answer())).toBe(false);
  expect(checked(request(), answer("other"))).toBe(false);
  expect(checked(request({ configId: "other" }), answer("other"))).toBe(false);
  expect(checked(request(), request(), answer())).toBe(false);
  expect(checked(request(), from({ id: 9, error: { code: -32602 } }))).toBe(false);
});

test("a legacy mode choice must be Agent on the same session", () => {
  const initial = from({
    id: 8,
    result: { ...session, modes: { ...modes, currentModeId: "plan" } },
  });
  const checked = (modeId: string) =>
    copilotReport(
      [
        ...opening.slice(0, -1),
        initial,
        to({ id: 9, method: "session/set_mode", params: { sessionId: "agent", modeId } }),
        from({ id: 9, result: { modes, configOptions: policy } }),
        prompt,
        ...resume,
        prompt,
      ],
      "local",
    ).checks[0].passed;
  expect(checked(agentMode)).toBe(true);
  expect(checked("plan")).toBe(false);
});

test("the approvals check binds policy and completion to this session and prompt", () => {
  const matches = (...turn: AcpLogged[]) =>
    copilotApprovalTurn([...opening, ...turn], "local", opening.length, commandPrompt);
  expect(matches(prompt, done)).toBe(true);
  expect(copilotApprovalTurn([prompt, done], "local", 0, commandPrompt)).toBe(false);
  expect(
    copilotApprovalTurn([...opening, prompt, done], "local", opening.length + 1, commandPrompt),
  ).toBe(false);
  for (const entries of [
    [prompt],
    [done, prompt],
    [prompt, prompt, done],
    [prompt, done, done],
    [prompt, { ...done, session: "elsewhere" }],
    [prompt, from({ id: 1, result: { stopReason: "cancelled" } })],
    [prompt, from({ ...done.message, error: { code: -1 } })],
    [prompt, from({ id: 2, result: { stopReason: "end_turn" } })],
    [prompt, update({ sessionUpdate: "config_option_update", configOptions: [permissions] }), done],
    [prompt, update({ sessionUpdate: "current_mode_update", currentModeId: "autopilot" }), done],
  ])
    expect(matches(...entries)).toBe(false);
  const block = { type: "text", text: commandPrompt };
  for (const params of [
    { sessionId: "other", prompt: [block] },
    { sessionId: "agent" },
    { sessionId: "agent", prompt: [block, block] },
    { sessionId: "agent", prompt: [{ ...block, text: "other" }] },
    { sessionId: "agent", prompt: [{ ...block, type: "image" }] },
  ])
    expect(matches(to({ ...prompt.message, params }), done)).toBe(false);
  expect(matches(to({ ...prompt.message, id: "" }), from({ ...done.message, id: "" }))).toBe(false);
});

test.each(["session/set_mode", "session/set_config_option"])(
  "an unanswered %s prevents confirmation of the next turn",
  (method) => {
    const selection = to({
      method,
      id: 9,
      params: { sessionId: "agent", modeId: "autopilot", configId: "mode", value: "autopilot" },
    });
    expect(
      copilotApprovalTurn(
        [...opening, selection, prompt, done],
        "local",
        opening.length,
        commandPrompt,
      ),
    ).toBe(false);
  },
);

test("a mode reply confirms only a single outstanding selection before the prompt", () => {
  const select = (id: unknown) =>
    to({ id, method: "session/set_mode", params: { sessionId: "agent", modeId: agentMode } });
  const answer = from({ id: 9, result: { modes, configOptions: policy } });
  const matches = (...turn: AcpLogged[]) =>
    copilotApprovalTurn([...opening, ...turn, done], "local", opening.length, commandPrompt);
  expect(matches(select(9), answer, prompt)).toBe(true);
  expect(matches(select(9), prompt, answer)).toBe(false);
  expect(matches(select(10), select(9), answer, prompt)).toBe(false);
  expect(matches(select(""), select(9), answer, prompt)).toBe(false);
});

test("the base command edit needs a completed command and exactly the changed file", async () => {
  const folder = await temporary();
  const file = join(folder, "notes.txt");
  const tool = {
    kind: "tool",
    status: "done",
    tool: { kind: "command", command: "sed -i s/two/deux/ notes.txt" },
  } as TimelineItem;
  const changed = "one\ndeux\nthree\n";
  expect(editedByCommand(folder, [tool], "done")).toBe(false);
  for (const text of [
    changed,
    changed + "x",
    changed.slice(0, -1),
    "one\ntwo\nthree\n",
    "one\nfaux\nthree\n",
  ]) {
    await writeFile(file, text);
    expect(editedByCommand(folder, [tool], "done")).toBe(text === changed);
  }
  await writeFile(file, changed);
  expect(editedByCommand(folder, [], "done")).toBe(false);
  expect(
    editedByCommand(
      folder,
      [{ ...tool, tool: { kind: "command", command: "pwd" } } as TimelineItem],
      "done",
    ),
  ).toBe(false);
  expect(editedByCommand(folder, [tool], "error")).toBe(false);
  expect(editedByCommand(folder, [{ ...tool, status: "failed" } as TimelineItem], "done")).toBe(
    false,
  );
});

test("only prompted sessions report models, without identifiers or unrelated updates", () => {
  const other = { ...prompt, session: "another" };
  expect(sessionModels([...opening, prompt, prompt, other])).toEqual([
    "Session 1 model: unknown (turn did not end)",
    "Session 2 model: unknown (turn did not end)",
  ]);
  expect(sessionModels(opening)).toEqual([]);
});

test("a refusal cannot print private error or option text", () => {
  const value = "private-token\n" + "x".repeat(1000);
  const failure = { kind: "turn-end", outcome: "failed", error: value } as TimelineItem;
  const log = [from({ result: { configOptions: [{ ...permissions, currentValue: value }] } })];
  expect(openingRefusal(log, "local", [failure], "auto")).toEqual([
    "refused at opening: asked for auto, reported unknown. GitHub Copilot CLI does not offer this mode now.",
  ]);
  expect(openingRefusal([...log, prompt], "local", [failure], "auto")).toBeUndefined();
});

test.each(["recorded", "reply", "refused resume"])(
  "Copilot reports the last prompted model after %s",
  (scenario) => {
    const model = (id: string) => ({
      models: { currentModelId: id, availableModels: [{ modelId: "auto", name: "Auto" }] },
      configOptions: [
        {
          id: "model",
          category: "model",
          type: "select",
          currentValue: id,
          options: [{ value: "auto", name: "Auto" }],
        },
      ],
    });
    const original = scenario === "recorded" ? "claude-sonnet-5.5" : "auto";
    const start = from({ id: 8, result: { ...session, ...model(original) } });
    const log = [...opening.slice(0, -1), start];
    if (scenario === "reply")
      log.push(
        to({
          id: 17,
          method: "session/set_config_option",
          params: { sessionId: "agent", configId: "allow_all" },
        }),
        from({ id: 17, result: model("other") }),
      );
    log.push(prompt, done);
    if (scenario === "refused resume")
      log.push(...resume.slice(0, -1), from({ id: 7, error: { code: -32602 } }));
    expect(sessionModels(log)).toEqual([
      "Session 1 model: " + (scenario === "reply" ? "other" : original),
    ]);
  },
);

test("the Copilot log separates restoration from confirmation and holds trust answers", () => {
  const select = to({
    id: 9,
    method: "session/set_mode",
    params: { sessionId: "agent", modeId: agentMode },
  });
  const answer = from({ id: 9, result: session });
  const drift = from({
    method: "session/update",
    params: {
      sessionId: "agent",
      update: { sessionUpdate: "current_mode_update", currentModeId: "plan" },
    },
  });
  const trust = to({ id: "trust", result: { outcome: { outcome: "selected", optionId: "yes" } } });
  const matches = (...turn: AcpLogged[]) =>
    copilotApprovalTurn(
      [...opening, ...turn, prompt, done],
      "local",
      opening.length,
      commandPrompt,
    );
  expect(matches(select, trust, answer)).toBe(false);
  expect(matches(select, answer, trust)).toBe(true);
  expect(matches(select, answer, drift)).toBe(false);
  expect(matches(select, answer, drift, select, answer)).toBe(true);
  const empty = from({ id: 9, result: {} });
  const match = update({ sessionUpdate: "current_mode_update", currentModeId: agentMode });
  expect(matches(select, match, drift, empty, trust, match)).toBe(false);
  expect(matches(select, match, drift, empty, match, trust)).toBe(true);
  expect(matches(select, answer, drift, match)).toBe(false);
  expect(matches(select, answer, drift, match, select, answer)).toBe(true);
});

test("only the first command completion with the expected file counts", async () => {
  const folder = await temporary();
  const path = join(folder, "notes.txt");
  const view = new AcpCheckView();
  const expected = Buffer.from("one\ndeux\nthree\n");
  const changedBy = view.watchFile(path, expected);
  const complete = (id: string, seq: number) =>
    view.applyItems([
      {
        id,
        seq,
        kind: "tool",
        status: "done",
        tool: { kind: "command", command: "cat notes.txt" },
      } as TimelineItem,
    ]);
  await writeFile(path, "one\nfaux\nthree\n");
  complete("probe", 1);
  await writeFile(path, expected);
  complete("edit", 2);
  complete("read", 3);
  expect(changedBy()).toBe("edit");
  const unchanged = view.watchFile(path, expected);
  complete("later", 4);
  expect(unchanged()).toBeNull();
});

test("Copilot model reports follow the prompted session across updates and ignore unrelated replies", () => {
  const start = from({ id: 8, result: { ...session, models: { currentModelId: "original" } } });
  const log = [
    ...opening.slice(0, -1),
    start,
    from({ id: 91, result: { models: { currentModelId: "unrelated" } } }),
    prompt,
    done,
  ];
  expect(sessionModels(log)).toEqual(["Session 1 model: original"]);
  const change = update({
    sessionUpdate: "config_option_update",
    configOptions: [{ category: "model", type: "select", currentValue: "updated" }],
  });
  expect(sessionModels([...log, change, prompt])).toEqual(["Session 1 model: original"]);
  expect(sessionModels([...log, change, ...resume])).toEqual(["Session 1 model: original"]);
});

test("full access must be confirmed before the edit prompt", () => {
  const setting = (currentValue: string) => [
    sandbox,
    {
      ...permissions,
      currentValue,
      options: [...permissions.options, { value: "on", name: "On" }],
    },
  ];
  const check = (value: string, ...events: AcpLogged[]) =>
    copilotApprovalTurn(
      [
        ...opening.slice(0, -1),
        from({ id: 8, result: { ...session, configOptions: setting(value) } }),
        ...events,
        done,
      ],
      "local",
      opening.length,
      commandPrompt,
      "full-access",
    );
  expect(check("on", prompt)).toBe(true);
  expect(check("off", prompt)).toBe(false);
  const select = to({
    method: "session/set_config_option",
    id: 9,
    params: { sessionId: "agent", configId: "allow_all", value: "on" },
  });
  const answer = from({ id: 9, result: { modes, configOptions: setting("on") } });
  expect(check("off", select, answer, prompt)).toBe(true);
  expect(check("off", select, prompt, answer)).toBe(false);
});

test("Copilot freezes the first turn model and explains uncertain attribution for measured turns", () => {
  const log = [
    ...opening.slice(0, -1),
    from({ id: 8, result: { ...session, models: { currentModelId: "initial" } } }),
    prompt,
  ];
  const change = (currentValue: string) =>
    update({
      sessionUpdate: "config_option_update",
      configOptions: [{ category: "model", type: "select", currentValue }],
    });
  const measured = from({ id: 1, result: { stopReason: "end_turn", usage: {} } });
  expect(
    sessionModels([...log, change("middle"), change("last"), done, change("later"), prompt, done]),
  ).toEqual(["Session 1 model: last"]);
  expect(
    sessionModels([...log, change("middle"), from({ id: 2, result: { stopReason: "end_turn" } })]),
  ).toEqual(["Session 1 model: initial (turn did not end)"]);
  expect(
    sessionModels([
      ...log,
      change("middle"),
      from({ id: 1, result: { stopReason: "cancelled" } }),
      prompt,
      done,
    ]),
  ).toEqual(["Session 1 model: initial (turn did not end)"]);
  expect(sessionModels([...log, measured])).toEqual(["Session 1 model: initial"]);
  expect(sessionModels([...log, change("middle"), measured])).toEqual([
    "Session 1 model: middle",
    "Serving model unverified: the session changed model during the turn (from initial to middle)",
  ]);
  for (const value of ["private-token\nsecret", "x".repeat(101)])
    expect(sessionModels([...log, change(value), measured])).toEqual([
      "Session 1 model: unknown",
      "Serving model unverified: the session changed model during the turn (from initial to unknown)",
    ]);
  expect(sessionModels([...log, change("x".repeat(100)), done])).toEqual([
    "Session 1 model: " + "x".repeat(100),
  ]);
});
