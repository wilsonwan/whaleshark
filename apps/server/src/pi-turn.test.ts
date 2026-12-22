import { plainText } from "./clean-text.ts";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { expect, test } from "vite-plus/test";
import { itemContentSchema } from "@whaleshark/protocol";
import type { AdapterEvent } from "./adapter.ts";
import { piHunks } from "./pi-diff.ts";
import { type Fields } from "./pi-rpc.ts";
import { PiTurn } from "./pi-turn.ts";

function fixture() {
  const events: AdapterEvent[] = [];
  const drops: string[] = [];
  const logs: string[] = [];
  const turn = new PiTurn(2, {
    clean: plainText,
    report: (event) => {
      if (event.type === "item-added" || event.type === "item-changed")
        itemContentSchema.parse(event.content);
      events.push(event);
    },
    drop: (line) => drops.push(line),
    log: (line) => logs.push(line),
  });
  const update = (type: string, fields: Fields = {}) =>
    turn.event({
      type: "message_update",
      assistantMessageEvent: { type, contentIndex: 0, ...fields },
    });
  return { turn, events, logs, drops, update };
}

test.each(["text", "thinking"])(
  "%s streams by block, with two authoritative replacements",
  (kind) => {
    const { turn, events, update } = fixture();
    for (const type of ["message_start", "message_end"])
      turn.event({ type, message: { role: "user" } });
    update(kind + "_start");
    expect(events).toEqual([]);
    update(kind + "_delta", { delta: "first" });
    update(kind + "_delta", { delta: " second" });
    update(kind + "_end", { content: "revised" });
    turn.event({
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: kind, [kind]: "final" }],
        stopReason: "stop",
      },
    });
    expect(events).toMatchObject([
      {
        type: "item-added",
        key: "2/0/0",
        content: { kind: kind === "text" ? "agent" : "thinking", text: "first", streaming: true },
      },
      { type: "text-appended", key: "2/0/0", text: " second" },
      { type: "item-changed", key: "2/0/0", content: { text: "revised", streaming: true } },
      { type: "item-changed", key: "2/0/0", content: { text: "final", streaming: false } },
    ]);
    update(kind + "_delta", { delta: "third" });
    expect(events.at(-1)).toMatchObject({ key: "2/1/0" });
  },
);

test("only complete calls start tools, partial results append until a final result replaces them", () => {
  const { turn, events, update } = fixture();
  const base = { toolCallId: "x", toolName: "custom" };
  update("toolcall_start", { id: "x", toolName: "custom" });
  update("toolcall_delta", { delta: "ignored" });
  expect(events).toHaveLength(0);
  update("toolcall_end", { toolCall: { name: "custom", arguments: { id: 42 }, id: "x" } });
  turn.event({ type: "tool_execution_start", ...base, args: { id: 42 } });
  turn.event({
    type: "tool_execution_update",
    ...base,
    partialResult: { content: [{ type: "text", text: "partial" }] },
  });
  const end = {
    type: "tool_execution_end",
    ...base,
    isError: true,
    result: {
      content: [
        { type: "text", text: "result" },
        { type: "image", data: "not displayed" },
      ],
    },
  };
  expect(turn.event({ ...end, toolCallId: "another" })).toBe(false);
  expect(turn.event({ ...end, isError: 1 })).toBe(false);
  expect(turn.event(end)).toBe(true);
  expect(turn.event(end)).toBe(false);
  expect(events).toMatchObject([
    {
      type: "item-added",
      key: "2/tool/x",
      content: { status: "running", tool: { kind: "other", name: "custom", input: '{"id":42}' } },
    },
    { type: "text-appended", key: "2/tool/x", text: "partial" },
    {
      type: "item-changed",
      key: "2/tool/x",
      content: { status: "failed", tool: { output: "result\n[image]" } },
    },
  ]);
});

