import { plainText } from "./clean-text.ts";
import { maxItemBytes, subagentSchema } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { CodexMapping, maxEarlyNotifications } from "./codex-mapping.ts";
import type { Fields } from "./codex-rpc.ts";
import { TestClock } from "./test-sessions.ts";

function setup(early = false) {
  const clock = new TestClock();
  const events: AdapterEvent[] = [];
  const drops: string[] = [];
  const mapping = new CodexMapping({
    clean: plainText,
    clock,
    report: (event) => events.push(event),
    drop: (reason) => drops.push(reason),
  });
  mapping.threadOpened("parent", "model");
  let main = "turn";
  const next = (id: string) => {
    mapping.turnStarting();
    main = id;
    mapping.turnStarted(id);
  };
  mapping.turnStarting();
  if (!early) mapping.turnStarted(main);
  const notify = (method: string, params: Fields) => mapping.notification(method, params);
  const start = (threadId: string, id = "run") =>
    notify("turn/started", { threadId, turn: { id, status: "inProgress" } });
  const end = (threadId: string, status = "completed", id = "run") =>
    notify("turn/completed", {
      threadId,
      turn: { id, status, error: { message: "private error" } },
    });
  const finish = (status = "completed") => end("parent", status, main);
  const call = (
    id: string,
    receiverThreadIds: string[],
    extra: Fields = {},
    sender = "parent",
    turnId = sender === "parent" ? main : "run",
    started = false,
  ) =>
    notify(started ? "item/started" : "item/completed", {
      threadId: sender,
      turnId,
      item: {
        id,
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        senderThreadId: sender,
        status: started ? "inProgress" : "completed",
        receiverThreadIds,
        prompt: "Explore",
        agentsStates: {},
        ...extra,
      },
    });
  const spawn = (thread: string, id = "run") => {
    call("spawn-" + thread, [thread]);
    start(thread, id);
  };
  const tool = (threadId: string, id: string, tool = "lookup", turnId = "run") =>
    notify("item/completed", {
      threadId,
      turnId,
      item: {
        id,
        type: "dynamicToolCall",
        tool,
        status: "completed",
        contentItems: [{ text: "private output" }],
      },
    });
  const tokens = (threadId: string, n: number, turnId = "run") =>
    notify("thread/tokenUsage/updated", {
      threadId,
      turnId,
      tokenUsage: {
        total: { inputTokens: n, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: n },
        last: { totalTokens: n },
        modelContextWindow: 100,
      },
    });
  const revisions = () =>
    events.flatMap((e) =>
      (e.type === "item-added" || e.type === "item-changed") && e.content.kind === "subagent"
        ? [{ ...e, content: subagentSchema.parse(e.content) }]
        : [],
    );
  const latest = () => revisions().at(-1)!;
  return {
    clock,
    events,
    drops,
    mapping,
    notify,
    next,
    call,
    start,
    spawn,
    end,
    finish,
    tool,
    tokens,
    revisions,
    latest,
  };
}

test("throttled progress is private, deduplicated, and final at the end of the run", () => {
  const h = setup();
  h.spawn("worker");
  expect(h.latest().content).toMatchObject({
    progress: null,
    result: null,
    resultCut: false,
    duration: null,
  });
  h.tokens("worker", 30);
  expect(h.latest().content.progress).toEqual({
    tokens: 30,
    toolUses: 0,
    lastTool: null,
    summary: null,
  });
  h.tokens("worker", 29);
  h.tokens("worker", -1);
  h.tokens("worker", Number.MAX_SAFE_INTEGER + 1);
  h.tool("worker", "tool");
  h.tool("worker", "tool", "other");
  h.tool("worker", "stale", "other", "previous");
  h.tool("worker", "x".repeat(257));
  h.clock.advance(1999);
  expect(h.revisions()).toHaveLength(2);
  h.clock.advance(1);
  expect(h.latest().content.progress).toMatchObject({
    tokens: 30,
    toolUses: 1,
    lastTool: "lookup",
  });
  h.tool("worker", "x".repeat(256), "last");
  h.tokens("worker", Number.MAX_SAFE_INTEGER);
  h.clock.advance(10);
  h.end("worker", "failed");
  const final = h.latest().content;
  expect(final).toMatchObject({
    duration: 2010,
    status: "failed",
    error: "The subagent failed",
    progress: { tokens: Number.MAX_SAFE_INTEGER, toolUses: 2, lastTool: "last" },
  });
  h.end("worker");
  h.start("worker");
  h.tool("worker", "extra");
  expect(h.clock.pending).toBe(0);
  expect(h.events).toHaveLength(4);
  expect(JSON.stringify(h.events)).not.toMatch(/worker|private/u);
});

