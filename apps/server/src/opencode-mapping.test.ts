import { itemContentSchema, maxItemBytes, type Tool } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { jsonBytes, maxContentBytes, maxOtherStringLength } from "./item-size.ts";
import { OpenCodeTurn } from "./opencode-mapping.ts";

const model = { id: "sample", providerID: "test" };
const message = { assistantMessageID: "msg_1" };
const part = { ...message, ordinal: 0 };
const call = { ...message, id: "call", executed: true };
const content = [
  { type: "text", text: "first" },
  { type: "file", uri: "file:///example", mime: "text/plain" },
  { type: "text", text: "last" },
];
const error = { type: "tool", message: "Failed." };
const completed = { created: 1, completed: 2 };
const idle = { type: "idle", outcome: "succeeded" };
const done = { type: "turn-ended", outcome: "done" };

function run() {
  const events: AdapterEvent[] = [];
  const drops: string[] = [];
  const logs: string[] = [];
  const turn = new OpenCodeTurn({
    report(event) {
      if (event.type === "item-added" || event.type === "item-changed")
        itemContentSchema.parse(event.content);
      events.push(event);
    },
    drop: (reason) => drops.push(reason),
    log: (line) => logs.push(line),
  });
  function send(type: string, data: Record<string, unknown> = {}) {
    turn.event("session." + type, { sessionID: "ses_1", ...data });
  }
  function start(name: string, input: Record<string, unknown>) {
    send("tool.input.started", { ...call, name });
    send("tool.called", { ...call, input });
  }
  function lastTool(): Tool {
    const last = events.at(-1);
    if (last?.type !== "item-changed" && last?.type !== "item-added")
      throw new Error("Expected an item");
    const result = itemContentSchema.parse(last.content);
    if (result.kind !== "tool") throw new Error("Expected a tool");
    return result.tool;
  }
  return { turn, events, drops, logs, send, start, lastTool };
}

function snapshot(parts: unknown[], time: { created: number; completed?: number } = completed) {
  return { id: "msg_1", type: "assistant", model, time, content: parts };
}

test("text and reasoning use independent ordinals and finish with OpenCode's whole text", () => {
  const { send, events, drops } = run();
  send("step.started", { ...message, model });
  send("reasoning.started", part);
  send("reasoning.delta", { ...part, delta: "maybe" });
  send("reasoning.ended", { ...part, text: "sure" });
  send("text.started", part);
  send("text.delta", { ...part, delta: "a" });
  send("text.delta", { ...part, delta: "b" });
  send("text.ended", { ...part, text: "abc" });
  send("text.ended", { ...part, ordinal: 1, text: "whole" });
  send("text.ended", { ...part, assistantMessageID: "msg_2", text: "new" });
  send("execution.succeeded");
  const agent = { kind: "agent", author: "OpenCode", model: "sample" };
  const thinking = { kind: "thinking" };
  expect(events).toMatchObject([
    { type: "item-added", content: { ...thinking, text: "", streaming: true } },
    { type: "text-appended", text: "maybe" },
    { type: "item-changed", content: { ...thinking, text: "sure", streaming: false } },
    { type: "item-added", content: { ...agent, text: "", streaming: true } },
    { type: "text-appended", text: "a" },
    { type: "text-appended", text: "b" },
    { type: "item-changed", content: { ...agent, text: "abc", streaming: false } },
    { type: "item-added", content: { ...agent, text: "whole", streaming: false } },
    { type: "item-added", content: { ...agent, model: null, text: "new", streaming: false } },
    done,
  ]);
  const keys = events.flatMap((e) => ("key" in e ? [e.key] : []));
  expect(keys).toEqual([
    keys[0],
    keys[0],
    keys[0],
    keys[3],
    keys[3],
    keys[3],
    keys[3],
    keys[7],
    keys[8],
  ]);
  expect(new Set(keys).size).toBe(4);
  expect(drops).toEqual([]);
});

test("another turn can use the same ordinal and call id without reusing either key", () => {
  const keys = ["msg_1", "msg_2"].flatMap((assistantMessageID) => {
    const { events, send } = run();
    send("text.ended", { assistantMessageID, ordinal: 0, text: "reply" });
    send("tool.input.started", { assistantMessageID, id: "same", name: "shell" });
    send("execution.interrupted", { reason: "user" });
    return events.flatMap((e) => ("key" in e ? [e.key] : []));
  });
  expect(new Set(keys).size).toBe(4);
});

