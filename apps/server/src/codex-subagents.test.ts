import { maxItemBytes, subagentSchema } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { CodexMapping, maxEarlyLength, maxEarlyNotifications } from "./codex-mapping.ts";
import type { Fields } from "./codex-rpc.ts";
import { TestClock } from "./test-sessions.ts";

function setup(early = false) {
  const clock = new TestClock();
  const events: AdapterEvent[] = [];
  const drops: string[] = [];
  const mapping = new CodexMapping({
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
  expect(h.latest().content.result).toBe("old");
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
  expect(h.events.at(-2)).toMatchObject({ content: { text: "1 subagent was omitted." } });
  h.start("child0", "idle");
  h.next("second");
  h.spawn("excess");
  h.end("child1");
  h.spawn("replacement");
  h.finish();
  expect(h.events.at(-2)).toMatchObject({ content: { text: "1 subagent was omitted." } });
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

test("each replacement consumes one place during a turn, idle runs consume none", () => {
  const h = setup();
  h.spawn("worker");
  h.finish();
  for (let i = 0; i < 65; i++) h.start("worker", "idle" + i);
  h.next("new");
  for (let i = 0; i < 65; i++) h.start("worker", "turn" + i);
  h.finish();
  expect(
    h.events.filter((e) => e.type === "item-added" && e.content.kind === "subagent"),
  ).toHaveLength(65);
  expect(h.events.at(-2)).toMatchObject({ content: { text: "1 subagent was omitted." } });
});

test("only 64 spawn starts are held, and only 64 early children are paired", () => {
  const h = setup();
  for (let i = 0; i < 65; i++) h.call("pending" + i, [], {}, "parent", "turn", true);
  expect(h.events).toHaveLength(1);
  h.finish();
  expect(h.events.filter((e) => e.type === "item-added")).toHaveLength(65);
  h.next("next");
  for (let i = 0; i < 65; i++) h.start("worker" + i);
  h.call("receivers", ["worker64", "worker63"]);
  h.finish();
  expect(h.revisions()).toHaveLength(1);
  expect(h.events.at(-2)).toMatchObject({ content: { text: "1 subagent was omitted." } });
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

test("child evidence shares the same ordered early queue and entry limit as main events", () => {
  const h = setup(true);
  h.start("worker");
  for (let i = 1; i < maxEarlyNotifications; i++) h.tokens("worker", i);
  expect(h.drops).toEqual([]);
  h.call("spawn", ["worker"]);
  expect(h.drops).toHaveLength(1);
  h.mapping.turnStarted("turn");
  h.finish();
  expect(h.revisions()).toHaveLength(0);
});

test("the shared early queue counts UTF-16 units across child and main notifications", () => {
  const h = setup(true);
  const small = { threadId: "worker", turn: { id: "run", status: "inProgress" } };
  h.notify("turn/started", small);
  const total = maxEarlyLength - JSON.stringify(small).length;
  for (let i = 0; i < 3; i++) {
    const event = {
      threadId: "worker",
      turnId: "run",
      item: { type: "agentMessage", id: String(i), text: "" },
    };
    event.item.text = "x".repeat(Math.floor((total + i) / 3) - JSON.stringify(event).length);
    h.notify("item/completed", event);
  }
  expect(h.drops).toHaveLength(0);
  h.call("spawn", ["worker"]);
  expect(h.drops).toHaveLength(2);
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
  for (const [id, subagent] of [
    ["conflict", { thread_spawn: { parent_thread_id: "different" } }],
    ["review", "review"],
    ["valid", { thread_spawn: { parent_thread_id: "parent", agent_nickname: "Scout" } }],
  ] as const) {
    h.notify("thread/started", { thread: { id, parentThreadId: "parent", source: { subagent } } });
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

test.each(["sendInput", "closeAgent", "wait"])("%s alone neither starts nor ends a run", (tool) => {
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
