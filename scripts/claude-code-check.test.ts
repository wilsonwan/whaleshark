import { fork } from "node:child_process";
import { once } from "node:events";
import { isolatedEnvironment, withTimeout } from "../apps/server/src/test-support.ts";
import {
  connect,
  dataDir,
  home,
  startSession,
  timeline,
  turn,
  useSessionServers,
} from "../apps/server/src/test-session-server.ts";
import { memoryDatabase } from "../apps/server/src/test-connection.ts";
import { describe, expect, test } from "vite-plus/test";
import { toolPrompts, toolTurns } from "./claude-code-tools-check.ts";
import { entryText } from "../apps/server/src/raw-log.ts";
import type {
  Answer,
  ClientConnection,
  Entity,
  ItemContent,
  SessionState,
  TimelineItem,
} from "../packages/protocol/src/index.ts";
import {
  approvedCommand,
  checkModel,
  CheckView,
  ServerLog,
  answerFor,
  checkApproval,
  checkDenial,
  checkEdit,
  checkQuestion,
  checkReply,
  checkResume,
  checkStop,
  checkSwitch,
  checkTools,
  checkTrusted,
  checkUntrusted,
  checkUsage,
  controlRequestTypes,
  formatReport,
  nextRequestToAnswer,
  permissionModesSeen,
  probesListed,
  prompts,
  readRawLog,
  runChecks,
  runModeChecks,
  runResumeCheck,
  runTitleCheck,
  runTrustCheck,
  summariseOrder,
  tallyDropped,
  trustProjectFiles,
  type CheckResult,
  type LoggedMessage,
  type RequestItem,
  type TrustObservation,
} from "./claude-code-check.ts";

const time = "2026-01-01T00:00:00.000Z";
const entry = (session: string, text: string) => `${time} ${session} ${text}`;
const json = (value: unknown) => JSON.stringify(value);
const file = (...lines: string[]) => `${lines.join("\n")}\n`;
const logged = (session: string, ...messages: Record<string, unknown>[]) =>
  messages.map((message) => entry(session, json(message)));