test.each([
  ["shell", { command: "pwd" }, { kind: "command", command: "pwd", exitCode: 4 }],
  ["bash", { command: "pwd" }, { kind: "command", command: "pwd", exitCode: 4 }],
  ["read", { path: "file" }, { kind: "read", path: "file", lines: null }],
  ["grep", { pattern: "word", path: "src" }, { kind: "search", query: "word", path: "src" }],
  ["glob", { pattern: "*.ts" }, { kind: "search", query: "*.ts", path: null }],
  ["list", { path: "." }, { kind: "search", query: "", path: "." }],
  ["webfetch", { url: "https://example.org/" }, { kind: "fetch", url: "https://example.org/" }],
  ["websearch", { query: "news" }, { kind: "search", query: "news", path: null }],
  [
    "subagent",
    { prompt: "check" },
    { kind: "other", name: "subagent", input: '{"prompt":"check"}' },
  ],
  ["mcp_example", { a: 1 }, { kind: "other", name: "mcp_example", input: '{"a":1}' }],
] as const)("%s keeps its kind from pending input to completion", (name, input, expected) => {
  const { send, events, drops, lastTool } = run();
  send("tool.input.started", { ...call, name });
  send("tool.input.delta", { ...call, delta: "{" });
  send("tool.input.ended", { ...call, text: JSON.stringify(input) });
  send("tool.called", { ...call, input });
  send("tool.progress", { ...call, metadata: { done: 1 } });
  send("tool.success", { ...call, content, metadata: { exit: 4, truncated: true } });
  expect(events).toMatchObject([
    {
      type: "item-added",
      content: { kind: "tool", status: "running", tool: { kind: expected.kind } },
    },
    { type: "item-changed", content: { status: "running" } },
    { type: "item-changed", content: { status: "done", tool: expected } },
  ]);
  expect(new Set(events.flatMap((e) => ("key" in e ? [e.key] : []))).size).toBe(1);
  if (expected.kind !== "read")
    expect(lastTool()).toMatchObject({ output: "first\nlast", outputTruncated: true });
  expect(drops).toEqual([]);
});

test("a failed tool shows the error as output", () => {
  const { start, send, events } = run();
  start("shell", { command: "pwd" });
  send("tool.failed", { ...call, error });
  expect(events.at(-1)).toMatchObject({
    content: { status: "failed", tool: { kind: "command", output: "Failed.", exitCode: null } },
  });
});

test("an OpenCode todowrite call reports the plan, leaving out cancelled steps", () => {
  const { start, events } = run();
  start("todowrite", {
    todos: [
      { content: "Read the queue", status: "completed" },
      { content: "Batch requests", status: "in_progress" },
      { content: "Old idea", status: "cancelled" },
      { content: "Add a test", status: "pending" },
    ],
  });
  expect(events.filter((event) => event.type === "plan")).toEqual([
    {
      type: "plan",
      steps: [
        { text: "Read the queue", state: "done" },
        { text: "Batch requests", state: "doing" },
        { text: "Add a test", state: "todo" },
      ],
    },
  ]);
  start("shell", { command: "pwd" });
  expect(events.filter((event) => event.type === "plan")).toHaveLength(1);
});

test("the timeline receives whole text and whole output, including the tail past its size limit", () => {
  const { start, send, events, lastTool } = run();
  const whole = "x".repeat(maxItemBytes) + "last";
  send("text.ended", { ...part, text: whole });
  expect(events[0]).toMatchObject({ content: { text: whole } });
  start("shell", { command: "pwd" });
  send("tool.success", { ...call, content: [{ type: "text", text: whole }] });
  expect(lastTool()).toMatchObject({ output: whole, outputTruncated: false });
});

test("an edit uses the reported file and patch over earlier input", () => {
  const { start, send, lastTool, logs } = run();
  start("edit", { path: "a", oldString: "old", newString: "new" });
  expect(lastTool()).toMatchObject({
    changes: [
      {
        path: "a",
        hunks: [
          {
            lines: [
              { kind: "removed", text: "old" },
              { kind: "added", text: "new" },
            ],
          },
        ],
      },
    ],
  });
  const files = [{ file: "dir/a", status: "modified", patch: "@@ -4 +4 @@\n-old\n+updated\n" }];
  send("tool.success", { ...call, content, metadata: { files } });
  expect(lastTool()).toMatchObject({
    changes: [
      {
        path: "dir/a",
        hunks: [
          {
            oldStart: 4,
            newStart: 4,
            lines: [
              { kind: "removed", text: "old" },
              { kind: "added", text: "updated" },
            ],
          },
        ],
      },
    ],
  });
  expect(logs).toEqual([]);
});

