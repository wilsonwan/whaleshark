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
import { usageReference } from "./opencode-check.ts";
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
  requireModel,
  openSession,
  defaultTiming,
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
  claudeCodeVersionFromLog,
  controlRequestTypes,
  formatReport,
  messageKind,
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
  sdkVersionFrom,
  settingSourcesFromLog,
  summariseOrder,
  tallyDropped,
  trustNotes,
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
const logged = (...messages: Record<string, unknown>[]): LoggedMessage[] =>
  messages.map((message) => ({ session: "s1", message }));

const streamEvent = (event: Record<string, unknown>) => ({ type: "stream_event", event });
const messageStart = streamEvent({ type: "message_start", message: { id: "m1", model: "x" } });
const textStart = streamEvent({
  type: "content_block_start",
  index: 0,
  content_block: { type: "text", text: "" },
});
const textDelta = (text: string) =>
  streamEvent({
    type: "content_block_delta",
    index: 0,
    delta: { type: "text_delta", text },
  });
const blockStop = streamEvent({ type: "content_block_stop", index: 0 });
const assistantText = (text: string) => ({
  type: "assistant",
  message: { id: "m1", model: "x", content: [{ type: "text", text }] },
});
const success = { type: "result", subtype: "success", is_error: false, result: "ok" };

describe("readRawLog", () => {
  test("reads an object as one message and an array as a batch, in order", () => {
    const reading = readRawLog([
      file(
        entry("s1", json({ type: "system", subtype: "init" })),
        entry("s1", json([textStart, textDelta("a")])),
        entry("s2", json(success)),
      ),
    ]);
    expect(reading.messages.map(({ session, message }) => [session, messageKind(message)])).toEqual(
      [
        ["s1", "system:init"],
        ["s1", "stream_event:content_block_start"],
        ["s1", "stream_event:text_delta"],
        ["s2", "result:success"],
      ],
    );
  });

  test("counts stderr lines, cut entries and other entries, and skips them", () => {
    const cutText = entryText(json({ type: "assistant", pad: "x".repeat(70_000) }));
    const reading = readRawLog([
      file(
        entry("s1", "stderr: warning"),
        entry("s1", cutText),
        entry("s1", "a line that Claude Code printed"),
        entry("s1", json("a string")),
        "nonsense",
        entry("s1", json(success)),
      ),
    ]);
    expect(reading).toMatchObject({ stderrLines: 1, cutEntries: 1, otherEntries: 3 });
    expect(reading.messages).toHaveLength(1);
  });

  test("reads the rotated file before the current one", () => {
    const reading = readRawLog([
      file(entry("s1", json({ type: "system", subtype: "init" }))),
      file(entry("s1", json(success))),
    ]);
    expect(reading.messages.map(({ message }) => message.type)).toEqual(["system", "result"]);
  });
});

describe("tallyDropped", () => {
  test("counts what the real mapping reports nothing for, and not what it reports", () => {
    const tally = tallyDropped(
      logged(
        { type: "system", subtype: "init", claude_code_version: "2.1.345" },
        messageStart,
        textStart,
        textDelta("hi"),
        streamEvent({
          type: "content_block_delta",
          index: 0,
          delta: { type: "signature_delta", signature: "s" },
        }),
        blockStop,
        assistantText("hi"),
        success,
      ),
    );
    expect(Object.fromEntries(tally.dropped)).toEqual({
      "system:init": 1,
      "stream_event:message_start": 1,
      "stream_event:signature_delta": 1,
      "stream_event:content_block_stop": 1,
    });
  });

  test("counts an unknown message type, an unknown block and a consumed control message", () => {
    const tally = tallyDropped(
      logged(
        { type: "mystery" },
        { type: "control_response", response: {} },
        { type: "keep_alive" },
        {
          type: "assistant",
          message: { id: "m2", content: [{ type: "text", text: "t" }, { type: "hologram" }] },
        },
      ),
    );
    expect(tally.dropped.get("mystery")).toBe(1);
    expect(tally.control.get("control_response")).toBe(1);
    expect(tally.control.get("keep_alive")).toBe(1);
    expect(tally.dropped.has("control_response")).toBe(false);
    expect(Object.fromEntries(tally.blocks)).toEqual({ hologram: 1 });
    expect([...tally.unreadable.keys()].sort()).toEqual([
      "a message of an unknown type",
      "an assistant message block of an unknown type",
    ]);
  });

  test("reports what the adapter could not read, by reason", () => {
    const tally = tallyDropped(logged({ type: "stream_event", event: "wrong" }));
    expect([...tally.unreadable.values()]).toEqual([1]);
    expect(tally.dropped.get("stream_event:(no type)")).toBe(1);
  });

  test("keeps one mapping for each session", () => {
    const tally = tallyDropped([
      { session: "a", message: messageStart },
      { session: "a", message: textStart },
      { session: "b", message: textStart },
    ]);
    expect(tally.unreadable.size).toBe(1);
  });
});

describe("summariseOrder", () => {
  test("writes the first turn's messages in order, with runs counted", () => {
    const order = summariseOrder(
      logged(
        messageStart,
        textStart,
        textDelta("a"),
        textDelta("b"),
        textDelta("c"),
        blockStop,
        assistantText("abc"),
        streamEvent({ type: "message_delta" }),
        streamEvent({ type: "message_stop" }),
        success,
        { type: "system", subtype: "init" },
      ),
    );
    expect(order).toBe(
      "message_start, content_block_start:text, content_block_delta:text_delta×3, " +
        "content_block_stop, assistant:text, message_delta, message_stop, result:success",
    );
  });

  test("leaves out control messages and other sessions", () => {
    const order = summariseOrder([
      { session: "a", message: { type: "control_response" } },
      { session: "a", message: messageStart },
      { session: "b", message: textStart },
      { session: "a", message: success },
    ]);
    expect(order).toBe("message_start, result:success");
  });

  test("names the block types of a complete message", () => {
    const order = summariseOrder(
      logged({
        type: "assistant",
        message: { content: [{ type: "thinking" }, { type: "tool_use" }] },
      }),
    );
    expect(order).toBe("assistant:thinking+tool_use");
  });

  test("says so when the log holds no message", () => {
    expect(summariseOrder([])).toBe("(no messages in the raw log)");
  });
});