test("one thousand distinct completed tools are remembered, and duplicates and excess never count", () => {
  const h = setup();
  h.spawn("worker");
  for (let n = 0; n <= 1000; n++) h.tool("worker", String(n), "tool" + n);
  h.tool("worker", "0");
  h.end("worker");
  expect(h.latest().content.progress).toMatchObject({ toolUses: 1000, lastTool: "tool999" });
});

test.each([0, 1])("the display bounds count code points, with %i extra", (extra) => {
  const h = setup();
  const text = (n: number) => "🐋".repeat(n + extra);
  const expected = (n: number) => "🐋".repeat(n - extra) + (extra ? "…" : "");
  const id = "a".repeat(128);
  const run = "t".repeat(256);
  h.notify("thread/started", { thread: { id, parentThreadId: "parent", agentRole: text(100) } });
  h.start(id, run);
  h.tool(id, "x".repeat(256), text(200), run);
  h.end(id, "completed", run);
  h.call("k".repeat(256), [id], {
    prompt: text(1000),
    agentsStates: { [id]: { status: "completed", message: text(16000) } },
  });
  expect(h.revisions()).toHaveLength(2);
  expect(h.latest().content).toMatchObject({
    status: "done",
    name: expected(100),
    description: expected(1000),
    progress: { lastTool: expected(200) },
    result: expected(16000),
    resultCut: !!extra,
  });
  expect(Buffer.byteLength(JSON.stringify(h.latest()))).toBeLessThan(maxItemBytes);
});

test("unmatched, failed, ambiguous and invalid calls stay ordinary, foreign calls stay private", () => {
  const h = setup();
  h.mapping.subagents.exclude("lookup");
  h.notify("thread/started", { thread: { id: "unrelated", parentThreadId: "foreign" } });
  for (const id of [
    "unrelated",
    "lookup",
    "other",
    "failed",
    "missing",
    "worker",
    "stale",
    "ambiguous",
    "a".repeat(129),
  ])
    h.start(id);
  h.start("ambiguous", "second");
  h.start("bad-turn", "t".repeat(257));
  h.call("foreign", ["worker"], {}, "foreign");
  h.call("stale", ["stale"], {}, "parent", "stale");
  h.call("x".repeat(257), ["worker"]);
  h.call("unrelated", ["unrelated"]);
  h.call("lookup", ["lookup"]);
  h.call("ambiguous", ["ambiguous"]);
  h.call("wrong", ["other"], { senderThreadId: "wrong" });
  h.call("failed", ["failed"], { status: "failed" });
  h.call("main", ["parent"]);
  h.call("long", ["a".repeat(129)]);
  h.call("bad-turn", ["bad-turn"]);
  h.call("unsupported", ["worker"], { tool: "unknown" });
  h.call("call", ["missing"], {}, "parent", "turn", true);
  h.call("call", ["worker"]);
  h.call("empty", [""]);
  h.finish();
  expect(h.revisions()).toEqual([]);
  const lines = h.events.filter((e) => e.type === "item-added");
  expect(lines).toHaveLength(11);
  expect(lines.every((e) => e.content.kind === "tool")).toBe(true);
  expect(lines.some((e) => e.content.status === "failed")).toBe(true);
});

test("a later wait can only fill the report of its own receiver and run", () => {
  const h = setup();
  h.spawn("worker");
  h.call("wait", ["worker"], { tool: "wait" }, "parent", "turn", true);
  h.tool("worker", "one");
  h.tokens("worker", 24);
  const first = h.latest().key;
  h.start("worker", "second");
  const second = h.latest();
  expect(second).toMatchObject({
    type: "item-added",
    replacesSubagent: first,
    content: { status: "running", duration: null, progress: null, result: null },
  });
  expect(second.key).not.toBe(first);
  expect(h.revisions().at(-2)?.content.status).toBe("stopped");
  expect(h.clock.pending).toBe(0);
  const report = {
    tool: "wait",
    agentsStates: { worker: { status: "completed", message: "old" } },
  };
  h.call("wait", ["worker"], report);
  h.call("another", ["worker"], report);
  h.call("other", ["sibling"], report);
  h.start("worker");
  h.end("worker");
  h.tokens("worker", 31, "second");
  h.end("worker", "completed", "second");
  expect(h.latest().content).toMatchObject({ result: null, progress: { tokens: 7 } });
  h.finish();
  h.start("worker", "third");
  expect(h.latest()).toMatchObject({
    type: "item-changed",
    key: second.key,
    content: { status: "running", duration: null, result: null, progress: null },
  });
  h.end("worker", "failed", "third");
  h.start("worker", "fourth");
  expect(h.latest().content.error).toBeUndefined();
  h.next("next");
  h.call("new", ["worker"], { tool: "wait" }, "parent", "next", true);
  h.call("new", ["worker"], report);
  expect(h.latest().content.result).toBeNull();
  h.end("worker", "completed", "fourth");
  expect(h.latest().content.result).toBeNull();
  h.call("final", ["worker"], { tool: "wait" }, "parent", "next", true);
  h.call("final", ["worker"], snapshot("fresh"));
  expect(h.latest().content.result).toBe("fresh");
});