test("the changes of a patch preserve file order and report unreadable diffs once", () => {
  const { start, send, lastTool, logs } = run();
  start("patch", {
    patchText:
      "*** Begin Patch\n*** Add File: a\n*** Update File: b\n*** Delete File: c\n*** End Patch",
  });
  expect(lastTool()).toMatchObject({
    changes: [
      { path: "a", change: "added" },
      { path: "b", change: "modified" },
      { path: "c", change: "deleted" },
    ],
  });
  const files = [
    { file: "a", status: "added", patch: "@@ -0,0 +1 @@\n+abc\n" },
    { file: "b", status: "modified", patch: "private data" },
    { file: "c", status: "deleted", patch: "@@ -999999999999999999 +1 @@\n-oops\n" },
  ];
  send("tool.success", { ...call, content, metadata: { files } });
  expect(lastTool()).toMatchObject({
    changes: [
      { path: "a", change: "added", hunks: [{ lines: [{ kind: "added", text: "abc" }] }] },
      { path: "b", change: "modified", hunks: [] },
      { path: "c", change: "deleted", hunks: [] },
    ],
  });
  expect(logs).toEqual(["Whaleshark could not read a diff from OpenCode."]);
});

test("a write of many short lines keeps the beginning and counts all omissions", () => {
  const { start, lastTool, events } = run();
  const length = 50_000;
  start("write", { path: "a", content: "first\n" + "\n".repeat(length) });
  expect(jsonBytes(events.at(-1))).toBeLessThan(maxItemBytes);
  const tool = lastTool();
  if (tool.kind !== "edit") throw new Error("Expected an edit");
  const file = tool.changes[0];
  expect(file).toMatchObject({ path: "a", change: "added" });
  const lines = file.hunks?.[0].lines ?? [];
  expect(lines[0]).toEqual({ kind: "added", text: "first" });
  expect(file.linesOmitted).toBeGreaterThan(0);
  expect(lines.length + file.linesOmitted).toBe(length + 1);
});

test("unbounded JSON input is cut before the call is kept and reported", () => {
  const { start, lastTool } = run();
  start("other", { data: "x".repeat(maxOtherStringLength) });
  const tool = lastTool();
  if (tool.kind !== "other") throw new Error("Expected a fallback tool");
  expect(tool.input).toHaveLength(maxOtherStringLength);
  expect(tool.input?.endsWith("…")).toBe(true);
});

test.each([
  ["execution.succeeded", {}, { outcome: "done" }],
  ["idle", {}, { outcome: "done" }],
  ["execution.interrupted", { reason: "user" }, { outcome: "interrupted" }],
  ["execution.failed", { error }, { outcome: "failed", error: error.message }],
  [
    "execution.failed",
    { error: { ...error, message: "" } },
    { outcome: "failed", error: "OpenCode reported an error." },
  ],
  [
    "execution.failed",
    { error: { ...error, message: "x".repeat(2001) } },
    { outcome: "failed", error: "x".repeat(1999) + "…" },
  ],
] as const)("%s ends the turn exactly once", (type, data, result) => {
  const { send, events, turn } = run();
  send(type, data);
  send("text.ended", { ...part, text: "late" });
  send("execution.failed", { error });
  turn.rebuild([idle]);
  turn.end({ outcome: "done" });
  expect(events).toEqual([{ type: "turn-ended", ...result }]);
});

test("malformed events are dropped separately, and no value is copied into a diagnostic", () => {
  const { events, send, drops } = run();
  const bad = "secret".repeat(500);
  const cases: [string, Record<string, unknown>][] = [
    [bad, {}],
    ["execution.interrupted", { reason: bad }],
    ["execution.interrupted", {}],
    ["execution.failed", { error: bad }],
    ["execution.failed", { error: { message: bad } }],
    ["execution.failed", { error: { type: bad, message: [] } }],
    ["step.started", { ...message, model: { id: "test" } }],
    ["text.delta", { ...part, delta: 1 }],
    ["reasoning.ended", { ...part, text: null }],
    ["text.ended", { ...part, ordinal: -1, text: bad }],
    ["text.ended", { ...part, ordinal: 0.5, text: bad }],
    ["text.ended", { ...part, assistantMessageID: "other", text: bad }],
    ["text.ended", { ...part, assistantMessageID: "msg_" + bad, text: bad }],
    ["tool.input.started", { ...call, id: "", name: "shell" }],
    ["tool.called", { ...call, input: {} }],
  ];
  for (const [type, data] of cases) send(type, data);
  expect(events).toEqual([]);
  expect(drops).toHaveLength(cases.length);
  expect(drops.join("")).not.toContain("secret");
  send("status");
  send("step.ended");
  send("inbox.delivered");
  send("text.ended", { ...part, text: "ok" });
  send("idle");
  expect(events).toMatchObject([{ content: { text: "ok" } }, done]);
  expect(drops).toHaveLength(cases.length);
});