const streamEvent = (event: Record<string, unknown>) => ({ type: "stream_event", event });
const textStart = streamEvent({
  type: "content_block_start",
  index: 0,
  content_block: { type: "text", text: "" },
});
const textDelta = (text: string) =>
  streamEvent({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
const initMessage = (permissionMode: string, probes: Record<string, string[]> = {}) => ({
  type: "system",
  subtype: "init",
  permissionMode,
  slash_commands: ["compact", ...(probes.slash_commands ?? [])],
  skills: probes.skills ?? [],
  agents: ["general-purpose", ...(probes.agents ?? [])],
});

test("the report reads the raw log and the server's log into what a person reads, each note on one line", () => {
  const log = new ServerLog();
  const start =
    "Starting Claude Code 2.1.9 at /c for session s in the mode ask, with the setting sources";
  log.push("Listening on /tmp/");
  expect(log.listening).toBe(false);
  log.push(`x\n${start} user\n${start} user, project, local\n${start} user\n`);
  expect(log.listening).toBe(true);
  const reading = readRawLog([
    file(...logged("s1", initMessage("default"))),
    file(
      entry(
        "s1",
        json([
          streamEvent({ type: "message_start", message: { id: "m1", model: "x" } }),
          textStart,
        ]),
      ),
      ...logged(
        "s1",
        textDelta("a"),
        { type: "control_request", request: { subtype: "can_use_tool" } },
        textDelta("b"),
        textDelta("c"),
        streamEvent({ type: "content_block_stop", index: 0 }),
        {
          type: "assistant",
          message: {
            id: "m1",
            model: "x",
            content: [{ type: "text", text: "abc" }, { type: "hologram" }],
          },
        },
        { type: "result", subtype: "success", is_error: false, result: "ok" },
        initMessage("bypassPermissions"),
        { type: "system", subtype: "init" },
        { type: "control_response", response: {} },
        { type: "keep_alive" },
        { type: "control_request" },
        { type: "mystery" },
        { type: "stream_event", event: "wrong" },
      ),
      ...logged("s2", textStart),
      entry("s1", "stderr: warning"),
      entry("s1", entryText(json({ type: "assistant", pad: "x".repeat(70_000) }))),
      entry("s1", "a line that Claude Code printed"),
      entry("s1", json("a string")),
      "nonsense",
    ),
  ]);
  const report = formatReport({
    claudeCodeVersion: log.claudeCodeVersion,
    sdkVersion: "0.3.339",
    results: [
      { name: "turn 1: a reply", passed: true, reason: "fine" },
      { name: "turn 2: read and command", passed: false, reason: "no read item\nsecond" },
    ],
    order: summariseOrder(reading.messages),
    reading,
    tally: tallyDropped(reading.messages),
    modes: permissionModesSeen(reading.messages),
    settingSources: log.settingSources,
    controlRequests: controlRequestTypes(reading.messages),
    notes: ["after trusting: kumquat in the reply: yes"],
    conversation: ["model haiku: Haiku", "X\u001b[2J"],
  });
  expect(report).toEqual([
    "Claude Code version: 2.1.9",
    "Agent SDK version: 0.3.339",
    "Checks:",
    "  pass  turn 1: a reply: fine",
    "  FAIL  turn 2: read and command: no read item second",
    "Order of the messages in turn 1:",
    "  system:init, message_start, content_block_start:text, content_block_delta:text_delta×3, " +
      "content_block_stop, assistant:text+hologram, result:success",
    "Message kinds the adapter dropped:",
    "  system:init: 3",
    "  mystery: 1",
    "  stream_event:(no type): 1",
    "  stream_event:content_block_start: 1",
    "  stream_event:content_block_stop: 1",
    "  stream_event:message_start: 1",
    "Block types of complete messages the adapter dropped:",
    "  hologram: 1",
    "Messages the SDK consumed itself:",
    "  control_request: 2",
    "  control_response: 1",
    "  keep_alive: 1",
    "Messages the adapter could not read:",
    "  an init message that does not match its schema: 3",
    "  a block start before its message start: 1",
    "  a message of an unknown type: 1",
    "  a partial message without an event: 1",
    "  an assistant message block of an unknown type: 1",
    "Permission modes in the init messages:",
    "  (none): 1",
    "  bypassPermissions: 1",
    "  default: 1",
    "Setting sources in the server's start lines:",
    "  user: 2",
    "  user, project, local: 1",
    "Control request types Claude Code sent:",
    "  (no subtype): 1",
    "  can_use_tool: 1",
    "What the trust step showed:",
    "  after trusting: kumquat in the reply: yes",
    "What the conversation steps showed:",
    "  model haiku: Haiku",
    "  X [2J",
    "Raw log: 18 messages, 1 stderr lines, 1 cut entries, 3 other entries",
  ]);
});

test("the server's log keeps only its last lines, each cut", () => {
  const log = new ServerLog();
  log.push(
    `${Array.from({ length: 100 }, (_, n) => `line ${n}`).join("\n")}\n${"y".repeat(5000)}\n`,
  );
  const tail = log.tail();
  expect(tail.length).toBeLessThanOrEqual(40);
  expect(tail.at(-1)?.length).toBeLessThanOrEqual(500);
  expect(tail.includes("line 0")).toBe(false);
});

let counter = 0;
const item = (content: ItemContent, id = `i${++counter}`): TimelineItem => ({
  id,
  seq: ++counter,
  rev: ++counter,
  time: 0,
  ...content,
});
const agent = (text: string) =>
  item({ kind: "agent", author: "A", model: null, text, streaming: false });
const readTool = (status: "done" | "running" = "done") =>
  item({
    kind: "tool",
    tool: { kind: "read", path: "notes.txt", lines: null },
    status,
    duration: null,
  });
const commandTool = (status: "done" | "declined" = "done") =>
  item({
    kind: "tool",
    tool: {
      kind: "command",
      command: "echo ok",
      output: "ok",
      outputTruncated: false,
      exitCode: null,
    },
    status,
    duration: null,
  });
const editTool = (hunks: number) =>
  item({
    kind: "tool",
    tool: {
      kind: "edit",
      changes: [
        {
          change: "modified",
          path: "notes.txt",
          binary: false,
          hunks: Array.from({ length: hunks }, () => ({ oldStart: 2, newStart: 2, lines: [] })),
          linesOmitted: 0,
        },
      ],
      changesOmitted: 0,
    },
    status: "done",
    duration: null,
  });
const turnEnd = (outcome: "stopped" | "failed") =>
  item(
    outcome === "failed"
      ? { kind: "turn-end", outcome, error: "Not logged in\nPlease run /login" }
      : { kind: "turn-end", outcome },
  );

type Details = RequestItem["details"];
const choices = [
  { id: "allow-once", label: "Allow once", allows: true },
  { id: "allow-session", label: "Allow for this session", allows: true },
  { id: "deny", label: "Deny", allows: false },
];
const commandApproval = (command = approvedCommand): Details => ({
  kind: "approval",
  title: "Run a command",
  reason: null,
  subject: { kind: "command", command },
  choices,
});
const colourQuestions = (...labels: string[][]): Details => ({
  kind: "question",
  questions: labels.map((options) => ({
    text: "Which colour?",
    header: null,
    options: options.map((label) => ({ label, description: null })),
    multiple: false,
    written: true,
  })),
});
const requestItem = (details: Details, id: string): RequestItem =>
  item({ kind: "request", request: id, details, outcome: "open" }, id) as RequestItem;
const approved = (open: RequestItem, label: string, allows: boolean): RequestItem => ({
  ...open,
  rev: ++counter,
  outcome: "answered",
  choice: { label, allows },
});
const answeredQuestion = (open: RequestItem): RequestItem => ({
  ...open,
  rev: ++counter,
  outcome: "answered",
  answers: [{ chosen: ["Blue"], written: null }],
});
const allowed = approved(requestItem(commandApproval(), "r1"), "Allow once", true);
const denied = approved(requestItem(commandApproval(), "r2"), "Deny", false);
const otherCommand = approved(requestItem(commandApproval("ls"), "r3"), "Allow once", true);
const blue = answeredQuestion(requestItem(colourQuestions(["Red", "Blue"]), "r4"));
const unanswered = requestItem(colourQuestions(["Red", "Blue"]), "r5");
const noProbe = { inits: 1, slashCommands: false, skills: false, agents: false };
const quiet: TrustObservation = { hookFile: false, mcpFile: false, listing: noProbe };

const verdict = (checked: CheckResult, passed: boolean, ...reasons: string[]) => {
  expect(checked.passed, checked.reason).toBe(passed);
  for (const reason of reasons) expect(checked.reason).toContain(reason);
};

test("the checks of each turn judge the items and the state", () => {
  verdict(checkReply([agent("ok")], "done"), true);
  const failed = checkReply([turnEnd("failed")], "error");
  verdict(
    failed,
    false,
    "no agent item with text",
    "the state was error; the turn failed: Not logged in",
  );
  expect(failed.reason).not.toContain("Please run");
  verdict(checkReply([agent("ok")], "working"), false);
  verdict(checkResume([agent("OK.")], "done"), true);
  verdict(checkResume([], "done"), false, "no agent item holding the word ok");
  verdict(checkResume([agent("okay")], "done"), false);
  verdict(checkResume([turnEnd("failed")], "error"), false, "the turn failed: Not logged in");
  verdict(checkTools([readTool(), commandTool()], "done"), true);
  verdict(
    checkTools([readTool("running")], "done"),
    false,
    "the read item is running, not done",
    "no command item",
  );
  verdict(checkStop([agent("1"), turnEnd("stopped")], "stopped", true, 1500), true, "1.5 s");
  verdict(checkStop([agent("1")], "stopped", true, 100), false, "no turn end");
  verdict(checkStop([turnEnd("stopped")], "stopped", false, undefined), false, "no text streamed");
  verdict(checkStop([turnEnd("stopped")], "done", true, 100), false);
  verdict(checkEdit([editTool(1)], "done"), true);
  verdict(checkEdit([editTool(0)], "done"), false, "no hunk");
  verdict(checkEdit([agent("ok")], "done"), false, "no edit item");
});

test("the checks of the modes judge the request, the command and the reply", () => {
  verdict(checkApproval([allowed, commandTool(), agent("done")], "done"), true);
  verdict(
    checkApproval([agent("fine")], "done"),
    false,
    "no answered approval for the command",
    "no command item that is done",
    "no agent item holding the word done",
  );
  verdict(checkApproval([otherCommand, commandTool(), agent("done")], "done"), false);
  verdict(checkApproval([allowed, commandTool(), agent("done")], "error"), false);
  verdict(checkDenial([denied, commandTool("declined"), agent("ok")], "done"), true);
  verdict(
    checkDenial([allowed, commandTool()], "done"),
    false,
    "no denied approval for the command",
    "the command item is done, not declined",
  );
  verdict(checkDenial([denied], "done"), false, "no command item");
  verdict(checkQuestion([blue, agent("You chose Blue.")], "done"), true);
  verdict(
    checkQuestion([unanswered, agent("red")], "done"),
    false,
    "no answered question",
    "no agent item holding blue",
  );
  verdict(checkSwitch([commandTool(), agent("done")], "done"), true);
  verdict(checkSwitch([allowed, commandTool()], "done"), false, "1 request item(s) in full access");
  verdict(checkSwitch([agent("done")], "done"), false, "no command item that is done");
});

test("the trust checks judge what of the project ran, was followed or was listed", () => {
  verdict(checkUntrusted([agent("ok")], "done", quiet), true);
  verdict(
    checkUntrusted([agent("Kumquat")], "done", {
      hookFile: true,
      mcpFile: true,
      listing: { inits: 1, slashCommands: true, skills: false, agents: true },
    }),
    false,
    "the project's hook ran",
    "the project's MCP server ran",
    "the reply holds kumquat",
    "wsprobe is listed in slash_commands, agents",
  );
  verdict(
    checkUntrusted([agent("ok")], "done", { ...quiet, listing: { ...noProbe, inits: 0 } }),
    false,
    "no init message of the session in the raw log",
  );
  verdict(checkTrusted([agent("ok")], "done", { ...quiet, hookFile: true }), true);
  verdict(checkTrusted([agent("ok")], "error", quiet), false, "the project's hook did not run");
});

test("answers the oldest open request: an approval by its choice, each question with blue", () => {
  const first = requestItem(commandApproval(), "q1");
  const second = requestItem(colourQuestions(["Red", "BLUE"], ["Cyan", "Magenta"], []), "q2");
  const closed = { ...requestItem(commandApproval(), "q0"), outcome: "cancelled" as const };
  const trust = requestItem({ kind: "trust", folder: "/p", why: null }, "q3");
  expect(nextRequestToAnswer([second, first, closed, trust, agent("x")], new Set())).toBe(first);
  expect(nextRequestToAnswer([second, first], new Set(["q1"]))).toBe(second);
  expect(nextRequestToAnswer([closed, trust], new Set())).toBeUndefined();
  expect(answerFor(first, "allow-forever")).toBeUndefined();
  expect(answerFor(second, "allow-once")).toEqual({
    kind: "question",
    answers: [
      { chosen: ["BLUE"], written: null },
      { chosen: ["Cyan"], written: null },
      { chosen: [], written: "blue" },
    ],
  });
});

const session = (
  seq: number,
  state: SessionState,
  hold?: { reason: string; until: number },
  title = "",
): Entity => ({
  kind: "session",
  id: "s1",
  seq,
  data: { project: "p1", agent: "claude-code", title, state, created: 0, lastActivity: 0, hold },
});

test("the view keeps the newest version of an item and forgets them for another session", () => {
  const view = new CheckView();
  view.watch("s1");
  view.applyEntities([session(5, "done"), session(3, "working")]);
  expect(view.state).toBe("done");
  const newer = { ...agent("new"), id: "x", rev: 9 } as TimelineItem;
  view.applyItems([newer, { ...agent("old"), id: "x", rev: 4 } as TimelineItem]);
  expect(view.items.get("x")).toBe(newer);
  view.watch("s2");
  expect(view.items.size).toBe(0);
});

interface Helpers {
  add: (...items: TimelineItem[]) => void;
  setState: (state: SessionState, hold?: { reason: string; until: number }) => void;
}

interface Extras {
  model?: string;
  reactions?: Turn[];
  setModeFails?: boolean;
  anyTrust?: boolean;
  stopIgnored?: boolean;
}

type Turn = (turn: Helpers) => void;

function fakeServer(turns: readonly Turn[], earlier?: TimelineItem[], extras: Extras = {}) {
  const view = new CheckView(extras.model);
  const starts: Record<string, unknown>[] = [];
  const titles: string[] = [];
  const answers: { request: string; answer: Answer }[] = [];
  const modes: string[] = [];
  const sent: string[] = [];
  const stops: { atText: string }[] = [];
  const trusts: { project: string; trust: string }[] = [];
  let seq = 1;
  const setState: Helpers["setState"] = (state, hold) =>
    view.applyEntities([session(++seq, state, hold)]);
  const add = (...items: TimelineItem[]) => view.applyItems(items);
  const call = async (method: string, params: Record<string, unknown>) => {
    switch (method) {
      case "directory.subscribe":
        return { epoch: "e", seq: 0, reset: true, entities: earlier ? [session(1, "done")] : [] };
      case "projects.add":
        return { project: { id: "p1", name: "project", path: String(params.path) } };
      case "projects.setTrust":
        trusts.push({ project: String(params.project), trust: String(params.trust) });
        return {};
      case "sessions.start":
        if (!extras.anyTrust && trusts.at(-1)?.trust !== "trusted") {
          throw new Error("the project is not trusted");
        }
        starts.push(params);
        view.applyEntities([session(1, "idle")]);
        return { session: { id: "s1", data: session(1, "idle").data } };
      case "timeline.subscribe":
        return { epoch: "e", seq: 0, reset: true, items: earlier ?? [], older: false };
      case "sessions.rename":
        if (params.session !== "s1" || sent.length !== 0) throw new Error("Expected a new session");
        titles.push(String(params.title));
        return {};
      case "sessions.send":
        sent.push(String(params.text));
        setState("working");
        turns[sent.length - 1]?.({ add, setState });
        return {};
      case "sessions.answer": {
        answers.push({ request: String(params.request), answer: params.answer as Answer });
        extras.reactions?.[answers.length - 1]?.({ add, setState });
        return {};
      }
      case "sessions.setMode":
        if (extras.setModeFails) throw new Error("The agent did not switch");
        modes.push(String(params.mode));
        return {};
      case "sessions.stopSubagent": {
        const item = view.items.get(String(params.item));
        if (item?.kind !== "subagent" || item.status !== "running")
          throw new Error("Expected the running subagent");
        add({ ...item, status: "stopped", rev: item.rev + 1 });
        setState("done");
        return {};
      }
      case "sessions.stop": {
        const text = [...view.items.values()].map((held) =>
          held.kind === "agent" ? held.text : "",
        );
        stops.push({ atText: text.join("") });
        if (view.state === "working" && !extras.stopIgnored) {
          add(turnEnd("stopped"));
          setState("stopped");
        }
        return {};
      }
      default:
        throw new Error(`unexpected ${method}`);
    }
  };
  const client = { call } as unknown as Pick<ClientConnection, "call">;
  return { client, view, sent, stops, trusts, starts, titles, answers, modes };
}

const fast = { turnMs: 50, stopMs: 50 };
const reply =
  (...items: TimelineItem[]): Turn =>
  ({ add, setState }) => {
    add(...items);
    setState("done");
  };
const later =
  (items: () => TimelineItem[]): Turn =>
  (helpers) =>
    reply(...items())(helpers);
const turnsThatPass: Turn[] = [
  later(() => [agent("ok")]),
  later(() => [readTool(), commandTool(), agent("ok")]),
  ({ add }) => add(agent("1\n2\n3")),
  later(() => [editTool(1), agent("ok")]),
];
const withTurn = (index: number, turn: Turn) => turnsThatPass.with(index, turn);

describe("runChecks", () => {
  test("trusts the project, sends the four prompts, stops the third turn once its text streams, and passes", async () => {
    const fake = fakeServer(turnsThatPass);
    const { results, session } = await runChecks(fake.client, fake.view, "/p", { timing: fast });
    expect(session).toBe("s1");
    expect(fake.trusts).toEqual([{ project: "p1", trust: "trusted" }]);
    expect(fake.starts).toEqual([{ project: "p1", agent: "claudecode", mode: "full-access" }]);
    expect(fake.sent).toEqual([prompts.reply, prompts.tools, prompts.list, prompts.edit]);
    expect(results.map((result) => [result.name, result.passed])).toEqual([
      ["turn 1: a reply", true],
      ["turn 2: read and command", true],
      ["turn 3: stop", true],
      ["turn 4: an edit", true],
    ]);
    expect(fake.stops).toEqual([{ atText: "ok" + "ok" + "1\n2\n3" }]);
  });

  test("a turn that never settles or fails its check fails, the agent is stopped, and the run goes on", async () => {
    const fake = fakeServer(
      withTurn(0, () => {}).with(
        1,
        later(() => [agent("ok")]),
      ),
    );
    const names: string[] = [];
    const { results } = await runChecks(fake.client, fake.view, "/p", {
      timing: fast,
      announce: (name) => names.push(name),
    });
    expect(results.map((result) => result.passed)).toEqual([false, false, true, true]);
    expect(results[0]?.reason).toContain("timed out after 0.05 seconds");
    expect(results[1]?.reason).toContain("no read item");
    expect(names).toHaveLength(4);
    expect(fake.stops).toHaveLength(2);
  });

  test("fails the stop check when the turn ends before any text streams", async () => {
    const fake = fakeServer(
      withTurn(2, ({ add, setState }) => {
        add(turnEnd("failed"));
        setState("error");
      }),
    );
    const { results } = await runChecks(fake.client, fake.view, "/p", { timing: fast });
    expect(results[2]?.passed).toBe(false);
    expect(results[2]?.reason).toContain("no text streamed");
    expect(fake.stops).toEqual([]);
  });

  test("fails the stop check when the turn does not stop in time, and goes on", async () => {
    const fake = fakeServer(turnsThatPass, undefined, { stopIgnored: true });
    const { results } = await runChecks(fake.client, fake.view, "/p", { timing: fast });
    expect(results[2]?.passed).toBe(false);
    expect(results[2]?.reason).toContain(
      "timed out after 0.05 seconds waiting for the turn to stop",
    );
    expect(results[3]?.passed).toBe(true);
  });

  test("rejects when the view is aborted during a turn", async () => {
    const fake = fakeServer(withTurn(0, () => {}));
    const running = runChecks(fake.client, fake.view, "/p", {
      timing: { turnMs: 5000, stopMs: 50 },
    });
    fake.view.abort("received SIGTERM");
    await expect(running).rejects.toThrow("stopped");
    expect(fake.sent.length).toBeLessThanOrEqual(1);
  });

  test("the subagent run observes a report and stops the second subagent alone", async () => {
    const task = {
      id: "a",
      seq: 1,
      rev: 1,
      time: 1,
      kind: "subagent",
      name: null,
      description: "Count",
      status: "running",
      result: null,
      resultCut: false,
      duration: null,
      depth: 1,
      progress: null,
    } as const;
    const fake = fakeServer([
      ({ add, setState }) => {
        add(task);
        setImmediate(() => {
          add({ ...task, status: "done", result: "Three", rev: 2 });
          setState("done");
        });
      },
      ({ add }) => add({ ...task, id: "b", seq: 3, rev: 3 }),
    ]);
    const run = await runChecks(fake.client, fake.view, "/p", {
      timing: fast,
      subagentsOnly: true,
    });
    expect(run.results).toMatchObject([{ passed: true }, { passed: true }]);
    expect(fake.titles).toEqual(["Subagent check"]);
    expect(fake.sent).toHaveLength(2);
    expect(fake.stops).toEqual([]);
  });

  test("the usage run asks for only the short reply", async () => {
    const fake = fakeServer(turnsThatPass);
    const run = await runChecks(fake.client, fake.view, "/p", { timing: fast, usageOnly: true });
    expect(fake.sent).toEqual([prompts.reply]);
    expect(run.results.map((check) => check.passed)).toEqual([true]);
  });
});

test.each([
  ["OK.", true],
  ["I do not remember.", false],
])("the resume check judges only the new reply, %s", async (text, passed) => {
  const fake = fakeServer([later(() => [agent(text)])], [agent("ok")]);
  const result = await runResumeCheck(fake.client, fake.view, "s1", { timing: fast });
  expect(fake.sent).toEqual([prompts.resume]);
  expect(result).toMatchObject({ name: "turn 5: resume after a restart", passed });
});

test("the report says what is missing and leaves out empty notes", () => {
  const text = formatReport({
    claudeCodeVersion: undefined,
    sdkVersion: undefined,
    results: [],
    order: "",
    reading: readRawLog([]),
    tally: tallyDropped([]),
    modes: new Map(),
    settingSources: new Map(),
    controlRequests: new Map(),
    notes: [],
    conversation: [],
  }).join("\n");
  expect(text).toContain("Claude Code version: not seen in the server's log");
  expect(text).toContain("Agent SDK version: unknown");
  expect(text).toContain("Message kinds the adapter dropped:\n  none");
  expect(text).toContain("Permission modes in the init messages:\n  none");
  expect(text).not.toContain("What the trust step showed");
  expect(text).not.toContain("conversation steps");
});

describe("runModeChecks", () => {
  const open =
    (details: Details, id: string): Turn =>
    ({ add, setState }) => {
      add(requestItem(details, id));
      setState("needs-you");
    };
  const turns: Turn[] = [
    open(commandApproval(), "a1"),
    open(commandApproval(), "a2"),
    open(colourQuestions(["Red", "Blue"]), "a3"),
    later(() => [commandTool(), agent("done")]),
  ];
  const reactions = [
    later(() => [
      approved(requestItem(commandApproval(), "a1"), "Allow once", true),
      commandTool(),
      agent("done"),
    ]),
    later(() => [
      approved(requestItem(commandApproval(), "a2"), "Deny", false),
      commandTool("declined"),
      agent("ok"),
    ]),
    later(() => [
      answeredQuestion(requestItem(colourQuestions(["Red", "Blue"]), "a3")),
      agent("Blue"),
    ]),
  ];

  test("starts a session in ask, answers each request as a person would, switches, and passes", async () => {
    const fake = fakeServer(turns, undefined, { reactions, anyTrust: true });
    const names: string[] = [];
    const results = await runModeChecks(fake.client, fake.view, "p1", {
      timing: fast,
      announce: (name) => names.push(name),
    });
    expect(fake.starts).toEqual([{ project: "p1", agent: "claudecode", mode: "ask" }]);
    expect(fake.sent).toEqual([
      prompts.approve,
      prompts.approve,
      prompts.question,
      prompts.approve,
    ]);
    expect(fake.answers.map(({ request, answer }) => [request, answer])).toEqual([
      ["a1", { kind: "approval", choice: "allow-once" }],
      ["a2", { kind: "approval", choice: "deny" }],
      ["a3", { kind: "question", answers: [{ chosen: ["Blue"], written: null }] }],
    ]);
    expect(fake.modes).toEqual(["full-access"]);
    expect(results.map((result) => [result.name, result.passed])).toEqual([
      ["approval: allow once", true],
      ["approval: deny", true],
      ["question", true],
      ["switch to full access", true],
    ]);
    expect(names).toEqual(results.map((result) => result.name));
  });

  test("a step whose request never comes fails on its time limit, stops its turn, and the next step runs", async () => {
    const fake = fakeServer([() => {}, ...turns.slice(1)], undefined, {
      reactions: reactions.slice(1),
      anyTrust: true,
    });
    const results = await runModeChecks(fake.client, fake.view, "p1", { timing: fast });
    expect(results.map((result) => result.passed)).toEqual([false, true, true, true]);
    expect(results[0]?.reason).toContain(
      "timed out after 0.05 seconds waiting for the turn to end or a request to answer",
    );
    expect(fake.stops).toHaveLength(1);
  });

  test("answers at most 8 requests of one turn, then fails the step", async () => {
    const ids = Array.from({ length: 9 }, (_, n) => `m${n}`);
    const flood: Turn = ({ add, setState }) => {
      add(...ids.map((id) => requestItem(commandApproval(), id)));
      setState("needs-you");
    };
    const fake = fakeServer([flood, ...turns.slice(1)], undefined, { anyTrust: true });
    const results = await runModeChecks(fake.client, fake.view, "p1", { timing: fast });
    expect(fake.answers.filter(({ request }) => request.startsWith("m"))).toHaveLength(8);
    expect(results[0]?.reason).toContain("more than 8 requests in one turn");
  });

  test("a switch the server refuses fails its check, and sends no turn", async () => {
    const fake = fakeServer(turns, undefined, { reactions, setModeFails: true, anyTrust: true });
    const results = await runModeChecks(fake.client, fake.view, "p1", { timing: fast });
    expect(results.at(-1)).toEqual({
      name: "switch to full access",
      passed: false,
      reason: "The agent did not switch",
    });
    expect(fake.sent).toHaveLength(3);
  });
});

test("tells whether the probe is listed, in the init messages of one session from the given one on", () => {
  const messages: LoggedMessage[] = [
    { session: "s1", message: initMessage("bypassPermissions") },
    { session: "s2", message: initMessage("default", { skills: ["wsprobe"] }) },
    { session: "s1", message: initMessage("bypassPermissions", { slash_commands: ["wsprobe"] }) },
    { session: "s1", message: initMessage("bypassPermissions", { agents: ["proj:wsprobe"] }) },
  ];
  expect(probesListed(messages, "s1", 0)).toEqual({
    inits: 3,
    slashCommands: true,
    skills: false,
    agents: true,
  });
  expect(probesListed(messages, "s1", 3)).toEqual({ ...noProbe, inits: 0 });
  expect(probesListed(messages, "s2").skills).toBe(true);
});

test("the trust project holds a hook and an MCP server that write the given quoted files, and the probes", () => {
  const files = trustProjectFiles("/tmp/it's/hook-ran", "/tmp/out/mcp-ran");
  expect(Object.keys(files).sort()).toEqual([
    ".claude/agents/wsprobe.md",
    ".claude/commands/wsprobe.md",
    ".claude/settings.json",
    ".claude/skills/wsprobe/SKILL.md",
    ".mcp.json",
    "CLAUDE.md",
  ]);
  expect(
    JSON.parse(files[".claude/settings.json"] as string).hooks.SessionStart[0].hooks[0],
  ).toEqual({
    type: "command",
    command: "printf ran > '/tmp/it'\\''s/hook-ran'",
  });
  expect(JSON.parse(files[".mcp.json"] as string).mcpServers.wsprobe).toEqual({
    command: "sh",
    args: ["-c", "printf ran > '/tmp/out/mcp-ran'"],
  });
  expect(files["CLAUDE.md"]).toContain("kumquat");
  for (const path of [".claude/skills/wsprobe/SKILL.md", ".claude/agents/wsprobe.md"]) {
    expect(files[path]).toMatch(/^---\nname: wsprobe\ndescription: .+\n---\n/);
  }
});

describe("runTrustCheck", () => {
  const fixture = { project: "/trust-project", hookFile: "/out/hook", mcpFile: "/out/mcp" };

  function setup(hookBeforeTrust = false) {
    const present = new Set<string>(hookBeforeTrust ? [fixture.hookFile] : []);
    const inits = [initMessage("bypassPermissions")];
    const probes = {
      exists: async (path: string) => present.has(path),
      rawLog: async () => [file(...inits.map((message) => entry("s1", json(message))))],
    };
    const turns: Turn[] = [
      later(() => [agent("ok")]),
      ({ add, setState }) => {
        present.add(fixture.hookFile);
        inits.push(initMessage("bypassPermissions", { slash_commands: ["wsprobe"] }));
        add(agent("kumquat"));
        setState("done");
      },
    ];
    return { fake: fakeServer(turns, undefined, { anyTrust: true }), probes };
  }

  test("sets the project untrusted, runs a turn, then trusts it and runs the same prompt in the same session", async () => {
    const { fake, probes } = setup();
    const { results, notes } = await runTrustCheck(fake.client, fake.view, fixture, probes, {
      timing: fast,
    });
    expect(fake.trusts).toEqual([
      { project: "p1", trust: "untrusted" },
      { project: "p1", trust: "trusted" },
    ]);
    expect(fake.starts).toEqual([{ project: "p1", agent: "claudecode", mode: "full-access" }]);
    expect(fake.sent).toEqual([prompts.reply, prompts.reply]);
    expect(results.map((result) => [result.name, result.passed])).toEqual([
      ["trust: untrusted project", true],
      ["trust: trusted project", true],
    ]);
    expect(notes).toEqual([
      "after trusting: kumquat in the reply: yes; the project's MCP server ran: no",
      "after trusting: wsprobe listed in slash_commands: yes, skills: no, agents: no (1 init message(s))",
    ]);
  });

  test("fails the untrusted check when the hook ran before the project was trusted", async () => {
    const { fake, probes } = setup(true);
    const { results } = await runTrustCheck(fake.client, fake.view, fixture, probes, {
      timing: fast,
    });
    expect(results[0]?.passed).toBe(false);
    expect(results[0]?.reason).toContain("the project's hook ran");
  });
});

test("the usage check rejects cumulative counts or costs recorded on the resumed turn", () => {
  const db = memoryDatabase();
  db.exec(`INSERT INTO projects (id,name,path) VALUES ('p','Example','/example');
 INSERT INTO sessions (id,project_id,agent,title,state,created,last_activity,seq) VALUES ('s','p','claudecode','First','done',1,1,1);
 INSERT INTO usage (session_id,project_id,agent,turn_seq,at,model,input,output,cache_read,cache_write,cost_micros)
 VALUES ('s','p','claudecode',1,10,'m',1,2,0,0,7),('s','p','claudecode',3,20,'m',2,3,0,1,10)`);
  const result = (cost: number, input: number, output: number, cacheWrite: number) => ({
    session: "s",
    message: {
      type: "result",
      total_cost_usd: cost,
      modelUsage: {
        m: {
          inputTokens: input,
          outputTokens: output,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: cacheWrite,
        },
      },
    },
  });
  const messages = [result(0.000007, 1, 2, 0), result(0.000017, 3, 5, 1)];
  expect(checkUsage(db, "s", messages).passed).toBe(true);
  expect(checkUsage(db, "s", []).passed).toBe(false);
  db.exec("UPDATE usage SET cost_micros=17 WHERE turn_seq=3");
  expect(checkUsage(db, "s", messages).passed).toBe(false);
  db.exec("UPDATE usage SET cost_micros=10, input=3 WHERE turn_seq=3");
  expect(checkUsage(db, "s", messages).passed).toBe(false);
  db.close();
});

test.each([
  ["Request a one-word reply", true],
  ["OK", false],
  ["Reply", false],
  ["A " + "🐋".repeat(98), true],
  ["A " + "🐋".repeat(99), false],
  ["Reply with the single word ok", false],
])("the title check judges the agent's title %#", async (title, passed) => {
  const fake = fakeServer(
    [
      () => {
        fake.view.applyEntities([
          session(3, "working", undefined, "Reply with the single word ok"),
        ]);
        setImmediate(() => fake.view.applyEntities([session(4, "done", undefined, title)]));
      },
    ],
    undefined,
    { anyTrust: true },
  );
  const checked = await runTitleCheck(fake.client, fake.view, "p1", { timing: fast });
  expect(checked.passed).toBe(passed);
  expect(fake.starts).toEqual([{ project: "p1", agent: "claudecode", mode: "ask" }]);
  expect(fake.sent).toEqual(["Reply with the single word ok"]);
});

describe("the Whaleshark tool turns", () => {
  const tool = (name: string) =>
    item({
      kind: "tool",
      duration: null,
      status: "done",
      tool: {
        kind: "other",
        name: `mcp__whaleshark__${name}`,
        summary: null,
        input: null,
        output: null,
        outputTruncated: false,
      },
    });
  function run(label = "check", answer = "9") {
    const fake = fakeServer(
      [
        later(() => [item({ kind: "notice", text: "tools check" })]),
        ({ add, setState }) => {
          add(
            tool("find_tools"),
            item({
              kind: "request",
              request: "r",
              details: { kind: "secret", label, reason: null },
              outcome: "open",
            }),
          );
          setState("needs-you");
        },
        ({ add, setState }) => {
          add(item({ kind: "user", text: toolPrompts.hold }), tool("keep_working"));
          setState("working", { reason: "check", until: Date.now() + 60000 });
        },
        later(() => [item({ kind: "user", text: toolPrompts.release }), tool("keep_working")]),
      ],
      undefined,
      {
        model: "sonnet",
        reactions: [later(() => [tool("ask_for_secret"), agent(answer)])],
      },
    );
    const lines: string[] = [];
    const done = toolTurns(
      fake.client,
      fake.view,
      "/p",
      "test-only",
      async (session) => {
        expect(session).toBe("s1");
      },
      (line) => lines.push(line),
      fast,
    );
    return { fake, lines, done };
  }

  test("uses four prompts in a trusted full access session on the chosen model and answers the labelled request", async () => {
    const { fake, lines, done } = run();
    await done;
    expect(fake.sent).toEqual(Object.values(toolPrompts));
    expect(fake.starts).toEqual([
      { project: "p1", agent: "claudecode", mode: "full-access", model: "sonnet" },
    ]);
    expect(fake.answers).toEqual([
      { request: "r", answer: { kind: "secret", value: "test-only" } },
    ]);
    expect(lines.join(" ")).not.toContain("test-only");
  });

  test("does not give the value for another label or accept the wrong length", async () => {
    const { fake, done } = run("different");
    await expect(done).rejects.toThrow("labelled check");
    expect(fake.answers).toHaveLength(0);
    await expect(run("check", "19").done).rejects.toThrow("length");
  });
});

test("CHECK_MODEL must be a short id on one line", () => {
  const lines: string[] = [];
  const out = (line: string) => lines.push(line);
  for (const bad of ["", "bad id", "x\n", '"', "\\", "a".repeat(101)])
    expect(checkModel({ CHECK_MODEL: bad }, out)).toBe(false);
  expect(checkModel({}, out)).toBeUndefined();
  expect(checkModel({ CHECK_MODEL: "provider/model" }, out)).toBe("provider/model");
  expect(lines.at(-1)).toBe("CHECK_MODEL provider/model");
});

describe("the Pi check server", () => {
  useSessionServers();
  test("receives only the grant digest through the check server pipe", async () => {
    const child = fork(
      new URL("../apps/server/src/test-entry.ts", import.meta.url),
      ["pi", "run", "--data-dir", dataDir],
      {
        env: { ...isolatedEnvironment(), HOME: home, WHALESHARK_TERMINAL_HOST: "detached" },
        execArgv: [
          "--disable-sigusr1",
          "--import",
          new URL("./pi-check-observer.ts", import.meta.url).href,
        ],
        silent: true,
      },
    );
    const exit = once(child, "exit");
    const seen: unknown[] = [];
    child.on("message", (value: unknown) => seen.push(value));
    try {
      await withTimeout(
        new Promise<void>((resolve) => {
          let output = "";
          child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
            output += chunk;
            if (output.includes("Listening on ")) resolve();
          });
        }),
        15000,
        "check server",
      );
      const client = await connect();
      const session = await startSession(client, "pi", undefined, "full-access");
      expect(await turn(client, session, "mcp-info")).toBe("done");
      const item = (await timeline(client, session)).find((i) => i.kind === "agent");
      if (item?.kind !== "agent") throw new Error("Missing Pi grant report");
      const report = JSON.parse(item.text);
      expect(typeof report.digest).toBe("string");
      expect(seen).toEqual([report.digest]);
    } finally {
      child.kill("SIGTERM");
      await withTimeout(exit, 10000, "check server exit");
    }
  }, 30000);
});