test("activity pairs a worker and its waiting child", () => {
  const h = setup();
  h.start("worker1");
  h.call("spawn", ["worker2"], {}, "worker1");
  h.start("worker2");
  expect(h.events).toEqual([]);
  activity(h, "worker1");
  expect(h.events.filter((e) => e.type === "item-added").map((e) => e.content.depth)).toEqual([
    1, 2,
  ]);
});

test("nested evidence waits for the starter and depth stops at sixteen", () => {
  const h = setup();
  h.start("worker1");
  h.call("spawn", ["worker2"], {}, "worker1");
  h.start("worker2");
  expect(h.events).toEqual([]);
  h.call("spawn", ["worker1"]);
  for (let n = 3; n <= 17; n++) {
    h.call("spawn", ["worker" + n], {}, "worker" + (n - 1));
    h.start("worker" + n);
  }
  expect(h.events.filter((e) => e.type === "item-added").map((e) => e.content.depth)).toEqual([
    ...Array.from({ length: 16 }, (_, i) => i + 1),
    16,
  ]);
});

test("64 tracked runs survive a normal end, idle updates are free, only ended entries can be evicted", () => {
  const h = setup();
  for (let i = 0; i < 64; i++) h.spawn("child" + i);
  h.spawn("overflow");
  h.start("overflow");
  h.finish();
  expect(h.events.at(-2)).toMatchObject({
    omittedSubagents: 1,
    content: { text: "1 subagent was omitted." },
  });
  h.start("child0", "idle");
  h.next("second");
  h.spawn("excess");
  h.end("child1");
  h.spawn("replacement");
  h.finish();
  expect(h.events.at(-2)).toMatchObject({
    omittedSubagents: 1,
    content: { text: "1 subagent was omitted." },
  });
  expect(
    h.events.filter((e) => e.type === "item-added" && e.content.kind === "subagent"),
  ).toHaveLength(65);
  const length = h.events.length;
  h.start("child1", "evicted");
  h.start("excess", "again");
  expect(h.events).toHaveLength(length);
  h.end("child0", "completed", "idle");
  expect(h.latest().content.status).toBe("done");
});

test.each(["close", "interrupted"])("%s cancels progress and retires keys", (how) => {
  const h = setup();
  h.spawn("worker");
  h.tokens("worker", 30);
  h.tokens("worker", 40);
  expect(h.clock.pending).toBe(1);
  if (how === "close") h.mapping.subagents.close();
  else h.finish(how);
  expect(h.clock.pending).toBe(0);
  const count = h.events.length;
  h.start("worker", "late");
  h.end("worker");
  h.clock.advance(2000);
  expect(h.events).toHaveLength(count);
});

test("a normal main end in the early queue does not discard later child updates", () => {
  const h = setup(true);
  h.spawn("worker");
  h.finish();
  h.tokens("worker", 90);
  h.end("worker");
  h.mapping.turnStarted("turn");
  expect(h.events.map((e) => e.type)).toEqual([
    "item-added",
    "turn-ended",
    "item-changed",
    "item-changed",
  ]);
  expect(h.latest().content).toMatchObject({ status: "done", progress: { tokens: 90 } });
});

test("a wait never exposes other receivers, raw failures or messages still in progress", () => {
  const h = setup();
  h.spawn("worker");
  h.end("worker");
  for (const status of ["running", "errored", "interrupted"])
    h.call(status, ["worker"], {
      tool: "wait",
      agentsStates: {
        worker: { status, message: "private" },
        unrelated: { status: "completed", message: "foreign" },
      },
    });
  expect(h.latest().content.result).toBeNull();
  expect(JSON.stringify(h.events)).not.toMatch(/private|foreign/u);
});

test("only a consistent thread spawn may supply a role and the child must be named by its sender", () => {
  const h = setup();
  for (const [id, subAgent] of [
    ["conflict", { thread_spawn: { parent_thread_id: "different", depth: 1 } }],
    ["review", "review"],
    ["valid", { thread_spawn: { parent_thread_id: "parent", depth: 1, agent_role: "Scout" } }],
  ] as const) {
    h.notify("thread/started", { thread: { id, parentThreadId: "parent", source: { subAgent } } });
    h.spawn(id);
  }
  h.finish();
  expect(h.revisions()).toMatchObject([{ content: { name: "Scout" } }]);
});

