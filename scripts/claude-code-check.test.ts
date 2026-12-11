import { describe, expect, test } from "vite-plus/test";
import { entryText } from "../apps/server/src/raw-log.ts";
import type {
  ClientConnection,
  Entity,
  ItemContent,
  SessionState,
  TimelineItem,
} from "../packages/protocol/src/index.ts";
import {
  CheckView,
  ServerLog,
  checkEdit,
  checkReply,
  checkResume,
  checkStop,
  checkTools,
  claudeCodeVersionFromLog,
  formatReport,
  messageKind,
  prompts,
  readRawLog,
  runChecks,
  runResumeCheck,
  sdkVersionFrom,
  summariseOrder,
  tallyDropped,
  type CheckResult,
  type LoggedMessage,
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
const commandTool = () =>
  item({
    kind: "tool",
    tool: {
      kind: "command",
      command: "echo ok",
      output: "ok",
      outputTruncated: false,
      exitCode: null,
    },
    status: "done",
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

const session = (seq: number, state: SessionState): Entity => ({
  kind: "session",
  id: "s1",
  seq,
  data: { project: "p1", agent: "claude-code", title: "", state, created: 0, lastActivity: 0 },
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
}

type Turn = (turn: {
  add: (...items: TimelineItem[]) => void;
  setState: (state: SessionState) => void;
}) => void;

interface Earlier {
  state: SessionState;
  items: TimelineItem[];
}

function fakeServer(turns: readonly Turn[], earlier?: Earlier): Fake {
  const view = new CheckView();
  const sent: string[] = [];
  const stops: { atText: string }[] = [];
  const trusts: { project: string; trust: string }[] = [];
  let seq = 1;
  const setState = (state: SessionState) => view.applyEntities([session(++seq, state)]);
  const add = (...items: TimelineItem[]) => view.applyItems(items);
  const call = async (method: string, params: Record<string, unknown>) => {
    switch (method) {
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
        if (trusts.at(-1)?.trust !== "trusted") throw new Error("the project is not trusted");
        view.applyEntities([session(1, "idle")]);
        return { session: { id: "s1", data: session(1, "idle").data } };
      case "timeline.subscribe":
        return { epoch: "e", seq: 0, reset: true, items: earlier?.items ?? [], older: false };
      case "sessions.send": {
        sent.push(String(params.text));
        setState("working");
        turns[sent.length - 1]?.({ add, setState });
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

  test("says what is missing", () => {
    const text = formatReport({
      claudeCodeVersion: undefined,
      sdkVersion: undefined,
      results: [],
      order: "",
      reading,
      tally: tallyDropped([]),
    }).join("\n");
    expect(text).toContain("Claude Code version: not seen in the server's log");
    expect(text).toContain("Agent SDK version: unknown");
    expect(text).toContain("Message kinds the adapter dropped:\n  none");
  });
});