test("a malformed result leaves the call running for a valid result", () => {
  const { send, events, drops, start } = run();
  start("shell", { command: "pwd" });
  for (const invalid of [
    { executed: "yes" },
    { content: null },
    { content: [] },
    { content: [{}] },
    { content: [{ type: "file", uri: "invalid" }] },
    { content: [{ type: "text", text: 2 }] },
    { metadata: [] },
  ]) {
    send("tool.success", { ...call, content, ...invalid });
  }
  expect(drops).toHaveLength(7);
  send("tool.success", { ...call, content });
  expect(events).toHaveLength(3);
  expect(events.at(-1)).toMatchObject({ content: { status: "done" } });
});

test("1,001 unfinished parts retain at most 1,000 items of at most one content budget each", () => {
  const { send, events, drops } = run();
  for (let i = 0; i <= 1000; i++)
    send("tool.input.started", { ...call, id: String(i), name: "shell" });
  expect(events).toHaveLength(1000);
  expect(drops).toHaveLength(1);
  expect(
    events.every((e) => e.type === "item-added" && jsonBytes(e.content) <= maxContentBytes),
  ).toBe(true);
  send("tool.called", { ...call, id: "0", input: { command: "pwd" } });
  send("tool.success", { ...call, id: "0", content });
  send("text.delta", { ...part, delta: "now" });
  expect(events.at(-1)).toMatchObject({ type: "text-appended", text: "now" });
  expect(drops).toHaveLength(1);
});

test("a rebuild replaces live parts, skips immutable items and adds missed items in order", () => {
  const { send, start, turn, events, drops } = run();
  send("reasoning.ended", { ...part, text: "thought" });
  send("text.delta", { ...part, delta: "par" });
  start("shell", { command: "pwd" });
  const liveKeys = events.flatMap((e) => (e.type === "item-added" ? [e.key] : []));
  const response = snapshot([
    { type: "reasoning", text: "thought" },
    { type: "text", text: "part" },
    {
      type: "tool",
      id: "call",
      name: "shell",
      state: { status: "completed", input: { command: "pwd" }, metadata: { exit: 0 }, content },
    },
    { type: "text", text: "more" },
    {
      type: "tool",
      id: "next",
      name: "read",
      state: { status: "error", input: { path: "missing" }, error },
    },
  ]);
  events.length = 0;
  turn.rebuild([{ type: "user", text: "ignored" }, response]);
  turn.rebuild([response, idle]);
  expect(events).toMatchObject([
    {
      type: "item-changed",
      key: liveKeys[1],
      content: { kind: "agent", text: "part", model: "sample", streaming: false },
    },
    {
      type: "item-changed",
      key: liveKeys[2],
      content: {
        status: "done",
        tool: { kind: "command", command: "pwd", output: "first\nlast", exitCode: 0 },
      },
    },
    { type: "item-added", content: { kind: "agent", text: "more", streaming: false } },
    { type: "item-added", content: { status: "failed", tool: { kind: "read", path: "missing" } } },
    done,
  ]);
  expect(drops).toEqual([]);
});

test("deltas buffered during the rebuild cannot double text OpenCode overlaid on the message", () => {
  const { send, turn, events, drops } = run();
  const snapshotText = snapshot([{ type: "text", text: "first" }], { created: 1 });
  turn.rebuild([snapshotText]);
  turn.event("session.text.delta", { ...part, delta: "first" }, true);
  send("text.ended", { ...part, text: "first and last" });
  send("text.ended", { ...part, text: "first and last" });
  send("idle");
  expect(events).toMatchObject([
    { type: "item-added", content: { streaming: true, text: "first" } },
    { type: "item-changed", content: { streaming: false, text: "first and last" } },
    done,
  ]);
  expect(drops).toEqual([]);
});

test.each(["text", "reasoning"])(
  "a %s replay crosses the page boundary and a second loss without repeating the prefix",
  (group) => {
    const { send, turn, events } = run();
    turn.rebuild([snapshot([{ type: group, text: "La" }], { created: 1 })]);
    turn.event("session." + group + ".delta", { ...part, delta: "L" }, true);
    send(group + ".delta", { ...part, delta: "as" });
    turn.rebuild([snapshot([{ type: group, text: "Last" }], { created: 1 })]);
    send(group + ".started", part);
    send(group + ".delta", { ...part, delta: "Last" });
    send(group + ".ended", { ...part, text: "Last" });
    send("idle");
    expect(events).toMatchObject([
      { type: "item-added", content: { text: "La" } },
      { type: "text-appended", text: "s" },
      { type: "item-changed", content: { text: "Last", streaming: true } },
      { type: "item-changed", content: { text: "Last", streaming: false } },
      done,
    ]);
  },
);