test("execution starts work without a toolcall and maps built-in argument names", () => {
  const { turn, events } = fixture();
  const tool = (toolName: string, args: Fields, expected: Fields, details = {} as Fields) => {
    const base = { toolName, toolCallId: toolName };
    expect(turn.event({ ...base, type: "tool_execution_start", args })).toBe(true);
    expect(
      turn.event({
        ...base,
        type: "tool_execution_end",
        result: { content: [{ type: "text", text: "out" }], details },
        isError: false,
      }),
    ).toBe(true);
    expect(events.at(-1)).toMatchObject({ content: { status: "done", tool: expected } });
  };
  tool(
    "bash",
    { command: "ls" },
    { kind: "command", command: "ls", exitCode: null, output: "out" },
  );
  tool(
    "write",
    { path: "x", content: "a" },
    { changes: [{ path: "x", change: "added", hunks: [] }] },
    { created: true },
  );
  tool("read", { path: "x", offset: 1 }, { kind: "read", path: "x", lines: null });
  tool(
    "grep",
    { pattern: "a", path: "x" },
    { kind: "search", query: "a", path: "x", output: "out" },
  );
  tool("find", { pattern: "*" }, { kind: "search", query: "*", path: null });
  tool("ls", {}, { kind: "search", query: "ls", path: null });
  tool(
    "edit",
    {
      path: "x",
      edits: [
        { oldText: "a", newText: "b" },
        { oldText: "c", newText: "d" },
      ],
    },
    {
      changes: [
        { path: "x", change: "modified" },
        { path: "x", change: "modified" },
      ],
    },
    { created: true },
  );
});

test("malformed, unknown and unmapped records do not add items", () => {
  const { turn, events, update, logs } = fixture();
  for (const type of [
    "agent_start",
    "turn_start",
    "turn_end",
    "agent_end",
    "compaction_start",
    "compaction_end",
    "queue_update",
    "thinking_level_changed",
    "session_info_changed",
    "entry_appended",
    "bash_execution_update",
    "summarization_retry_start",
    "summarization_retry_end",
    "extension_ui_request",
    "unknown",
  ]) {
    expect(turn.event({ type })).toBe(false);
  }
  expect(update("text_delta", { delta: {} })).toBe(false);
  expect(
    update("toolcall_end", {
      toolCall: { name: "edit", id: "x", arguments: { edits: [null], path: "file" } },
    }),
  ).toBe(false);
  expect(events).toHaveLength(0);
  turn.event({
    type: "extension_error",
    extensionPath: "x".repeat(300),
    event: "call",
    error: "private",
  });
  expect(logs).toEqual([`Pi extension "${"x".repeat(256)}"... failed on "call"`]);
  turn.notice("n".repeat(5000));
  expect(events[0]).toMatchObject({ content: { text: "n".repeat(3999) + "…" } });
});

test("the 1,000-call limit survives completions and is independent of the message block limit", () => {
  const { events, turn, drops, update } = fixture();
  for (let i = 0; i < 1000; i++) {
    const base = { toolName: "read", toolCallId: String(i) };
    turn.event({ ...base, type: "tool_execution_start", args: { path: "p" } });
    turn.event({ ...base, type: "tool_execution_end", result: { content: [] }, isError: false });
    update("text_delta", { contentIndex: i, delta: "x" });
  }
  expect(events).toHaveLength(3000);
  expect(update("text_delta", { contentIndex: 1000, delta: "x" })).toBe(false);
  turn.event({
    type: "tool_execution_start",
    toolCallId: "extra",
    toolName: "read",
    args: { path: "p" },
  });
  expect(drops).toEqual(["a Pi tool call past the first 1,000"]);
  expect(events).toHaveLength(3000);
});

test("a running turn holds cut tool fields under 24 MiB and no streamed output", () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  let accepted = 0;
  const drops: string[] = [];
  const turn = new PiTurn(1, {
    clean: plainText,
    report: (event) => {
      if (event.type === "item-added") {
        const parsed = itemContentSchema.parse(event.content);
        if (parsed.kind === "tool" && parsed.tool.kind === "command") {
          expect(parsed.tool.command).toHaveLength(65536);
          accepted++;
        }
      }
    },
    drop: (text) => drops.push(text),
    log: () => {},
  });
  gc();
  const before = process.memoryUsage().heapUsed;
  for (let i = 0; i < 40; i++) {
    const base = { toolName: "bash", toolCallId: String(i) };
    const text = Buffer.alloc(1024 * 1024, String(i)).toString();
    turn.event({ ...base, type: "tool_execution_start", args: { command: text } });
    turn.event({
      ...base,
      type: "tool_execution_update",
      partialResult: { content: [{ type: "text", text }] },
    });
  }
  for (let i = 0; i < 64; i++) {
    const prefix =
      Buffer.alloc(984000, String(i)).toString() +
      "\n" +
      "context line long enough to be a slice\n".repeat(3);
    expect(
      turn.event({
        type: "tool_execution_start",
        toolCallId: "edit" + i,
        toolName: "edit",
        args: { path: "notes", edits: [{ oldText: prefix + "red", newText: prefix + "blue" }] },
      }),
    ).toBe(true);
  }
  gc();
  expect(process.memoryUsage().heapUsed - before).toBeLessThan(24 * 1024 * 1024);
  expect(accepted).toBe(40);
  for (let i = 40; i < 260; i++)
    turn.event({
      type: "tool_execution_start",
      toolName: "bash",
      toolCallId: String(i),
      args: { command: "a".repeat(65536) },
    });
  expect(accepted).toBe(255);
  expect(drops).toHaveLength(5);
  expect(turn.end(false)).toEqual({ outcome: "done" });
});