test("the first name can follow a paired spawn, a closure can precede it, and reports strip identities", () => {
  const h = setup();
  h.spawn("worker");
  h.notify("thread/started", {
    thread: { id: "worker", parentThreadId: "parent", name: "Scanner" },
  });
  expect(h.latest().content.name).toBe("Scanner");
  h.start("closed");
  h.notify("thread/closed", { threadId: "closed" });
  h.call("pair", ["closed"], {
    agentsStates: { closed: { status: "completed", message: "closed\u0000parent" } },
  });
  expect(h.latest().content).toMatchObject({ status: "stopped", result: "… …", resultCut: false });
});

test.each(["closeAgent"])("%s alone neither starts nor ends a run", (tool) => {
  const h = setup();
  h.spawn("worker");
  h.call("other", ["unrelated"], { tool });
  h.call("operation", ["worker"], {
    tool,
    agentsStates: { worker: { status: "shutdown", message: "private" } },
  });
  expect(h.revisions()).toMatchObject([{ content: { status: "running", result: null } }]);
  expect(h.events.filter((e) => e.type === "item-added" && e.content.kind === "tool")).toHaveLength(
    2,
  );
  expect(JSON.stringify(h.events)).not.toContain("private");
});

function snapshot(message: string, tool = "wait") {
  return { tool, agentsStates: { worker: { status: "completed", message } } };
}

test("neither a child's result nor a collaboration step quotes standalone marks", () => {
  const h = setup();
  const mark = '::browser-complete{title="Checked the timetable"}';
  h.spawn("worker");
  h.end("worker");
  h.call("read", ["worker"], snapshot(mark));
  expect(h.latest().content.result).toBeNull();
  expect(JSON.stringify(h.events)).not.toContain("browser-complete");
  h.call("again", ["worker"], snapshot(`For example, ${mark}`));
  expect(h.latest().content.result).toBe(`For example, ${mark}`);
});

test("ordinary collaboration tools exclude errors, unrelated reports and thread identities", () => {
  const h = setup();
  h.call("failed", ["worker"], {
    status: "failed",
    prompt: "ask worker via parent",
    agentsStates: {
      worker: { status: "errored", message: "private failure" },
      foreign: { status: "completed", message: "unrelated" },
    },
  });
  h.call("pair", ["worker", "sibling"], { prompt: "ask worker and sibling" });
  h.start("worker");
  h.start("sibling");
  h.end("worker");
  h.call("read", ["worker"], snapshot("worker told parent about sibling"));
  expect(h.latest().content.result).toBe("… told … about …");
  expect(JSON.stringify(h.events)).not.toMatch(/private|unrelated|worker|parent|sibling/u);
});

test.each(["sendInput"])("%s keeps its receiver from start to completion", (tool) => {
  const h = setup();
  h.spawn("worker");
  h.call("operation", ["worker"], { tool }, "parent", "turn", true);
  h.end("worker");
  h.call("operation", ["worker"], snapshot("report", tool));
  expect(h.latest().content.result).toBe("report");
  expect(
    h.events.filter((e) => e.type === "item-changed" && e.content.kind === "tool"),
  ).toHaveLength(1);
});

test("an early completion keeps its parent report until the delayed spawn", () => {
  const h = setup();
  h.start("worker");
  h.end("worker");
  h.call("report", ["worker"], snapshot("done"));
  h.call("spawn", ["worker"]);
  expect(h.latest().content).toMatchObject({ status: "done", result: "done" });
});

test("only the parent can fill a report and a completed call cannot be replayed", () => {
  const h = setup();
  h.spawn("worker");
  h.spawn("sibling");
  h.end("worker");
  h.call("other", ["worker"], snapshot("wrong"), "sibling");
  h.call("once", ["worker"], { tool: "wait" });
  h.call("once", ["worker"], snapshot("duplicate"));
  expect(h.revisions().findLast((e) => e.content.status === "done")?.content.result).toBeNull();
  expect(h.events.filter((e) => e.type === "item-added" && e.content.kind === "tool")).toHaveLength(
    1,
  );
});

test("a refused main turn still drains the tracked child's early updates", () => {
  const h = setup();
  h.spawn("worker");
  h.finish();
  h.mapping.turnStarting();
  h.tokens("worker", 52);
  h.end("worker");
  h.spawn("foreign");
  h.mapping.turnRefused();
  expect(h.latest().content).toMatchObject({ status: "done", progress: { tokens: 52 } });
  expect(h.revisions().filter((e) => e.type === "item-added")).toHaveLength(1);
});

test("an unknown cumulative baseline cannot become the next run's usage", () => {
  const h = setup();
  h.spawn("worker");
  h.end("worker");
  h.start("worker", "second");
  h.tokens("worker", 200, "second");
  h.tool("worker", "search", "search", "second");
  h.end("worker", "completed", "second");
  expect(h.latest().content.progress).toBeNull();
  h.start("worker", "third");
  h.tokens("worker", 207, "third");
  expect(h.latest().content.progress?.tokens).toBe(7);
});