test("running tools recover before and after the call's arguments arrive", () => {
  const { turn, send, events, drops } = run();
  const pending = { type: "tool", id: "call", name: "shell" };
  turn.rebuild([
    snapshot([{ ...pending, state: { status: "streaming", input: "{" } }], { created: 1 }),
  ]);
  turn.rebuild([
    snapshot(
      [{ ...pending, state: { status: "running", input: { command: "pwd" }, metadata: {} } }],
      { created: 1 },
    ),
  ]);
  send("tool.input.started", { ...call, name: "shell" });
  send("tool.success", { ...call, content });
  send("tool.success", { ...call, content });
  turn.rebuild([{ type: "idle", outcome: "interrupted" }]);
  expect(events).toMatchObject([
    { type: "item-added", content: { status: "running", tool: { kind: "command" } } },
    { type: "item-changed", content: { status: "running", tool: { command: "pwd" } } },
    {
      type: "item-changed",
      content: { status: "done", tool: { command: "pwd", output: "first\nlast" } },
    },
    { type: "turn-ended", outcome: "interrupted" },
  ]);
  expect(drops).toEqual([]);
});

test("bad parts and messages do not discard the next recovered message", () => {
  const { turn, events, drops } = run();
  turn.rebuild([
    null,
    { type: "assistant", id: "msg_1" },
    snapshot([
      null,
      { type: "unknown" },
      { type: "tool", id: "bad", name: "shell", state: { status: "bad" } },
      { type: "text", text: "next" },
    ]),
    { type: "idle", outcome: "other" },
  ]);
  expect(drops).toHaveLength(6);
  turn.rebuild([
    { type: "idle", outcome: 0 },
    { type: "idle", outcome: "failed", error },
  ]);
  expect(events).toMatchObject([
    { type: "item-added", content: { text: "next" } },
    { type: "turn-ended", outcome: "failed", error: "Failed." },
  ]);
});

test("rebuilding stops at 1,000 parts and still settles the turn", () => {
  const { turn, events, drops } = run();
  turn.rebuild([
    snapshot(Array.from({ length: 1001 }, (_, i) => ({ type: "text", text: String(i) }))),
    { ...snapshot([{ type: "text", text: "not read" }]), id: "msg_2" },
    idle,
  ]);
  expect(events).toHaveLength(1001);
  expect(events.at(-2)).toMatchObject({ content: { text: "999" } });
  expect(events.at(-1)).toEqual(done);
  expect(drops).toHaveLength(1);
});

test.each(["text", "reasoning"])(
  "a partial snapshot keeps the longer %s and later deltas through interruption",
  (group) => {
    const { send, turn, events } = run();
    send(group + ".delta", { ...part, delta: "abcdef" });
    turn.rebuild([
      snapshot([{ type: group, text: group === "text" ? "abc" : "" }], { created: 1 }),
    ]);
    send(group + ".delta", { ...part, delta: "ghi" });
    send("execution.interrupted", { reason: "user" });
    let shown = "";
    for (const event of events) {
      if (event.type === "item-added" || event.type === "item-changed")
        shown = String(event.content.text);
      if (event.type === "text-appended") shown += event.text;
    }
    expect(shown).toBe("abcdefghi");
  },
);

test("a shorter end keeps the rebuilt text and the suffix after it", () => {
  const { send, turn, events } = run();
  turn.rebuild([snapshot([{ type: "text", text: "abcdef" }], { created: 1 })]);
  send("text.delta", { ...part, delta: "ghi" });
  send("text.ended", { ...part, text: "abc" });
  expect(events.at(-1)).toMatchObject({
    type: "item-changed",
    content: { text: "abcdefghi", streaming: false },
  });
});

test("rejects a patch with an invalid line inside the hunk", () => {
  const { start, send, lastTool, logs } = run();
  start("edit", { path: "a" });
  send("tool.success", {
    ...call,
    content,
    metadata: {
      files: [{ file: "a", status: "modified", patch: "@@ -1 +1 @@\n-old\ninvalid\n+new\n" }],
    },
  });
  expect(lastTool()).toMatchObject({ changes: [{ hunks: [] }] });
  expect(logs).toEqual(["Whaleshark could not read a diff from OpenCode."]);
});

test("a new delta matching the snapshot is kept when it arrived after paging", () => {
  const { send, turn, events } = run();
  turn.rebuild([snapshot([{ type: "text", text: "abc" }], { created: 1 })]);
  send("text.delta", { ...part, delta: "abc" });
  expect(events.at(-1)).toMatchObject({ type: "text-appended", text: "abc" });
});

test("the last running tool fits the item budget even with a large command", () => {
  const { start, events, lastTool } = run();
  start("shell", { command: "z".repeat(maxContentBytes + 1) });
  expect(jsonBytes(events.at(-1))).toBeLessThan(maxItemBytes);
  const tool = lastTool();
  if (tool.kind !== "command") throw new Error("Expected a command");
  expect(tool.command.length).toBeLessThanOrEqual(maxOtherStringLength);
});