describe("the server's log", () => {
  test("reads the version from the start line", () => {
    expect(
      claudeCodeVersionFromLog("Starting Claude Code 2.1.345 at /bin/claude for session x"),
    ).toBe("2.1.345");
    expect(claudeCodeVersionFromLog("Starting something else")).toBeUndefined();
    expect(claudeCodeVersionFromLog("Starting Claude Code 2.1.345")).toBeUndefined();
  });

  test("notes that the server listens and the version, across chunks", () => {
    const log = new ServerLog();
    log.push("Listening on /tmp/");
    expect(log.listening).toBe(false);
    log.push("x\nStarting Claude Code 2.1.9 at /c for session s\n");
    expect(log.listening).toBe(true);
    expect(log.claudeCodeVersion).toBe("2.1.9");
  });

  test("keeps only the last lines, each cut", () => {
    const log = new ServerLog();
    log.push(`${Array.from({ length: 100 }, (_, n) => `line ${n}`).join("\n")}\n`);
    log.push(`${"y".repeat(5000)}\n`);
    const tail = log.tail();
    expect(tail.length).toBeLessThanOrEqual(40);
    expect(tail.at(-1)?.length).toBeLessThanOrEqual(500);
    expect(tail.includes("line 0")).toBe(false);
  });
});

test("reads the SDK's version from its package.json", () => {
  expect(sdkVersionFrom('{"name":"x","version":"0.3.339"}')).toBe("0.3.339");
  expect(sdkVersionFrom("not json")).toBeUndefined();
  expect(sdkVersionFrom('{"version":3}')).toBeUndefined();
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

describe("the checks of each turn", () => {
  test("a reply passes with text and the state done", () => {
    expect(checkReply([agent("ok")], "done").passed).toBe(true);
  });

  test("a reply fails without text, naming the failed turn's error", () => {
    const result = checkReply([turnEnd("failed")], "error");
    expect(result.passed).toBe(false);
    expect(result.reason).toContain("no agent item with text");
    expect(result.reason).toContain("the state was error; the turn failed: Not logged in");
    expect(result.reason).not.toContain("Please run");
  });

  test("a reply fails when the state is not done", () => {
    expect(checkReply([agent("ok")], "working").passed).toBe(false);
  });

  test("a resume passes when an agent item holds the word ok, in any case and with punctuation", () => {
    expect(checkResume([agent("ok")], "done").passed).toBe(true);
    expect(checkResume([agent("OK.")], "done").passed).toBe(true);
  });

  test("a resume fails with no agent item, or with okay, which is not the word ok", () => {
    expect(checkResume([], "done").reason).toContain("no agent item holding the word ok");
    expect(checkResume([agent("okay")], "done").passed).toBe(false);
    expect(checkResume([readTool(), agent("Hello")], "done").passed).toBe(false);
  });

  test("a resume fails when the state is not done, naming the failed turn's error", () => {
    expect(checkResume([agent("ok")], "working").passed).toBe(false);
    const result = checkResume([turnEnd("failed")], "error");
    expect(result.reason).toContain("the turn failed: Not logged in");
  });

  test("tools pass with a done read and a done command", () => {
    expect(checkTools([readTool(), commandTool(), agent("ok")], "done").passed).toBe(true);
  });

  test("tools fail for a missing command and a read that is still running", () => {
    const result = checkTools([readTool("running")], "done");
    expect(result.reason).toContain("the read item is running, not done");
    expect(result.reason).toContain("no command item");
  });

  test("a stop passes with a stopped turn end and the state stopped", () => {
    const result = checkStop([agent("1"), turnEnd("stopped")], "stopped", true, 1500);
    expect(result).toMatchObject({ passed: true });
    expect(result.reason).toContain("1.5 s");
  });

  test("a stop fails without a stopped turn end, without streamed text, or in another state", () => {
    expect(checkStop([agent("1")], "stopped", true, 100).reason).toContain("no turn end");
    expect(checkStop([turnEnd("stopped")], "stopped", false, undefined).reason).toContain(
      "no text streamed",
    );
    expect(checkStop([turnEnd("stopped")], "done", true, 100).passed).toBe(false);
  });

  test("an edit needs an edit item with a hunk", () => {
    expect(checkEdit([editTool(1)], "done").passed).toBe(true);
    expect(checkEdit([editTool(0)], "done").reason).toContain("no hunk");
    expect(checkEdit([agent("ok")], "done").reason).toContain("no edit item");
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
  data: {
    project: "p1",
    agent: "claude-code",
    title,
    state,
    created: 0,
    lastActivity: 0,
    hold,
  },
});

describe("CheckView", () => {
  test("keeps the newest version of an item and of the session", () => {
    const view = new CheckView();
    view.watch("s1");
    view.applyEntities([session(5, "done"), session(3, "working")]);
    expect(view.state).toBe("done");
    const newer = { ...agent("new"), id: "x", rev: 9 } as TimelineItem;
    const older = { ...agent("old"), id: "x", rev: 4 } as TimelineItem;
    view.applyItems([newer, older]);
    expect(view.items.get("x")).toBe(newer);
  });

  test("a wait resolves when a later change meets its condition", async () => {
    const view = new CheckView();
    view.watch("s1");
    const waiting = view.waitFor("done", 5000, () => view.state === "done");
    view.applyEntities([session(1, "working")]);
    view.applyEntities([session(2, "done")]);
    await waiting;
  });

  test("a wait rejects on its time limit and on an abort", async () => {
    const view = new CheckView();
    await expect(view.waitFor("never", 5, () => false)).rejects.toThrow(
      "timed out after 0.005 seconds waiting for never",
    );
    const waiting = view.waitFor("never", 5000, () => false);
    view.abort("received SIGINT");
    await expect(waiting).rejects.toThrow("stopped: received SIGINT");
    await expect(view.waitFor("anything", 5000, () => true)).rejects.toThrow("stopped");
  });

  test("forgets the items of the session it watched before when it watches another", () => {
    const view = new CheckView();
    view.watch("s1");
    view.applyItems([agent("a")]);
    view.watch("s1");
    expect(view.items.size).toBe(1);
    view.watch("s2");
    expect(view.items.size).toBe(0);
    expect(view.highestSeq).toBe(0);
  });

  test("lists the items added after a seq, oldest first", () => {
    const view = new CheckView();
    const first = agent("a");
    const second = agent("b");
    view.applyItems([second, first]);
    expect(view.itemsAfter(first.seq).map((held) => held.id)).toEqual([second.id]);
    expect(view.highestSeq).toBe(second.seq);
  });
});

interface Fake {
  client: Pick<ClientConnection, "call">;
  view: CheckView;
  sent: string[];
  stops: { atText: string }[];
  trusts: { project: string; trust: string }[];
  starts: Record<string, unknown>[];
  titles: string[];
  answers: { request: string; answer: Answer }[];
  modes: string[];
}

interface Helpers {
  add: (...items: TimelineItem[]) => void;
  setState: (state: SessionState, hold?: { reason: string; until: number }) => void;
}

interface Extras {
  model?: string;
  reactions?: ((params: { request: string; answer: Answer }, helpers: Helpers) => void)[];
  setModeFails?: boolean;
  anyTrust?: boolean;
}

type Turn = (turn: Helpers) => void;

interface Earlier {
  state: SessionState;
  items: TimelineItem[];
}

function fakeServer(turns: readonly Turn[], earlier?: Earlier, extras: Extras = {}): Fake {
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
      case "agents.models":
        return { models: [{ id: "provider/model" }] };
      case "directory.subscribe":
        return {
          epoch: "e",
          seq: 0,
          reset: true,
          entities: earlier ? [session(1, earlier.state)] : [],
        };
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
        return { epoch: "e", seq: 0, reset: true, items: earlier?.items ?? [], older: false };
      case "sessions.rename":
        if (params.session !== "s1" || sent.length !== 0) throw new Error("Expected a new session");
        titles.push(String(params.title));
        return {};
      case "sessions.send": {
        sent.push(String(params.text));
        setState("working");
        turns[sent.length - 1]?.({ add, setState });
        return {};
      }
      case "sessions.answer": {
        const given = { request: String(params.request), answer: params.answer as Answer };
        answers.push(given);
        extras.reactions?.[answers.length - 1]?.(given, { add, setState });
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
        if (view.state === "working") {
          add(turnEnd("stopped"));
          setState("stopped");
        }
        return {};
      }
      default:
        throw new Error(`unexpected ${method}`);
    }
  };
  return {
    client: { call } as unknown as Pick<ClientConnection, "call">,
    view,
    sent,
    stops,
    trusts,
    starts,
    titles,
    answers,
    modes,
  };
}

const fast = { turnMs: 50, stopMs: 50 };
const turnsThatPass: Turn[] = [
  ({ add, setState }) => {
    add(agent("ok"));
    setState("done");
  },
  ({ add, setState }) => {
    add(readTool(), commandTool(), agent("ok"));
    setState("done");
  },
  ({ add }) => add(agent("1\n2\n3")),
  ({ add, setState }) => {
    add(editTool(1), agent("ok"));
    setState("done");
  },
];

describe("runChecks", () => {
  test("sends the four prompts, stops the third turn once its text streams, and passes", async () => {
    const fake = fakeServer(turnsThatPass);
    const { results, session } = await runChecks(fake.client, fake.view, "/p", { timing: fast });
    expect(session).toBe("s1");
    expect(fake.sent).toEqual([prompts.reply, prompts.tools, prompts.list, prompts.edit]);
    expect(results.map((result) => [result.name, result.passed])).toEqual([
      ["turn 1: a reply", true],
      ["turn 2: read and command", true],
      ["turn 3: stop", true],
      ["turn 4: an edit", true],
    ]);
    expect(fake.stops).toEqual([{ atText: "ok" + "ok" + "1\n2\n3" }]);
  });

  test("trusts its project before it starts the session", async () => {
    const fake = fakeServer(turnsThatPass);
    await runChecks(fake.client, fake.view, "/p", { timing: fast });
    expect(fake.trusts).toEqual([{ project: "p1", trust: "trusted" }]);
    expect(fake.starts).toEqual([{ project: "p1", agent: "claudecode", mode: "full-access" }]);
  });

  test("goes on after a failed check, and reports the failure", async () => {
    const turns = [...turnsThatPass];
    turns[1] = ({ add, setState }) => {
      add(agent("ok"));
      setState("done");
    };
    const fake = fakeServer(turns);
    const names: string[] = [];
    const { results } = await runChecks(fake.client, fake.view, "/p", {
      timing: fast,
      announce: (name) => names.push(name),
    });
    expect(results.map((result) => result.passed)).toEqual([true, false, true, true]);
    expect(results[1]?.reason).toContain("no read item");
    expect(names).toHaveLength(4);
  });

  test("fails a turn that never settles, asks the agent to stop, and goes on", async () => {
    const turns = [...turnsThatPass];
    turns[0] = () => {};
    const fake = fakeServer(turns);
    const { results } = await runChecks(fake.client, fake.view, "/p", { timing: fast });
    expect(results[0]).toMatchObject({ passed: false });
    expect(results[0]?.reason).toContain("timed out after 0.05 seconds");
    expect(fake.sent).toHaveLength(4);
    expect(fake.stops).toHaveLength(2);
  });

  test("fails the stop check when the turn ends before any text streams", async () => {
    const turns = [...turnsThatPass];
    turns[2] = ({ add, setState }) => {
      add(turnEnd("failed"));
      setState("error");
    };
    const fake = fakeServer(turns);
    const { results } = await runChecks(fake.client, fake.view, "/p", { timing: fast });
    expect(results[2]?.passed).toBe(false);
    expect(results[2]?.reason).toContain("no text streamed");
    expect(fake.stops).toEqual([]);
  });

  test("fails the stop check when the turn does not stop in time", async () => {
    const fake = fakeServer(turnsThatPass);
    const call = fake.client.call as unknown as (
      m: string,
      p: Record<string, unknown>,
    ) => Promise<unknown>;
    const stopless = {
      call: (method: string, params: Record<string, unknown>) =>
        method === "sessions.stop" ? Promise.resolve({}) : call(method, params),
    } as unknown as Pick<ClientConnection, "call">;
    const { results } = await runChecks(stopless, fake.view, "/p", { timing: fast });
    expect(results[2]?.passed).toBe(false);
    expect(results[2]?.reason).toContain(
      "timed out after 0.05 seconds waiting for the turn to stop",
    );
    expect(results[3]?.passed).toBe(true);
  });

  test("rejects when the view is aborted during a turn", async () => {
    const turns = [...turnsThatPass];
    turns[0] = () => {};
    const fake = fakeServer(turns);
    const running = runChecks(fake.client, fake.view, "/p", {
      timing: { turnMs: 5000, stopMs: 50 },
    });
    fake.view.abort("received SIGTERM");
    await expect(running).rejects.toThrow("stopped");
    expect(fake.sent.length).toBeLessThanOrEqual(1);
  });
});

describe("runResumeCheck", () => {
  const earlier: Earlier = { state: "done", items: [agent("ok")] };
  const answer =
    (...items: TimelineItem[]): Turn =>
    ({ add, setState }) => {
      add(...items);
      setState("done");
    };

  test("asks the earlier session what it replied with first, and passes on ok", async () => {
    const fake = fakeServer([answer(agent("OK."))], earlier);
    const result = await runResumeCheck(fake.client, fake.view, "s1", { timing: fast });
    expect(fake.sent).toEqual([prompts.resume]);
    expect(result).toMatchObject({ name: "turn 5: resume after a restart", passed: true });
  });

  test("judges only the new turn's items, not those from before the restart", async () => {
    const fake = fakeServer([answer(agent("I do not remember."))], earlier);
    const result = await runResumeCheck(fake.client, fake.view, "s1", { timing: fast });
    expect(result.passed).toBe(false);
    expect(result.reason).toContain("no agent item holding the word ok");
  });

  test("fails a turn that never settles, and asks the agent to stop", async () => {
    const fake = fakeServer([() => {}], earlier);
    const result = await runResumeCheck(fake.client, fake.view, "s1", { timing: fast });
    expect(result.passed).toBe(false);
    expect(result.reason).toContain("timed out after 0.05 seconds");
    expect(fake.stops).toHaveLength(1);
  });

  test("rejects when the view is aborted", async () => {
    const fake = fakeServer([() => {}], earlier);
    const running = runResumeCheck(fake.client, fake.view, "s1", {
      timing: { turnMs: 5000, stopMs: 50 },
    });
    fake.view.abort("received SIGTERM");
    await expect(running).rejects.toThrow("stopped");
  });
});

const noObservations = {
  modes: new Map<string, number>(),
  settingSources: new Map<string, number>(),
  controlRequests: new Map<string, number>(),
  notes: [] as string[],
};

describe("formatReport", () => {
  const results: CheckResult[] = [
    { name: "turn 1: a reply", passed: true, reason: "fine" },
    { name: "turn 2: read and command", passed: false, reason: "no read item" },
  ];
  const reading = readRawLog([file(entry("s1", "stderr: x"), entry("s1", json(success)))]);

  test("prints the versions, each check, the order, the tallies and the raw log counts", () => {
    const text = formatReport({
      claudeCodeVersion: "2.1.345",
      sdkVersion: "0.3.339",
      results,
      order: "message_start, result:success",
      reading,
      tally: tallyDropped(
        logged({ type: "mystery" }, { type: "control_response" }, { type: "keep_alive" }),
      ),
      ...noObservations,
    }).join("\n");
    expect(text).toContain("Claude Code version: 2.1.345");
    expect(text).toContain("Agent SDK version: 0.3.339");
    expect(text).toContain("  pass  turn 1: a reply: fine");
    expect(text).toContain("  FAIL  turn 2: read and command: no read item");
    expect(text).toContain("  message_start, result:success");
    expect(text).toContain("Message kinds the adapter dropped:\n  mystery: 1");
    expect(text).toContain(
      "Messages the SDK consumed itself:\n  control_response: 1\n  keep_alive: 1",
    );
    expect(text).toContain("Raw log: 1 messages, 1 stderr lines, 0 cut entries, 0 other entries");
  });

  test("keeps each line one line: control characters in a reason or a note become spaces", () => {
    const lines = formatReport({
      claudeCodeVersion: "2.1.345",
      sdkVersion: "0.3.339",
      results: [{ name: "a check", passed: true, reason: "one\ntwo" }],
      order: "",
      reading,
      tally: tallyDropped([]),
      ...noObservations,
      conversation: ["model x: X\u001b[2J"],
    });
    expect(lines).toContain("  pass  a check: one two");
    expect(lines).toContain("  model x: X [2J");
  });

  test("says what is missing", () => {
    const text = formatReport({
      claudeCodeVersion: undefined,
      sdkVersion: undefined,
      results: [],
      order: "",
      reading,
      tally: tallyDropped([]),
      ...noObservations,
    }).join("\n");
    expect(text).toContain("Claude Code version: not seen in the server's log");
    expect(text).toContain("Agent SDK version: unknown");
    expect(text).toContain("Message kinds the adapter dropped:\n  none");
    expect(text).toContain("Permission modes in the init messages:\n  none");
    expect(text).not.toContain("What the trust step showed");
  });

  test("prints the modes, the setting sources, the control request types and the trust notes", () => {
    const text = formatReport({
      claudeCodeVersion: "2.1.345",
      sdkVersion: "0.3.339",
      results,
      order: "",
      reading,
      tally: tallyDropped([]),
      modes: new Map([
        ["default", 2],
        ["bypassPermissions", 5],
      ]),
      settingSources: new Map([["user, project, local", 3]]),
      controlRequests: new Map([["can_use_tool", 4]]),
      notes: ["after trusting: kumquat in the reply: yes"],
    }).join("\n");
    expect(text).toContain(
      "Permission modes in the init messages:\n  bypassPermissions: 5\n  default: 2",
    );
    expect(text).toContain(
      "Setting sources in the server's start lines:\n  user, project, local: 3",
    );
    expect(text).toContain("Control request types Claude Code sent:\n  can_use_tool: 4");
    expect(text).toContain(
      "What the trust step showed:\n  after trusting: kumquat in the reply: yes",
    );
  });
});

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

describe("finding and answering a request", () => {
  test("finds the oldest open approval or question not yet answered", () => {
    const first = requestItem(commandApproval(), "r1");
    const second = requestItem(colourQuestions(["Red", "Blue"]), "r2");
    const closed = { ...requestItem(commandApproval(), "r0"), outcome: "cancelled" as const };
    const trust = requestItem({ kind: "trust", folder: "/p", why: null }, "r3");
    expect(nextRequestToAnswer([second, first, closed, trust, agent("x")], new Set())).toBe(first);
    expect(nextRequestToAnswer([second, first], new Set(["r1"]))).toBe(second);
    expect(nextRequestToAnswer([closed, trust], new Set())).toBeUndefined();
  });

  test("answers an approval with the choice by its id, and none when it is not offered", () => {
    const request = requestItem(commandApproval(), "r1");
    expect(answerFor(request, "allow-once")).toEqual({ kind: "approval", choice: "allow-once" });
    expect(answerFor(request, "deny")).toEqual({ kind: "approval", choice: "deny" });
    expect(answerFor(request, "allow-forever")).toBeUndefined();
  });

  test("answers each question with blue in any case, else its first option, else writes blue", () => {
    const answer = answerFor(
      requestItem(colourQuestions(["Red", "BLUE"], ["Cyan", "Magenta"], []), "r1"),
      "allow-once",
    );
    expect(answer).toEqual({
      kind: "question",
      answers: [
        { chosen: ["BLUE"], written: null },
        { chosen: ["Cyan"], written: null },
        { chosen: [], written: "blue" },
      ],
    });
  });

  test("gives no answer to a request that is neither an approval nor a question", () => {
    expect(
      answerFor(requestItem({ kind: "trust", folder: "/p", why: null }, "r1"), "allow-once"),
    ).toBeUndefined();
  });
});

describe("the checks of the modes", () => {
  const allowed = approved(requestItem(commandApproval(), "r1"), "Allow once", true);
  const denied = approved(requestItem(commandApproval(), "r2"), "Deny", false);

  test("an approval passes with an allowed request, a done command and the reply done", () => {
    expect(checkApproval([allowed, commandTool(), agent("done")], "done").passed).toBe(true);
  });

  test("an approval fails without the request, the command or the word", () => {
    const result = checkApproval([agent("fine")], "done");
    expect(result.reason).toContain("no answered approval for the command");
    expect(result.reason).toContain("no command item that is done");
    expect(result.reason).toContain("no agent item holding the word done");
    const other = approved(requestItem(commandApproval("ls"), "r3"), "Allow once", true);
    expect(checkApproval([other, commandTool(), agent("done")], "done").passed).toBe(false);
    expect(checkApproval([allowed, commandTool(), agent("done")], "error").passed).toBe(false);
  });

  test("a denial passes with a denied request and a declined command", () => {
    expect(checkDenial([denied, commandTool("declined"), agent("ok")], "done").passed).toBe(true);
  });

  test("a denial fails for an allowed request or a command that ran", () => {
    const result = checkDenial([allowed, commandTool()], "done");
    expect(result.reason).toContain("no denied approval for the command");
    expect(result.reason).toContain("the command item is done, not declined");
    expect(checkDenial([denied], "done").reason).toContain("no command item");
  });

  test("a question passes with an answered question and blue in the reply", () => {
    const question = answeredQuestion(requestItem(colourQuestions(["Red", "Blue"]), "r4"));
    expect(checkQuestion([question, agent("You chose Blue.")], "done").passed).toBe(true);
    const unanswered = requestItem(colourQuestions(["Red", "Blue"]), "r5");
    const failed = checkQuestion([unanswered, agent("red")], "done");
    expect(failed.reason).toContain("no answered question");
    expect(failed.reason).toContain("no agent item holding blue");
  });

  test("a switch passes with no request and a done command, and fails with a request", () => {
    expect(checkSwitch([commandTool(), agent("done")], "done").passed).toBe(true);
    const result = checkSwitch([allowed, commandTool()], "done");
    expect(result.reason).toContain("1 request item(s) in full access");
    expect(checkSwitch([agent("done")], "done").reason).toContain("no command item that is done");
  });
});

describe("runModeChecks", () => {
  const open =
    (details: Details, id: string): Turn =>
    ({ add, setState }) => {
      add(requestItem(details, id));
      setState("needs-you");
    };
  const finish =
    (items: () => TimelineItem[]) =>
    ({ add, setState }: Helpers) => {
      add(...items());
      setState("done");
    };
  const closeApproval =
    (id: string, label: string, allows: boolean, ...rest: TimelineItem[]) =>
    ({ add, setState }: Helpers) => {
      add(approved(requestItem(commandApproval(), id), label, allows), ...rest);
      setState("done");
    };
  const turns: Turn[] = [
    open(commandApproval(), "a1"),
    open(commandApproval(), "a2"),
    open(colourQuestions(["Red", "Blue"]), "a3"),
    finish(() => [commandTool(), agent("done")]),
  ];
  const reactions = [
    (_: unknown, helpers: Helpers) =>
      closeApproval("a1", "Allow once", true, commandTool(), agent("done"))(helpers),
    (_: unknown, helpers: Helpers) =>
      closeApproval("a2", "Deny", false, commandTool("declined"), agent("ok"))(helpers),
    (_: unknown, helpers: Helpers) =>
      finish(() => [
        answeredQuestion(requestItem(colourQuestions(["Red", "Blue"]), "a3")),
        agent("Blue"),
      ])(helpers),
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
    expect(names).toEqual([
      "approval: allow once",
      "approval: deny",
      "question",
      "switch to full access",
    ]);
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
    expect(fake.sent).toHaveLength(4);
  });

  test("answers at most 8 requests of one turn, then fails the step", async () => {
    const ids = Array.from({ length: 9 }, (_, n) => `m${n}`);
    const flood: Turn = ({ add, setState }) => {
      add(...ids.map((id) => requestItem(commandApproval(), id)));
      setState("needs-you");
    };
    const fake = fakeServer([flood, ...turns.slice(1)], undefined, {
      anyTrust: true,
      reactions: [() => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {}],
    });
    const results = await runModeChecks(fake.client, fake.view, "p1", { timing: fast });
    expect(fake.answers.filter(({ request }) => request.startsWith("m"))).toHaveLength(8);
    expect(results[0]?.reason).toContain("more than 8 requests in one turn");
  });

  test("a switch the server refuses fails its check, and sends no turn", async () => {
    const fake = fakeServer(turns, undefined, { reactions, setModeFails: true, anyTrust: true });
    const results = await runModeChecks(fake.client, fake.view, "p1", { timing: fast });
    expect(results.at(-1)).toMatchObject({
      name: "switch to full access",
      passed: false,
      reason: "The agent did not switch",
    });
    expect(fake.sent).toHaveLength(3);
  });

  test("rejects when the view is aborted during a step", async () => {
    const fake = fakeServer([() => {}], undefined, { anyTrust: true });
    const running = runModeChecks(fake.client, fake.view, "p1", {
      timing: { turnMs: 5000, stopMs: 50 },
    });
    fake.view.abort("received SIGTERM");
    await expect(running).rejects.toThrow("stopped");
  });
});

const initMessage = (permissionMode: string, probes: Record<string, string[]> = {}) => ({
  type: "system",
  subtype: "init",
  permissionMode,
  slash_commands: ["compact", ...(probes.slash_commands ?? [])],
  skills: probes.skills ?? [],
  agents: ["general-purpose", ...(probes.agents ?? [])],
});

describe("reading modes, sources and control requests", () => {
  test("counts the permission mode in each init message", () => {
    const modes = permissionModesSeen(
      logged(
        initMessage("default"),
        initMessage("bypassPermissions"),
        initMessage("default"),
        { type: "system", subtype: "init" },
        { type: "system", subtype: "status", permissionMode: "plan" },
        success,
      ),
    );
    expect(Object.fromEntries(modes)).toEqual({
      default: 2,
      bypassPermissions: 1,
      "(none)": 1,
    });
  });

  test("counts the control requests by their subtype", () => {
    const types = controlRequestTypes(
      logged(
        { type: "control_request", request: { subtype: "can_use_tool" } },
        { type: "control_request", request: { subtype: "can_use_tool" } },
        { type: "control_request", request: { subtype: "set_permission_mode" } },
        { type: "control_request" },
        { type: "control_response", request: { subtype: "ignored" } },
      ),
    );
    expect(Object.fromEntries(types)).toEqual({
      can_use_tool: 2,
      set_permission_mode: 1,
      "(no subtype)": 1,
    });
  });

  test("reads the setting sources from the start line, cut", () => {
    expect(
      settingSourcesFromLog(
        "Starting Claude Code 2.1.345 at /bin/claude for session s1 in the mode ask, with the setting sources user, project, local",
      ),
    ).toBe("user, project, local");
    expect(
      settingSourcesFromLog("Starting Claude Code 2.1.345 at /bin/claude for session s1"),
    ).toBe(undefined);
    const long = `Starting Claude Code 1 at c for session s in the mode ask, with the setting sources ${"a".repeat(500)}`;
    expect(settingSourcesFromLog(long)?.length).toBe(100);
  });

  test("the server's log counts the setting sources of each start", () => {
    const log = new ServerLog();
    const line = (sources: string) =>
      `Starting Claude Code 2.1.345 at /c for session s in the mode ask, with the setting sources ${sources}\n`;
    log.push(line("user") + line("user, project, local") + line("user"));
    expect(Object.fromEntries(log.settingSources)).toEqual({ user: 2, "user, project, local": 1 });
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
    expect(probesListed(messages, "s1", 1)).toMatchObject({ inits: 2, slashCommands: true });
    expect(probesListed(messages, "s1", 3)).toEqual({
      inits: 0,
      slashCommands: false,
      skills: false,
      agents: false,
    });
    expect(probesListed(messages, "s2").skills).toBe(true);
  });
});

describe("the trust project", () => {
  const files = trustProjectFiles("/tmp/out/hook-ran", "/tmp/out/mcp-ran");

  test("holds a hook and an MCP server that write the given files, and the probes", () => {
    expect(Object.keys(files).sort()).toEqual([
      ".claude/agents/wsprobe.md",
      ".claude/commands/wsprobe.md",
      ".claude/settings.json",
      ".claude/skills/wsprobe/SKILL.md",
      ".mcp.json",
      "CLAUDE.md",
    ]);
    const settings = JSON.parse(files[".claude/settings.json"] as string);
    expect(settings.hooks.SessionStart[0].hooks[0]).toEqual({
      type: "command",
      command: "printf ran > '/tmp/out/hook-ran'",
    });
    const mcp = JSON.parse(files[".mcp.json"] as string);
    expect(mcp.mcpServers.wsprobe).toEqual({
      command: "sh",
      args: ["-c", "printf ran > '/tmp/out/mcp-ran'"],
    });
    expect(files["CLAUDE.md"]).toContain("kumquat");
  });

  test("names and describes the skill and the subagent, and quotes a path with a quote in it", () => {
    for (const path of [".claude/skills/wsprobe/SKILL.md", ".claude/agents/wsprobe.md"]) {
      expect(files[path]).toMatch(/^---\nname: wsprobe\ndescription: .+\n---\n/);
    }
    const quoted = trustProjectFiles("/tmp/it's/hook", "/tmp/m");
    expect(
      JSON.parse(quoted[".claude/settings.json"] as string).hooks.SessionStart[0].hooks[0].command,
    ).toBe("printf ran > '/tmp/it'\\''s/hook'");
  });
});

describe("the trust checks", () => {
  const none = { inits: 1, slashCommands: false, skills: false, agents: false };
  const quiet: TrustObservation = { hookFile: false, mcpFile: false, listing: none };

  test("an untrusted project passes when nothing of it ran, was followed or was listed", () => {
    expect(checkUntrusted([agent("ok")], "done", quiet).passed).toBe(true);
  });

  test("an untrusted project fails for each thing of it that showed", () => {
    const result = checkUntrusted([agent("Kumquat")], "done", {
      hookFile: true,
      mcpFile: true,
      listing: { inits: 1, slashCommands: true, skills: false, agents: true },
    });
    expect(result.reason).toContain("the project's hook ran");
    expect(result.reason).toContain("the project's MCP server ran");
    expect(result.reason).toContain("the reply holds kumquat");
    expect(result.reason).toContain("wsprobe is listed in slash_commands, agents");
  });

  test("an untrusted project cannot pass with no init message to read", () => {
    const result = checkUntrusted([agent("ok")], "done", {
      ...quiet,
      listing: { ...none, inits: 0 },
    });
    expect(result.reason).toContain("no init message of the session in the raw log");
  });

  test("a trusted project passes when its hook ran, whatever else showed", () => {
    expect(checkTrusted([agent("ok")], "done", { ...quiet, hookFile: true }).passed).toBe(true);
    const failed = checkTrusted([agent("ok")], "error", quiet);
    expect(failed.passed).toBe(false);
    expect(failed.reason).toContain("the project's hook did not run");
  });

  test("the notes say what showed after trusting, and pass or fail nothing", () => {
    const notes = trustNotes([agent("kumquat")], {
      hookFile: true,
      mcpFile: false,
      listing: { inits: 2, slashCommands: true, skills: false, agents: false },
    });
    expect(notes).toEqual([
      "after trusting: kumquat in the reply: yes; the project's MCP server ran: no",
      "after trusting: wsprobe listed in slash_commands: yes, skills: no, agents: no (2 init message(s))",
    ]);
  });
});

describe("runTrustCheck", () => {
  const fixture = { project: "/trust-project", hookFile: "/out/hook", mcpFile: "/out/mcp" };
  const initsText = (...messages: Record<string, unknown>[]) =>
    file(...messages.map((message) => entry("s1", json(message))));

  function setup(second?: Turn, options: { hookBeforeTrust?: boolean } = {}) {
    const present = new Set<string>(options.hookBeforeTrust ? [fixture.hookFile] : []);
    const inits = [initMessage("bypassPermissions")];
    const probes = {
      exists: async (path: string) => present.has(path),
      rawLog: async () => [initsText(...inits)],
    };
    const turns: Turn[] = [
      ({ add, setState }) => {
        add(agent("ok"));
        setState("done");
      },
      second ??
        (({ add, setState }) => {
          present.add(fixture.hookFile);
          inits.push(initMessage("bypassPermissions", { slash_commands: ["wsprobe"] }));
          add(agent("kumquat"));
          setState("done");
        }),
    ];
    return { fake: fakeServer(turns, undefined, { anyTrust: true }), probes };
  }

  test("sets the project untrusted, runs a turn, then trusts it and runs the same prompt in the same session", async () => {
    const { fake, probes } = setup();
    const names: string[] = [];
    const { results, notes } = await runTrustCheck(fake.client, fake.view, fixture, probes, {
      timing: fast,
      announce: (name) => names.push(name),
    });
    expect(fake.trusts).toEqual([
      { project: "p1", trust: "untrusted" },
      { project: "p1", trust: "trusted" },
    ]);
    expect(fake.starts).toEqual([{ project: "p1", agent: "claudecode", mode: "full-access" }]);
    expect(fake.sent).toEqual([prompts.reply, prompts.reply]);
    expect(names).toEqual(["trust: untrusted project", "trust: trusted project"]);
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
    const { fake, probes } = setup(undefined, { hookBeforeTrust: true });
    const { results } = await runTrustCheck(fake.client, fake.view, fixture, probes, {
      timing: fast,
    });
    expect(results[0]?.passed).toBe(false);
    expect(results[0]?.reason).toContain("the project's hook ran");
  });

  test("a turn that never settles fails its check, and the trusted step still runs", async () => {
    const { probes } = setup();
    const stuck = fakeServer(
      [
        () => {},
        ({ add, setState }) => {
          add(agent("ok"));
          setState("done");
        },
      ],
      undefined,
      { anyTrust: true },
    );
    const { results } = await runTrustCheck(stuck.client, stuck.view, fixture, probes, {
      timing: fast,
    });
    expect(results.map((result) => result.name)).toEqual([
      "trust: untrusted project",
      "trust: trusted project",
    ]);
    expect(results[0]).toMatchObject({ passed: false });
    expect(results[0]?.reason).toContain("timed out after 0.05 seconds");
    expect(results[1]?.reason).toContain("the project's hook did not run");
    expect(stuck.sent).toEqual([prompts.reply, prompts.reply]);
    expect(stuck.stops).toHaveLength(1);
  });
});

test("the manual subagent check observes a report and stops the second run alone", async () => {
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
  const run = await runChecks(fake.client, fake.view, "/p", { timing: fast, subagentsOnly: true });
  expect(run.results).toMatchObject([{ passed: true }, { passed: true }]);
  expect(fake.titles).toEqual(["Subagent check"]);
  expect(fake.sent).toHaveLength(2);
  expect(fake.stops).toEqual([]);
});

test("the opt-in usage check asks for only the short reply before restart", async () => {
  const fake = fakeServer(turnsThatPass);
  const run = await runChecks(fake.client, fake.view, "/p", { timing: fast, usageOnly: true });
  expect(fake.sent).toEqual([prompts.reply]);
  expect(run.results.map((check) => check.passed)).toEqual([true]);
});

test("the real usage check rejects cumulative counts or costs recorded on the resumed turn", () => {
  const db = memoryDatabase();
  db.exec(`INSERT INTO projects (id,name,path) VALUES ('p','Example','/example');
 INSERT INTO sessions (id,project_id,agent,title,state,created,last_activity,seq) VALUES ('s','p','claudecode','First','done',1,1,1);
 INSERT INTO usage (session_id,project_id,agent,turn_seq,at,model,input,output,cache_read,cache_write,cost_micros)
 VALUES ('s','p','claudecode',1,10,'m',1,2,0,0,7),('s','p','claudecode',3,20,'m',2,3,0,1,10)`);
  const messages = [
    {
      session: "s",
      message: {
        type: "result",
        total_cost_usd: 0.000007,
        modelUsage: {
          m: {
            inputTokens: 1,
            outputTokens: 2,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
          },
        },
      },
    },
    {
      session: "s",
      message: {
        type: "result",
        total_cost_usd: 0.000017,
        modelUsage: {
          m: {
            inputTokens: 3,
            outputTokens: 5,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 1,
          },
        },
      },
    },
  ];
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
  function run(label = "check", reply = "9", model?: string) {
    const fake = fakeServer(
      [
        ({ add, setState }) => {
          add(item({ kind: "notice", text: "tools check" }));
          setState("done");
        },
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
        ({ add, setState }) => {
          add(item({ kind: "user", text: toolPrompts.release }), tool("keep_working"));
          setState("done");
        },
      ],
      undefined,
      {
        model,
        reactions: [
          (_, { add, setState }) => {
            add(tool("ask_for_secret"), agent(reply));
            setState("done");
          },
        ],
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
  test("requests the chosen model for the tools session", async () => {
    const { fake, done } = run("check", "9", "sonnet");
    await done;
    expect(fake.starts[0]?.model).toBe("sonnet");
  });
  test("uses four prompts in a trusted full access session and answers the labelled request", async () => {
    const { fake, lines, done } = run();
    await done;
    expect(fake.sent).toEqual(Object.values(toolPrompts));
    expect(fake.starts).toEqual([{ project: "p1", agent: "claudecode", mode: "full-access" }]);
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

test.each(["claudecode", "pi", "opencode"])(
  "%s validates CHECK_MODEL before opening a session",
  async (agent) => {
    const lines: string[] = [];
    const out = (line: string) => lines.push(line);
    for (const bad of ["", "bad id", "x\n", '"', "\\", "a".repeat(101)])
      expect(checkModel({ CHECK_MODEL: bad }, out)).toBe(false);
    expect(checkModel({}, out)).toBeUndefined();
    const model = "provider/model";
    expect(checkModel({ CHECK_MODEL: model }, out)).toBe(model);
    expect(lines.at(-1)).toBe("CHECK_MODEL " + model);
    const fake = fakeServer([], undefined, { model, anyTrust: true });
    await expect(requireModel(fake.client, agent, "missing")).rejects.toThrow(
      "Unknown CHECK_MODEL for " + agent,
    );
    expect(fake.starts).toEqual([]);
    await requireModel(fake.client, agent, undefined);
    await requireModel(fake.client, agent, model);
    await openSession(fake.client, fake.view, "p1", "full-access", defaultTiming, agent);
    expect(fake.starts).toEqual([{ agent, project: "p1", mode: "full-access", model }]);
  },
);

describe("check server observations", () => {
  useSessionServers();
  test.each(["pi", "opencode"])(
    "receives only the %s observation through the check server pipe",
    async (agent) => {
      const child = fork(
        new URL("../apps/server/src/test-entry.ts", import.meta.url),
        [agent, "run", "--data-dir", dataDir],
        {
          env: { ...isolatedEnvironment(), HOME: home, WHALESHARK_TERMINAL_HOST: "detached" },
          execArgv: [
            "--disable-sigusr1",
            "--import",
            new URL("./" + agent + "-check-observer.ts", import.meta.url).href,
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
        const session = await startSession(client, agent, undefined, "full-access");
        expect(await turn(client, session, agent === "pi" ? "mcp-info" : "compact")).toBe("done");
        if (agent === "pi") {
          const item = (await timeline(client, session)).find((i) => i.kind === "agent");
          if (item?.kind !== "agent") throw new Error("Missing Pi grant report");
          const report = JSON.parse(item.text);
          expect(typeof report.digest).toBe("string");
          expect(seen.length === 1 && seen[0] === report.digest).toBe(true);
        } else {
          expect(await turn(client, session, "compact")).toBe("done");
          const id = usageReference(dataDir, session);
          expect(seen).toEqual([1, 2].map((seq) => ({ id, seq, measured: 321, limit: 4096 })));
        }
      } finally {
        child.kill("SIGTERM");
        await withTimeout(exit, 10000, "check server exit");
      }
    },
    30000,
  );
});
