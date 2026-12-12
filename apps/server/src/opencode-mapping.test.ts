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