test("a full set of open tools leaves no room for appended text without its own item", () => {
  const { send, events, drops } = run();
  for (let i = 0; i < 1000; i++)
    send("tool.input.started", { ...call, id: String(i), name: "shell" });
  send("text.delta", { ...part, delta: "excess" });
  expect(events).toHaveLength(1000);
  expect(drops).toEqual(["too many open OpenCode parts"]);
});

test("remembers at most the thousand finished keys a snapshot can repeat", () => {
  const { send, events } = run();
  const add = vi.spyOn(Set.prototype, "add");
  let kept = 0;
  try {
    for (let ordinal = 0; ordinal <= 1000; ordinal++)
      send("text.ended", { ...part, ordinal, text: "done" });
    kept = add.mock.calls.filter(
      ([key]) => typeof key === "string" && key.startsWith('["msg_1","text",'),
    ).length;
  } finally {
    add.mockRestore();
  }
  expect(kept).toBe(1000);
  expect(events).toHaveLength(1001);
});

test("a recovered message larger than the retained text budget stays whole through a shorter end", () => {
  const { turn, send, events } = run();
  const whole = "x".repeat(maxContentBytes + 1);
  turn.rebuild([snapshot([{ type: "text", text: whole }], { created: 1 })]);
  send("text.ended", { ...part, text: "shorter" });
  send("execution.succeeded");
  expect(events.map((event) => event.type)).toEqual(["item-added", "turn-ended"]);
  expect(events[0].type === "item-added" && events[0].content.text === whole).toBe(true);
});

test.each(["live", "rebuilt"])("a denial matches only its own failed tool in %s output", (mode) => {
  for (const [source, status] of [
    [{ messageID: "msg_1", id: "call" }, "declined"],
    [{ id: "call" }, "declined"],
    [{ messageID: "msg_2", id: "call" }, "failed"],
    [{ messageID: "msg_1", id: "other" }, "failed"],
    [undefined, "failed"],
  ] as const) {
    const { turn, events, start, send } = run();
    turn.declined(source);
    if (mode === "live") {
      start("shell", { command: "pwd" });
      send("tool.failed", { ...call, error });
    } else
      turn.rebuild([
        snapshot([
          {
            type: "tool",
            id: "call",
            name: "shell",
            state: { input: { command: "pwd" }, status: "error", error },
          },
        ]),
      ]);
    expect(events.at(-1)).toMatchObject({ content: { status } });
  }
});

const tokens = { input: 4, output: 3, reasoning: 2, cache: { read: 1, write: 5 } };
const figures = { tokens, cost: 0.0000025 };
const usage = {
  type: "usage",
  model: "test/sample",
  input: 4,
  output: 5,
  reasoning: 2,
  cacheRead: 1,
  cacheWrite: 5,
  cost: 3,
};

test("step figures replace recovered and live copies by message before the turn ends", () => {
  const { turn, send, events, drops } = run();
  send("step.started", { ...message, model });
  send("step.ended", { ...message, tokens, cost: 10 });
  turn.rebuild([{ ...snapshot([]), ...figures }]);
  send("step.started", { assistantMessageID: "msg_2", model });
  send("step.failed", { assistantMessageID: "msg_2", ...figures, error });
  turn.event("session.step.ended", { ...message, ...figures }, true);
  send("usage.updated", { ...figures, ...message });
  send("usage.recorded", { ...figures, source: "title" });
  send("execution.interrupted", { reason: "user" });
  send("step.ended", { ...message, tokens, cost: 10 });
  send("idle");
  expect(events).toEqual([
    { ...usage, input: 8, output: 10, reasoning: 4, cacheRead: 2, cacheWrite: 10, cost: 6 },
    { type: "turn-ended", outcome: "interrupted" },
  ]);
  expect(drops).toEqual([]);
});

test.each([
  { seq: 4, created: 3, expected: 21 },
  { seq: 6, created: 1, expected: 10 },
  { seq: undefined, created: 1, expected: 21 },
  { seq: undefined, created: 3, expected: 10 },
  { seq: undefined, created: undefined, expected: 21 },
])(
  "buffered figures with sequence $seq and time $created count once",
  ({ seq, created, expected }) => {
    const { turn, send, events } = run();
    turn.rebuild([{ ...snapshot([]), durable: { seq: 5 }, tokens: { ...tokens, input: 21 } }]);
    turn.event(
      "session.step.ended",
      { ...message, tokens: { ...tokens, input: 10 } },
      true,
      seq,
      created,
    );
    send("idle");
    expect(events).toEqual([{ ...usage, input: expected, cost: null }, done]);
  },
);