test("unrelated starts cannot displace a live or retired run identity", () => {
  const h = setup();
  h.spawn("worker");
  h.start("worker", "current");
  const count = h.events.length;
  for (let i = 0; i <= maxEarlyNotifications; i++) h.start("foreign" + i);
  h.start("worker");
  h.start("worker", "current");
  expect(h.events).toHaveLength(count);
});

test.each([10001])(
  "omission metadata and text saturate together for %i distinct omitted children",
  (count) => {
    const h = setup();
    for (let i = 0; i < 64; i++) h.spawn("shown" + i);
    for (let i = 0; i < count; i++) h.spawn("omitted" + i);
    h.finish();
    expect(h.events.filter((e) => "omittedSubagents" in e)).toMatchObject([
      { omittedSubagents: 10000, content: { text: "10000 subagents were omitted." } },
    ]);
  },
);

test("a stale completed snapshot cannot fill a replacement even if its reply follows the new end", () => {
  const h = setup();
  h.spawn("worker");
  h.end("worker");
  h.call("first", ["worker"], snapshot("previous"));
  h.start("worker", "next");
  h.call("early", ["worker"], { tool: "wait" }, "parent", "turn", true);
  h.end("worker", "completed", "next");
  h.call("early", ["worker"], snapshot("previous"));
  expect(h.latest().content.result).toBeNull();
  h.call("late", ["worker"], { tool: "wait" }, "parent", "turn", true);
  h.call("late", ["worker"], snapshot("new"));
  expect(h.latest().content.result).toBe("new");
});

test("invalid senders cannot contribute output to an ordinary collaboration tool", () => {
  const h = setup();
  h.call("invalid", ["worker"], { ...snapshot("private"), senderThreadId: "foreign" });
  expect(JSON.stringify(h.events)).not.toContain("private");
});

test("a candidate report must name the same receiver at both phases and come from the eventual parent", () => {
  const h = setup();
  h.spawn("sibling");
  for (const id of ["worker", "other"]) {
    h.start(id);
    h.end(id);
  }
  h.call("change", ["other"], { tool: "wait" }, "parent", "turn", true);
  h.call("change", ["worker"], snapshot("different"));
  h.call(
    "sibling",
    ["other"],
    { tool: "wait", agentsStates: { other: { status: "completed", message: "foreign" } } },
    "sibling",
  );
  h.call("spawn", ["worker", "other"]);
  const ends = h.revisions().filter((e) => e.content.status === "done");
  expect(ends.map((e) => e.content.result)).toEqual([null, null]);
});

function activity(
  h: ReturnType<typeof setup>,
  agentThreadId: unknown,
  kind = "started",
  extra: Fields = {},
  turnId = "turn",
) {
  h.notify("item/started", {
    threadId: "parent",
    turnId,
    item: { type: "subAgentActivity", id: "call", kind, agentThreadId, ...extra },
  });
}

test("activity binds each child once and tolerates either announcement order", () => {
  const h = setup();
  h.call("spawn", ["one"]);
  activity(h, "one");
  activity(h, "one");
  h.start("one");
  activity(h, "two");
  h.call("also", ["two"]);
  h.start("two");
  h.start("unknown");
  h.end("unknown");
  h.end("two", "failed");
  activity(h, "two", "completed");
  activity(h, "one", "other");
  activity(h, undefined, "completed");
  expect(h.drops).toHaveLength(2);
  expect(h.revisions().map((e) => [e.content.status, e.content.task])).toEqual([
    ["running", "Explore"],
    ["running", undefined],
    ["running", "Explore"],
    ["failed", "Explore"],
  ]);
  h.end("one", "interrupted");
  expect(h.latest().key).toBe(h.revisions()[0]!.key);
  expect(h.latest().content.status).toBe("stopped");
  h.finish();
  expect(h.events.filter((e) => e.type === "item-added")).toHaveLength(2);
});

test("the turn summary alone finishes an activity and replay cannot reopen it", () => {
  const h = setup();
  activity(h, "one", "started", { agentPath: "/root/" + "a".repeat(101), model: "b".repeat(1001) });
  expect(h.latest().content).toMatchObject({
    name: "a".repeat(99) + "…",
    description: "b".repeat(999) + "…",
  });
  h.start("one");
  const finish = () =>
    h.notify("turn/completed", {
      threadId: "one",
      turn: {
        id: "run",
        status: "completed",
        items: [
          { type: "agentMessage", text: "private", phase: "commentary" },
          { type: "agentMessage", text: "OK", phase: "final_answer" },
          { type: "agentMessage", text: '::note{id="done"}', phase: "final_answer" },
        ],
      },
    });
  finish();
  expect(h.latest().content).toMatchObject({ status: "done", result: "OK" });
  h.finish();
  h.next("again");
  activity(h, "one", "started", {}, "again");
  h.start("one");
  finish();
  activity(h, "one", "completed", {}, "again");
  expect(h.revisions()).toHaveLength(2);
});