test("diffs keep three context lines on either side of separate changes", () => {
  const lines = Array.from({ length: 20 }, (_, i) => String(i));
  const edited = [...lines];
  edited[4] = "first";
  edited[14] = "second";
  const hunks = piHunks(lines.join("\n"), edited.join("\n"), () => {
    throw Error();
  });
  expect(hunks.map((h) => [h.oldStart, h.newStart])).toEqual([
    [2, 2],
    [12, 12],
  ]);
  expect(hunks[0]?.lines.map((line) => line.text)).toEqual([
    "1",
    "2",
    "3",
    "4",
    "first",
    "5",
    "6",
    "7",
  ]);
  expect(hunks[1]?.lines.slice(3, 5)).toEqual([
    { kind: "removed", text: "14" },
    { kind: "added", text: "second" },
  ]);
});

test("diff limits apply at more than 1 MiB or more than 10,000 changed lines", () => {
  const logs: string[] = [];
  const diff = (a: string, b: string) => piHunks(a, b, (line) => logs.push(line));
  const max = "🐋".repeat(1024 * 256);
  expect(diff(max, "x")).toHaveLength(1);
  expect(diff("", "x\n".repeat(10000))[0]?.lines).toHaveLength(10000);
  expect(logs).toHaveLength(0);
  expect(diff("a", max + "a")).toEqual([]);
  expect(diff("x\n".repeat(5000), "y\n".repeat(5001))).toEqual([]);
  expect(logs).toHaveLength(2);
});

test("an assistant start recovers a missed end without changing the previous block", () => {
  const { turn, events, update } = fixture();
  const start = { type: "message_start", message: { role: "assistant" } };
  turn.event(start);
  update("text_delta", { delta: "first" });
  expect(turn.event({ type: "message_end", message: { role: "assistant" } })).toBe(false);
  turn.event(start);
  update("text_delta", { delta: "second" });
  turn.event({
    type: "message_end",
    message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "second" }] },
  });
  expect(events).toMatchObject([
    { type: "item-added", key: "2/0/0", content: { text: "first" } },
    { type: "item-added", key: "2/1/0", content: { text: "second" } },
    { type: "item-changed", key: "2/1/0", content: { text: "second", streaming: false } },
  ]);
});

test("a malformed final block publishes nothing and preserves the provider failure", () => {
  const { turn, events } = fixture();
  const finish = (content: unknown[], stopReason: string) =>
    turn.event({
      type: "message_end",
      message: { role: "assistant", stopReason, errorMessage: "provider", content },
    });
  expect(finish([], "error")).toBe(true);
  expect(finish([{ type: "text", text: "hidden" }, null], "stop")).toBe(false);
  expect(events).toEqual([]);
  expect(turn.end(false)).toEqual({ outcome: "failed", error: "provider" });
});

test("aborted and failed compactions never invent figures or disclose summaries", () => {
  const { turn, events } = fixture();
  turn.compactStart("auto");
  turn.compactEnd("auto", undefined, true, "aborted");
  turn.compactEnd("auto", undefined, false, "");
  turn.compactEnd(
    "manual",
    {
      tokensBefore: Number.MAX_SAFE_INTEGER,
      estimatedTokensAfter: Number.MAX_SAFE_INTEGER + 1,
      summary: "hidden",
    },
    false,
    undefined,
  );
  expect(events.filter((e) => e.type === "item-changed")).toMatchObject([
    { content: { trigger: "auto", status: "cancelled", tokensBefore: null, tokensAfter: null } },
    { content: { trigger: "auto", status: "failed", error: "Compaction failed" } },
    {
      content: {
        trigger: "manual",
        status: "done",
        tokensBefore: Number.MAX_SAFE_INTEGER,
        tokensAfter: null,
      },
    },
  ]);
  expect(JSON.stringify(events)).not.toContain("hidden");
});