test("an unstamped step can finish incomplete history", () => {
  const { turn, send, events } = run();
  turn.rebuild([{ ...snapshot([], { created: 1 }), tokens: { ...tokens, input: 1 } }]);
  turn.event("session.step.ended", { ...message, ...figures }, true);
  send("idle");
  expect(events).toEqual([usage, done]);
});

test("an older buffered step cannot change the recovered model or price", () => {
  const { turn, send, events } = run();
  turn.rebuild([{ ...snapshot([]), seq: 4, ...figures }]);
  turn.event("session.step.started", { ...message, model: { ...model, id: "other" } }, true, 3, 4);
  turn.event("session.step.failed", { ...message, cost: 1 }, true, -1, 1);
  send("idle");
  expect(events).toEqual([usage, done]);
});

test("an invalid price alone supplies no figures", () => {
  const { send, events, drops } = run();
  send("step.failed", { ...message, cost: -1 });
  send("idle");
  expect(events).toEqual([done]);
  expect(drops).toEqual(["invalid OpenCode cost"]);
});

test("older history and late live steps cannot replace newer figures", () => {
  const { turn, send, events } = run();
  turn.event("session.step.ended", { ...message, ...figures }, false, 5, 3);
  turn.rebuild([{ ...snapshot([]), seq: 4, tokens: { ...tokens, input: 21 } }]);
  turn.event("session.step.failed", { ...message, tokens }, false, 3, 4);
  send("idle");
  expect(events).toEqual([usage, done]);
});

test("an assistant without token counts can still report its cost", () => {
  const { turn, events, drops } = run();
  turn.rebuild([{ ...snapshot([]), cost: 0.25 }, idle]);
  expect(events).toEqual([
    { ...usage, input: 0, output: 0, reasoning: null, cacheRead: 0, cacheWrite: 0, cost: 250000 },
    done,
  ]);
  expect(drops).toEqual([]);
});

test("a second report after settlement has no messages left to count", () => {
  const { turn, send, events } = run();
  send("step.ended", { ...message, ...figures });
  send("idle");
  turn.usage.report();
  expect(events).toEqual([{ ...usage, model: null }, done]);
});

test("one message cannot overflow the output count or exceed the price cap", () => {
  const { send, drops } = run();
  send("step.ended", { ...message, tokens: { ...tokens, output: Number.MAX_SAFE_INTEGER } });
  expect(drops).toEqual(["invalid OpenCode output count"]);
  send("step.ended", { ...message, tokens, cost: 1_000_000.000001 });
  expect(drops).toEqual(["invalid OpenCode output count", "invalid OpenCode cost"]);
});

test("missing figures, unknown models, zero and incomplete costs remain distinct", () => {
  const { turn, send, events, drops } = run();
  send("step.failed", { ...message, error });
  send("step.ended", { ...message, tokens: { ...tokens, reasoning: undefined }, cost: 0 });
  const id = "x".repeat(95);
  turn.rebuild([
    { ...snapshot([]), id: "msg_b", model: { ...model, id }, ...figures },
    { ...snapshot([]), id: "msg_c", model: { ...model, id }, tokens },
    { ...snapshot([]), id: "msg_d", model: { ...model, id: id + "x" }, ...figures },
    { ...snapshot([]), id: "msg_e", model },
    idle,
  ]);
  expect(events).toEqual([
    { ...usage, model: null, input: 8, output: 8, cacheRead: 2, cacheWrite: 10, reasoning: null },
    {
      ...usage,
      model: "test/" + id,
      input: 8,
      output: 10,
      cacheRead: 2,
      cacheWrite: 10,
      reasoning: 4,
      cost: null,
    },
    done,
  ]);
  expect(drops).toHaveLength(1);
});

test("unusable token counts never produce a usage row or leak into diagnostics", () => {
  const { send, events, drops } = run();
  for (const bad of [
    { input: -1 },
    { output: 0.1 },
    { reasoning: Infinity },
    { cache: { read: "private", write: 1 } },
    { cache: { read: 0, write: NaN } },
    { input: 2 ** 53 },
    { output: Number.MAX_SAFE_INTEGER },
  ])
    send("step.ended", { ...message, tokens: { ...tokens, ...bad }, cost: 0 });
  send("idle");
  expect(events).toEqual([done]);
  expect(drops).toHaveLength(7);
  expect(drops.join("")).not.toContain("private");
});

test("invalid costs preserve tokens without a reported price", () => {
  for (const cost of [-1, NaN, Infinity, "private", 1_000_000.000001]) {
    const { send, events, drops } = run();
    send("step.ended", { ...message, tokens, cost });
    send("idle");
    expect(events).toEqual([{ ...usage, model: null, cost: null }, done]);
    expect(drops).toHaveLength(1);
    expect(drops.join("")).not.toContain("private");
  }
});