test("an announced child with a confirmed turn keeps running after its parent finishes", () => {
  const h = setup();
  activity(h, "worker");
  h.start("worker");
  const { key } = h.latest();
  h.finish();
  expect(h.latest().content.status).toBe("running");
  expect(h.mapping.subagents.background).toMatchObject([{ subagent: key }]);
  summary(h);
  expect(h.latest()).toMatchObject({ key, content: { status: "done", result: "OK" } });
  expect(h.mapping.subagents.background).toEqual([]);
});

test("a late completion announcement ends only the run from its parent turn", () => {
  const h = setup();
  activity(h, "worker");
  h.start("worker");
  const { key } = h.latest();
  h.finish();
  activity(h, "worker", "completed");
  expect(h.latest()).toMatchObject({ key, content: { status: "done" } });
  expect(h.mapping.subagents.background).toEqual([]);

  h.next("next");
  h.start("worker", "second");
  h.finish();
  activity(h, "worker", "completed");
  expect(h.latest().content.status).toBe("running");
  expect(h.mapping.subagents.background).toHaveLength(1);
  activity(h, "worker", "completed", {}, "next");
  expect(h.latest().content.status).toBe("done");
});

test("a child restarted between turns keeps its root for a late completion", () => {
  const h = setup();
  activity(h, "worker");
  h.start("worker", "first");
  h.end("worker", "completed", "first");
  h.finish();
  h.notify("turn/started", {
    threadId: "worker",
    turn: { id: "second", rootTurnId: "turn", status: "inProgress" },
  });
  activity(h, "worker", "completed");
  expect(h.mapping.subagents.background).toHaveLength(1);
  activity(h, "worker", "completed", { id: "subagent-completed-second" });
  expect(h.latest().content.status).toBe("done");
  expect(h.mapping.subagents.background).toEqual([]);
});

test("a completion before the child start leaves a later run working", () => {
  const h = setup();
  activity(h, "worker");
  activity(h, "worker", "completed", { id: "subagent-completed-first" });
  const first = h.latest();
  h.start("worker", "second");
  const second = h.latest();
  expect(second.content.status).toBe("running");
  expect(second.key).not.toBe(first.key);
  h.start("worker", "first");
  h.finish();
  expect(h.mapping.subagents.background).toMatchObject([{ subagent: second.key }]);
});

test.each(["before", "after"])(
  "a reused child needs its own completion %s the parent finishes",
  (when) => {
    const h = setup();
    activity(h, "worker");
    h.start("worker", "first");
    h.end("worker", "completed", "first");
    h.start("worker", "second");
    const { key } = h.latest();
    if (when === "after") h.finish();
    activity(h, "worker", "completed", { id: "subagent-completed-first" });
    expect(h.latest().content.status).toBe("running");
    activity(h, "worker", "completed");
    expect(h.latest().content.status).toBe("running");
    if (when === "after") expect(h.mapping.subagents.background).toMatchObject([{ subagent: key }]);
    activity(h, "worker", "completed", { id: "subagent-completed-second" });
    expect(h.latest()).toMatchObject({ key, content: { status: "done" } });
    expect(h.mapping.subagents.background).toEqual([]);
  },
);

test("a completion announcement settles immediately and an unfinished activity stops at parent end", () => {
  const h = setup();
  activity(h, "one");
  activity(h, "one", "completed");
  expect(h.latest().content).toMatchObject({ status: "done", result: null });
  activity(h, "two");
  h.finish();
  expect(h.latest().content.status).toBe("stopped");
});

function summary(
  h: ReturnType<typeof setup>,
  threadId = "worker",
  extra: Fields = {},
  method = "turn/completed",
) {
  h.notify(method, {
    threadId,
    turn: {
      id: "run",
      status: "completed",
      items: [{ type: "agentMessage", phase: "final_answer", text: "OK" }],
      ...extra,
    },
  });
}

test.each([
  ["failed", "failed"],
  ["interrupted", "stopped"],
])("the child turn corrects an announced completion to %s", (status, expected) => {
  const h = setup();
  activity(h, "worker");
  h.start("worker");
  activity(h, "worker", "completed");
  const done = h.latest();
  expect(done.content.status).toBe("done");
  summary(h, "worker", { status });
  expect(h.latest()).toMatchObject({ key: done.key, content: { status: expected, result: null } });
  summary(h);
  activity(h, "worker", "completed");
  expect(h.revisions()).toHaveLength(3);
});