test("the largest safe count and price fit, larger totals do not", () => {
  const maximum = { cost: 1_000_000, tokens: { ...tokens, input: Number.MAX_SAFE_INTEGER } };
  for (const extra of [undefined, figures, { ...figures, tokens: { ...tokens, input: 0 } }]) {
    const { send, events, drops } = run();
    send("step.ended", { ...message, ...maximum });
    if (extra) send("step.ended", { assistantMessageID: "msg_more", ...extra });
    send("idle");
    const row = { ...usage, model: null, input: Number.MAX_SAFE_INTEGER, cost: 1_000_000_000_000 };
    expect(events).toEqual(
      !extra
        ? [row, done]
        : extra.tokens.input
          ? [done]
          : [{ ...row, output: 10, reasoning: 4, cacheRead: 2, cacheWrite: 10, cost: null }, done],
    );
    expect(drops).toHaveLength(extra ? 1 : 0);
  }
});

test("the first thousand message ids stay replaceable, including a 1024-character id", () => {
  const { send, events, drops } = run();
  const first = "msg_" + "x".repeat(1020);
  send("step.ended", { assistantMessageID: first + "x", ...figures });
  send("step.ended", { assistantMessageID: first, tokens, cost: 1 });
  for (let i = 1; i <= 1000; i++)
    send("step.ended", { assistantMessageID: "msg_" + i, ...figures });
  send("step.ended", { assistantMessageID: first, ...figures });
  send("idle");
  expect(events).toEqual([
    {
      ...usage,
      model: null,
      input: 4000,
      output: 5000,
      reasoning: 2000,
      cacheRead: 1000,
      cacheWrite: 5000,
      cost: 3000,
    },
    done,
  ]);
  expect(drops).toHaveLength(2);
});

test("excess models share the last history row", () => {
  const { turn, events } = run();
  turn.rebuild([
    ...Array.from({ length: 34 }, (_, i) => ({
      ...snapshot([]),
      id: "msg_" + i,
      model: { ...model, id: String(i) },
      ...figures,
    })),
    idle,
  ]);
  expect(events).toHaveLength(33);
  expect(events[30]).toEqual({ ...usage, model: "test/30" });
  expect(events[31]).toMatchObject({ type: "usage", model: null, cost: 9, input: 12 });
});

test.each([
  "provider.quota",
  "provider.free-limit",
  "provider.budget-limit",
  "provider.model-budget-limit",
  "provider.go-limit",
  "provider.chatgpt-limit",
  "provider.chatgpt-workspace-limit",
])("only a failed execution or idle with %s carries a limit", (type) => {
  const { turn, events, send } = run();
  const created = 1800000000123;
  const failure = { type, message: "Stopped.\n", retryAfterMs: 5000 };
  send("step.failed", { ...message, error: failure });
  expect(events).toEqual([]);
  turn.event("session.execution.failed", { error: failure }, false, undefined, created);
  const expected = {
    type: "turn-ended",
    outcome: "failed",
    error: "Stopped. ",
    limit: { resetsAt: created + 5000 },
  };
  expect(events).toEqual([expected]);
  const recovered = run();
  recovered.turn.rebuild([{ type: "idle", outcome: "failed", time: { created }, error: failure }]);
  expect(recovered.events).toEqual([expected]);
});

test("a quota reset uses the error's dated reset before a retry delay and ignores prose", () => {
  for (const [body, retryAfterMs, resetsAt] of [
    ['{"error":{"resetsAt":"2026-01-01T00:00:00Z"}}', 5000, 1767225600000],
    ['{"resetsAt":"2026-01-01T01:00:00+01:00"}', undefined, 1767225600000],
    ['{"resetsAt":123}', -1, null],
    ["not JSON", 0.5, null],
    ['{"resetsAt":"yesterday"}', Number.MAX_SAFE_INTEGER, null],
    ['{"resetsAt":"1960-01-01T00:00:00Z"}', 0, 12],
    ["bad", 3888000001, null],
  ] as const) {
    const { turn, events } = run();
    turn.event(
      "session.execution.failed",
      {
        error: {
          type: "provider.quota",
          message: 'reset "resetsAt":"2026-01-01T00:00:00Z"',
          response: { body },
          retryAfterMs,
        },
      },
      false,
      undefined,
      12,
    );
    expect(events).toMatchObject([{ limit: { resetsAt } }]);
  }
});

test.each([
  "provider",
  "provider.rate-limit",
  "provider.auth",
  "output-limit",
  "provider.go-access",
])("a %s error is no quota signal", (type) => {
  const { send, events } = run();
  const message = "Quota exceeded. Usage limit reached.";
  send("execution.failed", { error: { type, message, status: 429, retryAfterMs: 10 } });
  expect(events).toEqual([{ type: "turn-ended", outcome: "failed", error: message }]);
});