test("early answers and activity fields are cleaned and bounded before pairing", () => {
  const h = setup();
  h.start("worker");
  const message = { type: "agentMessage", phase: "final_answer" };
  summary(h, "worker", {
    items: [
      { ...message, text: "first" },
      { ...message, text: "parent\n" + "x".repeat(16000) },
      { ...message, text: 1 },
      { ...message, type: "other", text: "wrong" },
      { ...message, phase: "commentary", text: "private" },
    ],
  });
  activity(h, "worker", "started", {
    agentPath: "/root/worker\n" + "z".repeat(100),
    model: "parent\t" + "y".repeat(1000),
  });
  expect(h.latest().content).toMatchObject({
    status: "done",
    name: "… " + "z".repeat(97) + "…",
    description: "… " + "y".repeat(997) + "…",
    result: "…\n" + "x".repeat(15997) + "…",
    resultCut: true,
  });
});

test("only a matching child turn can contribute a final answer", () => {
  const h = setup();
  h.spawn("legacy");
  summary(h, "legacy");
  expect(h.latest().content.result).toBeNull();
  activity(h, "worker");
  h.start("worker");
  summary(h, "worker", {}, "turn/updated");
  h.notify("turn/completed", { threadId: "worker", turn: null });
  expect(h.drops).not.toContain("a notification from Codex that could not be mapped");
  summary(h, "worker", { id: "other" });
  summary(h, "worker", { status: "unknown" });
  expect(h.latest().content.status).toBe("running");
  summary(h, "worker", { items: undefined });
  expect(h.latest().content).toMatchObject({ status: "done", result: null });
  summary(h);
  expect(h.latest().content.result).toBe("OK");
  summary(h, "worker", { status: "failed" });
  expect(h.latest().content.status).toBe("done");
});

test("a different explicit root cannot bind or finish an activity", () => {
  const h = setup();
  activity(h, "worker");
  h.notify("turn/started", {
    threadId: "worker",
    turn: { id: "old", rootTurnId: "previous", status: "inProgress" },
  });
  summary(h, "worker", { id: "old", rootTurnId: "previous" });
  expect(h.revisions()).toHaveLength(1);
  h.start("worker");
  summary(h, "worker", { rootTurnId: "previous" });
  expect(h.revisions()).toHaveLength(1);
  summary(h, "worker", { rootTurnId: "turn" });
  expect(h.revisions().map((r) => r.content.status)).toEqual(["running", "done"]);
  expect(h.latest().content.result).toBe("OK");
});

test("a completed item can open a child and its turn can finish without a start", () => {
  const h = setup();
  h.notify("item/completed", {
    threadId: "parent",
    turnId: "turn",
    item: { id: "call", type: "subAgentActivity", agentThreadId: "worker", kind: "started" },
  });
  expect(h.latest().content.status).toBe("running");
  summary(h);
  expect(h.latest().content).toMatchObject({ status: "done", result: "OK" });
  h.start("worker");
  expect(h.revisions()).toHaveLength(2);
});

test("activity confirms a completed turn that had no start", () => {
  const h = setup();
  summary(h);
  expect(h.revisions()).toEqual([]);
  activity(h, "worker");
  expect(h.latest().content).toMatchObject({ status: "done", result: "OK" });
  h.finish();
  expect(h.latest().content.status).toBe("done");
});

test.each([
  ["wait", "run", "early result"],
  ["wait", "old", "OK"],
  ["spawnAgent", "run", "early result"],
  ["spawnAgent", "old", "OK"],
])("a %s report for turn %s survives only a matching start", (tool, id, expected) => {
  const h = setup();
  summary(h, "worker", { id });
  h.call("report", ["worker"], snapshot("early result", tool));
  h.start("worker");
  activity(h, "worker");
  summary(h);
  expect(h.latest().content.result).toBe(expected);
});

test("completed activity for an earlier turn cannot end a newly paired turn", () => {
  const h = setup();
  summary(h, "worker", { id: "old" });
  activity(h, "worker", "completed");
  h.start("worker");
  h.call("spawn", ["worker"]);
  expect(h.latest().content.status).toBe("running");
});

test("a wait begun after a turn summary can supply the activity report", () => {
  const h = setup();
  summary(h);
  h.call("report", ["worker"], { tool: "wait" }, "parent", "turn", true);
  h.call("report", ["worker"], snapshot("done"));
  activity(h, "worker");
  expect(h.latest().content.result).toBe("done");
});

test("activity keeps the parent's earlier wait report before a delayed spawn", () => {
  const h = setup();
  h.start("worker");
  h.end("worker");
  h.call("report", ["worker"], snapshot("done"));
  activity(h, "worker");
  h.call("spawn", ["worker"]);
  summary(h);
  expect(h.latest().content).toMatchObject({ status: "done", result: "done" });
});

test("an empty spawn report leaves room for the activity's final answer", () => {
  const h = setup();
  h.start("worker");
  h.call("spawn", ["worker"], snapshot("", "spawnAgent"));
  summary(h);
  expect(h.latest().content.result).toBeNull();
  activity(h, "worker");
  expect(h.latest().content.result).toBe("OK");
});

test("a closing activity can precede the opening or finish a spawn alone", () => {
  const h = setup();
  activity(h, "worker", "completed");
  activity(h, "worker");
  expect(h.latest().content.status).toBe("done");
  h.spawn("other");
  const spawn = h.latest();
  activity(h, "other", "completed");
  expect(h.latest()).toMatchObject({ key: spawn.key, content: { status: "done" } });
});

test.each(["started", "completed"])(
  "%s activity recovers an early final answer on a paired spawn without a report",
  (kind) => {
    const h = setup();
    h.start("worker");
    summary(h);
    h.call("spawn", ["worker"]);
    const { key, content } = h.latest();
    expect(content.result).toBeNull();
    activity(h, "worker", kind);
    expect(h.latest()).toMatchObject({ key, content: { status: "done", result: "OK" } });
  },
);

test("activity recovers an answer received after the spawn was paired", () => {
  const h = setup();
  h.start("worker");
  h.call("spawn", ["worker"]);
  summary(h);
  expect(h.latest().content.result).toBeNull();
  activity(h, "worker");
  expect(h.latest().content.result).toBe("OK");
});

test("a spawn inherits a completed activity and its earlier answer", () => {
  const h = setup();
  h.start("worker");
  summary(h);
  activity(h, "worker", "completed");
  h.call("spawn", ["worker"]);
  expect(h.latest().content).toMatchObject({ status: "done", result: "OK" });
});

test("a paired spawn keeps its report when an activity-backed turn ends", () => {
  const h = setup();
  h.start("worker");
  h.call("spawn", ["worker"], snapshot("report", "spawnAgent"));
  activity(h, "worker");
  summary(h);
  expect(h.latest().content.result).toBe("report");
});

test("activity fills a paired spawn's fields on the existing row", () => {
  const h = setup();
  h.spawn("worker");
  const key = h.latest().key;
  const fields = { agentPath: "/root/analyst", model: "small" };
  activity(h, "worker", "started", fields);
  activity(h, "worker", "started", fields);
  expect(h.revisions()).toHaveLength(2);
  expect(h.latest()).toMatchObject({ key, content: { name: "analyst", description: "small" } });
});

test("activity excludes malformed, parent, lookup, invalid, ambiguous and foreign children", () => {
  const h = setup();
  h.mapping.subagents.exclude("lookup");
  for (const id of ["bad id", "parent", "lookup"]) activity(h, id);
  expect(h.drops).toHaveLength(3);
  h.notify("thread/started", { thread: { id: "invalid", parentThreadId: "invalid" } });
  h.notify("thread/started", { thread: { id: "foreign", parentThreadId: "outside" } });
  h.start("ambiguous");
  h.start("ambiguous", "another");
  h.start("outer");
  h.call("nested", ["waiting"], {}, "outer");
  for (const id of ["invalid", "ambiguous", "foreign", "waiting"]) activity(h, id);
  expect(h.revisions()).toEqual([]);
  h.call("outer", ["outer"]);
  h.spawn("sibling");
  h.call("child", ["nested"], {}, "sibling");
  h.start("nested");
  const before = h.revisions();
  activity(h, "nested", "started", { agentPath: "/root/unrelated" });
  activity(h, "nested", "completed");
  expect(h.revisions()).toEqual(before);
  h.finish();
  h.next("later");
  activity(h, "sibling", "completed", {}, "later");
  expect(h.revisions()).toEqual(before);
});

test("child steps retain their start order through a wait, a parent reply and late completion", () => {
  const h = setup();
  h.start("worker");
  function command(phase: string, id: string, path: string, status = "inProgress") {
    h.notify("item/" + phase, {
      threadId: "worker",
      turnId: "run",
      item: {
        id,
        type: "commandExecution",
        status,
        command: "private input",
        commandActions: [{ type: "read", path }],
        aggregatedOutput: "private output",
      },
    });
  }
  command("started", "first-call", "first.ts");
  h.call("spawn", ["worker"], { prompt: "Review both files" });
  h.call("pause", ["worker"], { tool: "wait" }, "parent", "turn", true);
  expect(h.latest().content.awaited).toBe(true);
  command("started", "other-call", "other.ts");
  command("completed", "other-call", "other.ts", "failed");
  h.finish();
  expect(h.latest().content.awaited).toBeUndefined();
  h.end("worker");
  expect(h.latest().content.steps).toEqual([
    { label: "Read first.ts", status: "stopped" },
    { label: "Read other.ts", status: "failed" },
  ]);
  command("completed", "first-call", "first.ts", "completed");
  expect(h.latest().content.steps?.[0]?.status).toBe("done");
  expect(JSON.stringify(h.revisions())).not.toMatch(/private|first-call|other-call/);
  h.start("worker", "again");
  expect(h.latest().content.steps).toBeUndefined();
  h.end("worker", "completed", "again");
});
