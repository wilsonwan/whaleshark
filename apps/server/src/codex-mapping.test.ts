import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { itemContentSchema, type ItemContent } from "@whaleshark/protocol";
import { afterEach, describe, expect, test } from "vite-plus/test";
import type { AdapterEvent, ReportedContent } from "./adapter.ts";
import { CodexMapping, maxEarlyNotifications, maxOpenItems } from "./codex-mapping.ts";
import { maxItemLines } from "./codex-file-change.ts";
import { unknownErrorText } from "./codex-rpc.ts";
import { jsonBytes, maxContentBytes, maxOtherStringLength } from "./item-size.ts";
import { SessionStore } from "./session-store.ts";
import { memoryDatabase } from "./test-connection.ts";
import { TestClock } from "./test-sessions.ts";
import { Timeline } from "./timeline.ts";

const thread = "th-1";
const turn = "turn-1";

interface Run {
  mapping: CodexMapping;
  events: AdapterEvent[];
  drops: string[];
  violations: string[];
  note(method: string, params: unknown): void;
  started(item: unknown, inTurn?: string): void;
  completed(item: unknown, inTurn?: string): void;
  delta(method: string, itemId: string, text: string, inTurn?: string): void;
  end(status: string, error?: unknown, inTurn?: string): void;
}

const runs: Run[] = [];

afterEach(() => {
  const finished = runs.splice(0);
  for (const run of finished) expect(run.violations).toEqual([]);
});

function isFinished(content: ItemContent): boolean {
  if (content.kind === "tool") return content.status !== "running";
  if (content.kind === "agent" || content.kind === "thinking") return !content.streaming;
  if (content.kind === "compaction") return content.status !== "running";
  return false;
}

function start(model: unknown = "gpt-test", phase: "running" | "starting" | "none" = "running") {
  const events: AdapterEvent[] = [];
  const drops: string[] = [];
  const violations: string[] = [];
  const added = new Set<string>();
  const finished = new Set<string>();
  const mapping = new CodexMapping({
    report(event) {
      events.push(event);
      if (event.type === "item-added" || event.type === "item-changed") {
        const parsed = itemContentSchema.safeParse(event.content);
        if (!parsed.success) violations.push(`${event.key} does not match its schema`);
        else if (event.type === "item-added") {
          if (added.has(event.key)) violations.push(`${event.key} was added twice`);
          added.add(event.key);
        } else {
          if (!added.has(event.key)) violations.push(`${event.key} changed before it was added`);
          if (finished.has(event.key)) violations.push(`${event.key} changed after it finished`);
        }
        if (parsed.success && isFinished(parsed.data)) finished.add(event.key);
      } else if (event.type === "text-appended") {
        if (!added.has(event.key)) violations.push(`${event.key} grew before it was added`);
        if (finished.has(event.key)) violations.push(`${event.key} grew after it finished`);
      } else if (event.type === "turn-ended") {
        added.clear();
        finished.clear();
      }
    },
    drop: (reason) => drops.push(reason),
  });
  mapping.threadOpened(thread, model);
  if (phase !== "none") mapping.turnStarting();
  if (phase === "running") mapping.turnStarted(turn);
  const run: Run = {
    mapping,
    events,
    drops,
    violations,
    note: (method, params) => mapping.notification(method, params),
    started: (item, inTurn = turn) =>
      mapping.notification("item/started", { threadId: thread, turnId: inTurn, item }),
    completed: (item, inTurn = turn) =>
      mapping.notification("item/completed", { threadId: thread, turnId: inTurn, item }),
    delta: (method, itemId, text, inTurn = turn) =>
      mapping.notification(method, { threadId: thread, turnId: inTurn, itemId, delta: text }),
    end: (status, error, inTurn = turn) =>
      mapping.notification("turn/completed", {
        threadId: thread,
        turn: { id: inTurn, status, items: [], error: error ?? null },
      }),
  };
  runs.push(run);
  return run;
}

function contentOf(event: AdapterEvent | undefined): ReportedContent {
  if (event === undefined || !("content" in event)) throw new Error("no item was reported");
  return event.content;
}

function failureOf(event: AdapterEvent | undefined): string | undefined {
  return event?.type === "turn-ended" && event.outcome === "failed" ? event.error : undefined;
}

const key = (inTurn: string, item: string) => JSON.stringify([inTurn, item]);

const message = (id: string, text = "", phase: string | null = null) => ({
  type: "agentMessage",
  id,
  text,
  phase,
  memoryCitation: null,
});
const reasoning = (id: string, summary: string[] = [], content: string[] = []) => ({
  type: "reasoning",
  id,
  summary,
  content,
});
const command = (id: string, extra: Record<string, unknown> = {}) => ({
  type: "commandExecution",
  id,
  command: "ls -la",
  cwd: "/work",
  status: "inProgress",
  aggregatedOutput: null,
  exitCode: null,
  durationMs: null,
  ...extra,
});
const fileChange = (id: string, changes: unknown[], status = "inProgress") => ({
  type: "fileChange",
  id,
  changes,
  status,
});
const mcp = (id: string, extra: Record<string, unknown> = {}) => ({
  type: "mcpToolCall",
  id,
  server: "notes",
  tool: "search",
  status: "inProgress",
  arguments: { query: "cats" },
  result: null,
  error: null,
  durationMs: null,
  ...extra,
});

const agentContent = (text: string, streaming: boolean, model: string | null = "gpt-test") => ({
  kind: "agent",
  author: "Codex",
  model,
  text,
  streaming,
});
const thinkingContent = (text: string, streaming: boolean) => ({
  kind: "thinking",
  text,
  streaming,
});
const toolContent = (tool: Record<string, unknown>, status = "running") => ({
  kind: "tool",
  tool,
  status,
  duration: null,
});
const commandTool = (extra: Record<string, unknown> = {}) => ({
  kind: "command",
  command: "ls -la",
  output: null,
  outputTruncated: false,
  exitCode: null,
  ...extra,
});
const otherTool = (name: string, extra: Record<string, unknown> = {}) => ({
  kind: "other",
  name,
  summary: null,
  input: null,
  output: null,
  outputTruncated: false,
  ...extra,
});

const added = (itemKey: string, content: unknown): AdapterEvent => ({
  type: "item-added",
  key: itemKey,
  content: content as never,
});
const changed = (itemKey: string, content: unknown): AdapterEvent => ({
  type: "item-changed",
  key: itemKey,
  content: content as never,
});
const appended = (itemKey: string, text: string): AdapterEvent => ({
  type: "text-appended",
  key: itemKey,
  text,
});

describe("an agent message", () => {
  test("is added streaming and empty, grows with each delta, and ends with the whole text", () => {
    const run = start();
    run.started(message("m1"));
    run.delta("item/agentMessage/delta", "m1", "Hel");
    run.delta("item/agentMessage/delta", "m1", "lo");
    run.completed(message("m1", "Hello"));
    const k = key(turn, "m1");
    expect(run.events).toEqual([
      added(k, agentContent("", true)),
      appended(k, "Hel"),
      appended(k, "lo"),
      changed(k, agentContent("Hello", false)),
    ]);
    expect(run.drops).toEqual([]);
  });

  test.each([null, "commentary", "final_answer", "something new"])(
    "with the phase %j is shown the same way",
    (phase) => {
      const run = start();
      run.started(message("m1", "", phase));
      run.completed(message("m1", "text", phase));
      expect(run.events).toEqual([
        added(key(turn, "m1"), agentContent("", true)),
        changed(key(turn, "m1"), agentContent("text", false)),
      ]);
    },
  );

  test("carries the model the thread was opened with, or none", () => {
    const withoutModel = start(null);
    withoutModel.started(message("m1"));
    expect(withoutModel.events).toEqual([added(key(turn, "m1"), agentContent("", true, null))]);
    const numericModel = start(5);
    numericModel.started(message("m1"));
    expect(numericModel.events).toEqual([added(key(turn, "m1"), agentContent("", true, null))]);
    const emptyModel = start("");
    emptyModel.started(message("m1"));
    expect(emptyModel.events).toEqual([added(key(turn, "m1"), agentContent("", true, null))]);
    const longModel = start("m".repeat(maxOtherStringLength * 2));
    longModel.started(message("m1"));
    expect(String(contentOf(longModel.events[0]).model)).toHaveLength(maxOtherStringLength);
  });

  test("an empty delta changes nothing", () => {
    const run = start();
    run.started(message("m1"));
    run.delta("item/agentMessage/delta", "m1", "");
    expect(run.events).toHaveLength(1);
  });
});

describe("reasoning", () => {
  test("is a thinking item that grows with summary text, and a new part first adds a blank line", () => {
    const run = start();
    run.started(reasoning("r1"));
    const base = { threadId: thread, turnId: turn, itemId: "r1" };
    run.note("item/reasoning/summaryPartAdded", { ...base, summaryIndex: 0 });
    run.delta("item/reasoning/summaryTextDelta", "r1", "First");
    run.note("item/reasoning/summaryPartAdded", { ...base, summaryIndex: 1 });
    run.delta("item/reasoning/summaryTextDelta", "r1", "Second");
    run.completed(reasoning("r1", ["First", "Second"], ["raw"]));
    const k = key(turn, "r1");
    expect(run.events).toEqual([
      added(k, thinkingContent("", true)),
      appended(k, "First"),
      appended(k, "\n\n"),
      appended(k, "Second"),
      changed(k, thinkingContent("First\n\nSecond", false)),
    ]);
    expect(run.drops).toEqual([]);
  });

  test("raw reasoning text is not shown while there is a summary", () => {
    const run = start();
    run.started(reasoning("r1"));
    run.delta("item/reasoning/textDelta", "r1", "secret thoughts");
    run.completed(reasoning("r1", ["Summary"], ["secret thoughts"]));
    expect(run.events).toEqual([
      added(key(turn, "r1"), thinkingContent("", true)),
      changed(key(turn, "r1"), thinkingContent("Summary", false)),
    ]);
    expect(run.drops).toEqual([]);
  });

  test("with no summary at all, the raw reasoning text is used", () => {
    const run = start();
    run.started(reasoning("r1"));
    run.completed(reasoning("r1", [], ["one", "two"]));
    expect(run.events[1]).toEqual(changed(key(turn, "r1"), thinkingContent("one\n\ntwo", false)));
  });

  test("with neither a summary nor raw text is empty and finished", () => {
    const run = start();
    run.completed({ type: "reasoning", id: "r1", summary: [] });
    expect(run.events).toEqual([added(key(turn, "r1"), thinkingContent("", false))]);
  });
});

describe("a command", () => {
  test("is a running command tool with no output, grows with output deltas and ends with the item's output and exit code", () => {
    const run = start();
    run.started(command("c1"));
    run.delta("item/commandExecution/outputDelta", "c1", "a\n");
    run.delta("item/commandExecution/outputDelta", "c1", "b\n");
    run.completed(command("c1", { status: "completed", aggregatedOutput: "a\nb\n", exitCode: 0 }));
    const k = key(turn, "c1");
    expect(run.events).toEqual([
      added(k, toolContent(commandTool())),
      appended(k, "a\n"),
      appended(k, "b\n"),
      changed(k, toolContent(commandTool({ output: "a\nb\n", exitCode: 0 }), "done")),
    ]);
  });

  test.each([undefined, null])(
    "that completes with aggregated output %j asks to keep what the deltas made",
    (aggregated) => {
      const run = start();
      run.started(command("c1"));
      run.delta("item/commandExecution/outputDelta", "c1", "one ");
      run.completed(
        command("c1", { status: "completed", aggregatedOutput: aggregated, exitCode: 3 }),
      );
      expect(run.events.at(-1)).toEqual({
        ...changed(key(turn, "c1"), toolContent(commandTool({ exitCode: 3 }), "done")),
        keepOutput: true,
      });
    },
  );

  test("the item's own output wins over the deltas, and a missing exit code is null", () => {
    const run = start();
    run.started(command("c1"));
    run.delta("item/commandExecution/outputDelta", "c1", "streamed");
    run.completed(
      command("c1", { status: "failed", aggregatedOutput: "whole", exitCode: undefined }),
    );
    expect(run.events.at(-1)).toEqual(
      changed(key(turn, "c1"), toolContent(commandTool({ output: "whole" }), "failed")),
    );
  });

  test("only seen at completion is added once, final, with its output", () => {
    const run = start();
    run.completed(command("c1", { status: "completed", aggregatedOutput: "x", exitCode: 0 }));
    expect(run.events).toEqual([
      added(key(turn, "c1"), toolContent(commandTool({ output: "x", exitCode: 0 }), "done")),
    ]);
  });

  test("only seen at completion, with no output, has none to keep", () => {
    const run = start();
    run.completed(command("c1", { status: "completed", exitCode: 0 }));
    expect(run.events).toEqual([
      added(key(turn, "c1"), toolContent(commandTool({ exitCode: 0 }), "done")),
    ]);
  });

  test("keeps the end of a very long output of its own, and says it was cut", () => {
    const run = start();
    const whole = `${`${"x".repeat(1023)}\n`.repeat(6 * 1024)}THE END`;
    run.completed(command("c1", { status: "completed", aggregatedOutput: whole, exitCode: 0 }));
    const content = contentOf(run.events.at(-1));
    const { tool } = content as { tool: { output: string; outputTruncated: boolean } };
    expect(tool.outputTruncated).toBe(true);
    expect(tool.output.endsWith("THE END")).toBe(true);
    expect(jsonBytes(content)).toBeLessThanOrEqual(maxContentBytes);
  });
});

describe("a file change", () => {
  const entries = [
    { path: "a.txt", kind: { type: "add" }, diff: "one\ntwo\n" },
    { path: "b.txt", kind: { type: "delete" }, diff: "gone\n" },
    {
      path: "c.txt",
      kind: { type: "update", move_path: null },
      diff: "@@ -1,2 +1,2 @@\n keep\n-old\n+new\n",
    },
    {
      path: "d.txt",
      kind: { type: "update", move_path: "e.txt" },
      diff: "@@ -1 +1 @@\n-x\n+y\n\nMoved to: e.txt",
    },
  ];

  test("is an edit tool with a change for each entry, by its kind", () => {
    const run = start();
    run.started(fileChange("f1", entries));
    run.completed(fileChange("f1", entries, "completed"));
    const changes = [
      {
        change: "added",
        path: "a.txt",
        binary: false,
        linesOmitted: 0,
        hunks: [
          {
            oldStart: 0,
            newStart: 1,
            lines: [
              { kind: "added", text: "one" },
              { kind: "added", text: "two" },
            ],
          },
        ],
      },
      {
        change: "deleted",
        path: "b.txt",
        binary: false,
        linesOmitted: 0,
        hunks: [{ oldStart: 1, newStart: 0, lines: [{ kind: "removed", text: "gone" }] }],
      },
      {
        change: "modified",
        path: "c.txt",
        binary: false,
        linesOmitted: 0,
        hunks: [
          {
            oldStart: 1,
            newStart: 1,
            lines: [
              { kind: "context", text: "keep" },
              { kind: "removed", text: "old" },
              { kind: "added", text: "new" },
            ],
          },
        ],
      },
      {
        change: "renamed",
        path: "e.txt",
        oldPath: "d.txt",
        binary: false,
        linesOmitted: 0,
        hunks: [
          {
            oldStart: 1,
            newStart: 1,
            lines: [
              { kind: "removed", text: "x" },
              { kind: "added", text: "y" },
            ],
          },
        ],
      },
    ];
    const tool = { kind: "edit", changes, changesOmitted: 0 };
    const k = key(turn, "f1");
    expect(run.events).toEqual([
      added(k, toolContent(tool)),
      changed(k, toolContent(tool, "done")),
    ]);
    expect(run.drops).toEqual([]);
  });

  test("with a diff that cannot be parsed keeps the change with no hunks, and logs one line", () => {
    const run = start();
    run.completed(
      fileChange(
        "f1",
        [{ path: "z.txt", kind: { type: "update", move_path: null }, diff: "no diff" }],
        "completed",
      ),
    );
    expect(run.events).toEqual([
      added(
        key(turn, "f1"),
        toolContent(
          {
            kind: "edit",
            changes: [
              { change: "modified", path: "z.txt", binary: false, linesOmitted: 0, hunks: [] },
            ],
            changesOmitted: 0,
          },
          "done",
        ),
      ),
    ]);
    expect(run.drops).toEqual(["a diff from Codex that cannot be parsed"]);
  });

  test("with no changes shows nothing", () => {
    const run = start();
    run.started(fileChange("f1", []));
    run.completed(fileChange("f1", [], "completed"));
    expect(run.events).toEqual([]);
    expect(run.drops).toEqual([]);
  });

  test("with an entry that does not match is dropped whole", () => {
    const run = start();
    run.started(fileChange("f1", [{ path: 1 }]));
    expect(run.events).toEqual([]);
    expect(run.drops).toHaveLength(1);
  });

  test("a diff of 16 MiB gives an item within the item limit, with the lines left out counted", () => {
    const run = start();
    const lines = 8 * 1024 * 1024;
    const diff = `@@ -0,0 +1,${lines} @@\n${"+\n".repeat(lines)}`;
    expect(diff.length).toBeGreaterThan(16 * 1024 * 1024);
    run.completed(
      fileChange(
        "f1",
        [{ path: "big", kind: { type: "update", move_path: null }, diff }],
        "completed",
      ),
    );
    const content = contentOf(run.events[0]);
    const { tool } = content as {
      tool: { changes: { hunks: { lines: unknown[] }[]; linesOmitted: number }[] };
    };
    const [change] = tool.changes;
    const kept = change?.hunks[0]?.lines.length ?? 0;
    expect(jsonBytes(content)).toBeLessThanOrEqual(maxContentBytes);
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThanOrEqual(maxItemLines);
    expect((change?.linesOmitted ?? 0) + kept).toBe(lines);
    expect(run.drops).toEqual([]);
  });
});

describe("an MCP tool call", () => {
  test("is an other tool named by the server and the tool, with its arguments as JSON", () => {
    const run = start();
    run.started(mcp("t1"));
    const k = key(turn, "t1");
    expect(run.events).toEqual([
      added(k, toolContent(otherTool("notes.search", { input: '{"query":"cats"}' }))),
    ]);
  });

  test("ends with the text of the result's blocks joined by line breaks, an image as [image]", () => {
    const run = start();
    run.started(mcp("t1"));
    run.completed(
      mcp("t1", {
        status: "completed",
        result: {
          content: [
            { type: "text", text: "first" },
            { type: "image", data: "AAAA", mimeType: "image/png" },
            { type: "text", text: "last" },
            "not a block",
          ],
          structuredContent: null,
          _meta: null,
        },
      }),
    );
    expect(run.events.at(-1)).toEqual(
      changed(
        key(turn, "t1"),
        toolContent(
          otherTool("notes.search", { input: '{"query":"cats"}', output: "first\n[image]\nlast" }),
          "done",
        ),
      ),
    );
  });

  test("that failed ends with the error's message as its output", () => {
    const run = start();
    run.started(mcp("t1"));
    run.completed(mcp("t1", { status: "failed", error: { message: "it broke" } }));
    expect(run.events.at(-1)).toEqual(
      changed(
        key(turn, "t1"),
        toolContent(
          otherTool("notes.search", { input: '{"query":"cats"}', output: "it broke" }),
          "failed",
        ),
      ),
    );
  });

  test("that was declined has its message as output", () => {
    const run = start();
    run.completed(mcp("t1", { status: "declined", error: { message: "not allowed" } }));
    expect(run.events).toEqual([
      added(
        key(turn, "t1"),
        toolContent(
          otherTool("notes.search", { input: '{"query":"cats"}', output: "not allowed" }),
          "declined",
        ),
      ),
    ]);
  });

  test("with no arguments, result or error has none of them", () => {
    const run = start();
    run.completed(mcp("t1", { status: "completed", arguments: null }));
    expect(run.events).toEqual([
      added(key(turn, "t1"), toolContent(otherTool("notes.search"), "done")),
    ]);
  });

  test("with arguments of 4 MiB has them cut to the limit of a string in an item", () => {
    const run = start();
    run.started(mcp("t1", { arguments: { data: "d".repeat(4 * 1024 * 1024) } }));
    const { tool } = contentOf(run.events[0]) as { tool: { input: string } };
    expect(tool.input).toHaveLength(maxOtherStringLength);
    expect(tool.input.endsWith("…")).toBe(true);
  });

  test.each([
    ["server", 7],
    ["tool", null],
    ["result", "text"],
    ["error", 4],
  ])("with a %s of the wrong type is dropped", (field, value) => {
    const run = start();
    run.started(mcp("t1", { [field]: value }));
    expect(run.events).toEqual([]);
    expect(run.drops).toHaveLength(1);
  });
});

describe("a dynamic tool call", () => {
  const dynamic = (extra: Record<string, unknown> = {}) => ({
    type: "dynamicToolCall",
    id: "d1",
    namespace: null,
    tool: "lookup",
    status: "inProgress",
    arguments: { id: 7 },
    contentItems: null,
    success: null,
    durationMs: null,
    ...extra,
  });

  test("is an other tool with the tool's name and arguments, and the text of its result", () => {
    const run = start();
    run.started(dynamic());
    run.completed(
      dynamic({
        status: "completed",
        success: true,
        contentItems: [
          { type: "inputText", text: "found" },
          { type: "inputImage", imageUrl: "data:image/png;base64,AAAA" },
        ],
      }),
    );
    const k = key(turn, "d1");
    expect(run.events).toEqual([
      added(k, toolContent(otherTool("lookup", { input: '{"id":7}' }))),
      changed(
        k,
        toolContent(otherTool("lookup", { input: '{"id":7}', output: "found\n[image]" }), "done"),
      ),
    ]);
  });

  test("that failed is failed", () => {
    const run = start();
    run.completed(
      dynamic({
        status: "failed",
        success: false,
        contentItems: [{ type: "inputText", text: "no" }],
      }),
    );
    expect(run.events).toEqual([
      added(
        key(turn, "d1"),
        toolContent(otherTool("lookup", { input: '{"id":7}', output: "no" }), "failed"),
      ),
    ]);
  });
});

describe("a call to another agent", () => {
  const collab = (extra: Record<string, unknown> = {}) => ({
    type: "collabAgentToolCall",
    id: "k1",
    tool: "spawnAgent",
    status: "inProgress",
    senderThreadId: thread,
    receiverThreadIds: ["child-1"],
    prompt: "Look at the tests\nand report",
    model: null,
    reasoningEffort: null,
    agentsStates: {},
    ...extra,
  });

  test("is an other tool with its prompt as input, its first line as summary, and only its receivers’ completed reports as output", () => {
    const run = start();
    run.started(collab());
    run.completed(
      collab({
        status: "completed",
        agentsStates: {
          "child-1": { status: "completed", message: "all green" },
          "child-2": { status: "errored", message: "broke" },
          "child-3": { status: "running", message: null },
        },
      }),
    );
    expect(run.events).toEqual([]);
    run.end("completed");
    run.events.pop();
    const base = {
      input: JSON.stringify({ prompt: "Look at the tests\nand report" }),
      summary: "Look at the tests",
    };
    const k = key(turn, "k1");
    expect(run.events).toEqual([
      added(k, toolContent(otherTool("spawnAgent", base))),
      changed(k, toolContent(otherTool("spawnAgent", { ...base, output: "all green" }), "done")),
    ]);
  });

  test("with no prompt has no input and no summary", () => {
    const run = start();
    run.started(collab({ prompt: null }));
    run.end("completed");
    run.events.pop();
    expect(run.events).toEqual([added(key(turn, "k1"), toolContent(otherTool("spawnAgent")))]);
  });

  test("that was interrupted ends as cancelled", () => {
    const run = start();
    run.started(collab());
    run.completed(collab({ status: "interrupted" }));
    expect(contentOf(run.events.at(-1)).status).toBe("cancelled");
  });
});

describe("the other items", () => {
  test("a web search is a search tool with only its query", () => {
    const run = start();
    run.started({ type: "webSearch", id: "w1", query: "cats", action: null });
    run.completed({ type: "webSearch", id: "w1", query: "cats and dogs", action: null });
    const search = (query: string, status: string) =>
      toolContent(
        { kind: "search", query, path: null, results: null, output: null, outputTruncated: false },
        status,
      );
    expect(run.events).toEqual([
      added(key(turn, "w1"), search("cats", "running")),
      changed(key(turn, "w1"), search("cats and dogs", "done")),
    ]);
  });

  test("an image view is a read tool with its path and no lines", () => {
    const run = start();
    run.started({ type: "imageView", id: "i1", path: "/work/pic.png" });
    run.completed({ type: "imageView", id: "i1", path: "/work/pic.png" });
    const read = (status: string) =>
      toolContent({ kind: "read", path: "/work/pic.png", lines: null }, status);
    expect(run.events).toEqual([
      added(key(turn, "i1"), read("running")),
      changed(key(turn, "i1"), read("done")),
    ]);
  });

  test("a context compaction is an automatic compaction, running and then done, with no figures", () => {
    const run = start();
    run.started({ type: "contextCompaction", id: "x1" });
    run.completed({ type: "contextCompaction", id: "x1" });
    const compaction = (status: string) => ({
      kind: "compaction",
      trigger: "auto",
      status,
      tokensBefore: null,
      tokensAfter: null,
    });
    expect(run.events).toEqual([
      added(key(turn, "x1"), compaction("running")),
      changed(key(turn, "x1"), compaction("done")),
    ]);
  });

  test.each(["userMessage", "plan", "enteredReviewMode", "exitedReviewMode", "functionCallOutput"])(
    "an item of the type %s shows nothing and is not counted as dropped",
    (type) => {
      const run = start();
      run.started({ type, id: "u1", text: "x", content: [], review: "r", name: "n", output: "o" });
      run.completed({
        type,
        id: "u1",
        text: "x",
        content: [],
        review: "r",
        name: "n",
        output: "o",
      });
      run.delta("item/agentMessage/delta", "u1", "text");
      expect(run.events).toEqual([]);
      expect(run.drops).toEqual(["a delta from Codex for an item that is not open"]);
    },
  );

  test("a plan's text shows nothing, and each updated plan reports the whole plan", () => {
    const run = start();
    run.note("item/plan/delta", { threadId: thread, turnId: turn, itemId: "p", delta: "step" });
    run.note("turn/plan/updated", {
      threadId: thread,
      turnId: turn,
      explanation: null,
      plan: [
        { step: "Read the code", status: "completed" },
        { step: "Fix the bug", status: "inProgress" },
        { step: "Run the tests", status: "pending" },
      ],
    });
    run.note("turn/plan/updated", { threadId: thread, turnId: turn, plan: [] });
    expect(run.events).toEqual([
      {
        type: "plan",
        steps: [
          { text: "Read the code", state: "done" },
          { text: "Fix the bug", state: "doing" },
          { text: "Run the tests", state: "todo" },
        ],
      },
      { type: "plan", steps: [] },
    ]);
    expect(run.drops).toEqual([]);
  });

  test("a subagent's plan is not the session's", () => {
    const run = start();
    run.note("turn/plan/updated", {
      threadId: "child",
      turnId: "t",
      plan: [{ step: "Child work", status: "pending" }],
    });
    expect(run.events).toEqual([]);
  });
});

describe("the status of a tool", () => {
  const statuses = [
    ["completed", "done"],
    ["failed", "failed"],
    ["declined", "declined"],
  ] as const;

  test.each(statuses)("a command that completes as %s is %s", (status, shown) => {
    const run = start();
    run.completed(command("c1", { status, exitCode: 0 }));
    expect(contentOf(run.events[0]).status).toBe(shown);
  });

  test.each(statuses)("a file change that completes as %s is %s", (status, shown) => {
    const run = start();
    run.completed(fileChange("f1", [{ path: "a", kind: { type: "add" }, diff: "x" }], status));
    expect(contentOf(run.events[0]).status).toBe(shown);
  });

  test.each(statuses)("an MCP call that completes as %s is %s", (status, shown) => {
    const run = start();
    run.completed(mcp("t1", { status }));
    expect(contentOf(run.events[0]).status).toBe(shown);
  });

  test.each(["commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall"])(
    "a %s that starts is running, whatever status it states",
    (type) => {
      const run = start();
      const base = {
        commandExecution: command("a", { status: "completed" }),
        fileChange: fileChange("a", [{ path: "p", kind: { type: "add" }, diff: "x" }], "completed"),
        mcpToolCall: mcp("a", { status: "completed" }),
        dynamicToolCall: {
          type: "dynamicToolCall",
          id: "a",
          tool: "t",
          status: "completed",
          arguments: null,
          contentItems: null,
        },
      }[type];
      run.started(base);
      expect(contentOf(run.events[0]).status).toBe("running");
    },
  );

  test.each(["exploded", 7, null, undefined])(
    "an item with the status %j, which Codex does not have, is dropped, started or completed",
    (status) => {
      const run = start();
      run.started(command("c1", { status }));
      run.completed(command("c1", { status }));
      expect(run.events).toEqual([]);
      expect(run.drops).toEqual(Array(2).fill("an item from Codex that does not match its schema"));
    },
  );

  test("a command that completes as inProgress is still running, and its output and its end still land on it", () => {
    const run = start();
    run.started(command("c1"));
    run.completed(command("c1"));
    run.delta("item/commandExecution/outputDelta", "c1", "more");
    run.completed(command("c1", { status: "completed", exitCode: 0 }));
    const k = key(turn, "c1");
    expect(run.events).toEqual([
      added(k, toolContent(commandTool())),
      { ...changed(k, toolContent(commandTool())), keepOutput: true },
      appended(k, "more"),
      { ...changed(k, toolContent(commandTool({ exitCode: 0 }), "done")), keepOutput: true },
    ]);
    expect(run.drops).toEqual([]);
  });

  test("a command first seen completing as inProgress is running, and can still end", () => {
    const run = start();
    run.completed(command("c1"));
    run.completed(command("c1", { status: "failed", exitCode: 1 }));
    expect(run.events.map((event) => [event.type, contentOf(event).status])).toEqual([
      ["item-added", "running"],
      ["item-changed", "failed"],
    ]);
  });
});

describe("keys", () => {
  test("the same item id in two turns gives two items", () => {
    const run = start();
    run.started(message("m1"));
    run.completed(message("m1", "first"));
    run.end("completed");
    run.mapping.turnStarting();
    run.mapping.turnStarted("turn-2");
    run.started(message("m1"), "turn-2");
    run.completed(message("m1", "second"), "turn-2");
    const keys = run.events.flatMap((event) => (event.type === "item-added" ? [event.key] : []));
    expect(keys).toEqual([key("turn-1", "m1"), key("turn-2", "m1")]);
    expect(run.events.at(-1)).toEqual(changed(key("turn-2", "m1"), agentContent("second", false)));
  });

  test("an item seen only at completion is added once, already final", () => {
    const run = start();
    run.completed(message("m1", "all of it"));
    expect(run.events).toEqual([added(key(turn, "m1"), agentContent("all of it", false))]);
  });

  test("started twice is one item, and the second start is dropped", () => {
    const run = start();
    run.started(message("m1"));
    run.started(message("m1"));
    expect(run.events).toHaveLength(1);
    expect(run.drops).toEqual(["an item from Codex that started twice"]);
  });

  test("a completion as another type changes nothing: the item's delta and its right completion still land on it", () => {
    const run = start();
    run.started(command("c1"));
    run.completed(message("c1", "not a command"));
    run.delta("item/commandExecution/outputDelta", "c1", "out");
    run.completed(command("c1", { status: "completed", aggregatedOutput: "out", exitCode: 0 }));
    const k = key(turn, "c1");
    expect(run.events).toEqual([
      added(k, toolContent(commandTool())),
      appended(k, "out"),
      changed(k, toolContent(commandTool({ output: "out", exitCode: 0 }), "done")),
    ]);
    expect(run.drops).toEqual(["an item from Codex that completed as another type"]);
  });

  test("started and completed land on one item, whose text is held once by the server", () => {
    const harness = timelineHarness();
    const run = start();
    run.started(message("m1"));
    run.delta("item/agentMessage/delta", "m1", "Hello ");
    run.delta("item/agentMessage/delta", "m1", "world");
    run.completed(message("m1", "Hello world"));
    harness.apply(run.events);
    expect(harness.reasons).toEqual([]);
    harness.settle();
    expect(harness.bodies()).toEqual([
      expect.objectContaining({ kind: "agent", text: "Hello world", streaming: false }),
    ]);
  });
});

describe("threads and turns", () => {
  test("a notification for another thread reports nothing, whatever it is", () => {
    const run = start();
    const other = { threadId: "other-thread", turnId: turn };
    run.note("item/started", { ...other, item: message("m1") });
    run.note("item/completed", { ...other, item: message("m1", "x") });
    run.note("item/agentMessage/delta", { ...other, itemId: "m1", delta: "x" });
    run.note("item/commandExecution/outputDelta", { ...other, itemId: "c1", delta: "x" });
    run.note("item/reasoning/summaryPartAdded", { ...other, itemId: "r1", summaryIndex: 1 });
    run.note("error", { ...other, error: { message: "bad" }, willRetry: false });
    run.note("turn/completed", {
      threadId: "other-thread",
      turn: { id: turn, status: "completed" },
    });
    expect(run.events).toEqual([]);
    expect(run.drops).toEqual([]);
  });

  test("a subagent's thread leaves the turn running, and a failure of it is not the turn's", () => {
    const run = start();
    run.note("error", {
      threadId: "child",
      turnId: turn,
      error: { message: "child failed" },
      willRetry: false,
    });
    run.note("turn/completed", { threadId: "child", turn: { id: turn, status: "failed" } });
    run.end("failed");
    expect(run.events).toEqual([
      { type: "turn-ended", outcome: "failed", error: unknownErrorText },
    ]);
  });

  test("a notification for another turn of the thread reports nothing", () => {
    const run = start();
    run.started(message("m1"), "turn-9");
    run.completed(message("m2", "x"), "turn-9");
    run.delta("item/agentMessage/delta", "m1", "x", "turn-9");
    run.end("completed", undefined, "turn-9");
    expect(run.events).toEqual([]);
    expect(run.drops).toEqual([]);
    run.end("completed");
    expect(run.events).toEqual([{ type: "turn-ended", outcome: "done" }]);
  });

  test("what arrives for another turn before the turn's id is known shows nothing and ends nothing", () => {
    const run = start("gpt-test", "starting");
    run.completed(message("m1", "foreign"), "turn-9");
    run.note("error", {
      threadId: thread,
      turnId: "turn-9",
      error: { message: "foreign failure" },
      willRetry: false,
    });
    run.end("failed", { message: "foreign failure" }, "turn-9");
    run.completed(message("m1", "own"), "turn-7");
    run.end("failed", undefined, "turn-7");
    expect(run.events).toEqual([]);
    run.mapping.turnStarted("turn-7");
    expect(run.events).toEqual([
      added(key("turn-7", "m1"), agentContent("own", false)),
      { type: "turn-ended", outcome: "failed", error: unknownErrorText },
    ]);
    expect(run.drops).toEqual([]);
  });

  test("of more than 10,000 early notifications the oldest are dropped, and the turn's end is kept", () => {
    expect(maxEarlyNotifications).toBe(10_000);
    const run = start("gpt-test", "starting");
    for (let index = 0; index < 10_001; index++) run.completed(message(`m${index}`, "x"));
    run.end("completed");
    expect(run.drops).toEqual(
      Array(2).fill("a notification from Codex past those held before the turn's id is known"),
    );
    run.mapping.turnStarted(turn);
    expect(run.events).toHaveLength(10_000);
    expect(run.events[0]).toMatchObject({ key: key(turn, "m2") });
    expect(run.events.at(-1)).toEqual({ type: "turn-ended", outcome: "done" });
  });

  test("items that arrive before the turn's id is known are shown, under the key the id gives", () => {
    const run = start("gpt-test", "starting");
    run.started(message("m1"), "turn-7");
    run.delta("item/agentMessage/delta", "m1", "early", "turn-7");
    expect(run.events).toEqual([]);
    run.mapping.turnStarted("turn-7");
    run.completed(message("m1", "early bird"), "turn-7");
    expect(run.events).toEqual([
      added(key("turn-7", "m1"), agentContent("", true)),
      appended(key("turn-7", "m1"), "early"),
      changed(key("turn-7", "m1"), agentContent("early bird", false)),
    ]);
  });

  test("items of the previous turn that arrive late are not shown, before or after the new turn's id", () => {
    const run = start();
    run.end("completed");
    run.events.length = 0;
    run.mapping.turnStarting();
    run.started(message("late"), turn);
    run.completed(message("late", "x"), turn);
    run.note("error", {
      threadId: thread,
      turnId: turn,
      error: { message: "late" },
      willRetry: false,
    });
    run.end("failed");
    run.mapping.turnStarted("turn-2");
    run.started(message("later"), turn);
    run.delta("item/agentMessage/delta", "later", "x", turn);
    expect(run.events).toEqual([]);
    expect(run.drops).toEqual([]);
  });

  test("nothing is shown before a turn starts or after it has ended", () => {
    const run = start("gpt-test", "none");
    run.started(message("m1"));
    run.completed(command("c1"));
    run.end("completed");
    expect(run.events).toEqual([]);
    const second = start();
    second.end("completed");
    second.started(message("m1"));
    second.delta("item/agentMessage/delta", "m1", "x");
    second.end("failed");
    expect(second.events).toEqual([{ type: "turn-ended", outcome: "done" }]);
  });

  test("a refused turn start frees what the turn held and shows nothing more", () => {
    const run = start("gpt-test", "starting");
    run.started(message("m1"), "turn-x");
    run.mapping.turnRefused();
    run.completed(message("m1", "x"), "turn-x");
    run.mapping.turnStarting();
    run.mapping.turnStarted("turn-x");
    expect(run.events).toEqual([]);
    expect(run.drops).toEqual([]);
  });

  test("a new turn does not inherit the open items or the error of the one before", () => {
    const run = start();
    run.started(message("m1"));
    run.note("error", {
      threadId: thread,
      turnId: turn,
      error: { message: "old" },
      willRetry: false,
    });
    run.mapping.turnStarting();
    run.mapping.turnStarted("turn-2");
    run.delta("item/agentMessage/delta", "m1", "x", "turn-2");
    run.end("failed", undefined, "turn-2");
    expect(run.drops).toEqual(["a delta from Codex for an item that is not open"]);
    expect(run.events.at(-1)).toEqual({
      type: "turn-ended",
      outcome: "failed",
      error: unknownErrorText,
    });
  });
});

describe("notifications that are dropped", () => {
  test.each([
    ["thread/started", { thread: { id: thread } }],
    ["turn/started", { threadId: thread, turn: { id: turn } }],
    ["turn/diff/updated", { threadId: thread, turnId: turn, diff: "d" }],
    ["thread/tokenUsage/updated", { threadId: thread, turnId: turn, tokenUsage: {} }],
    ["thread/status/changed", { threadId: thread, status: { type: "idle" } }],
    ["thread/name/updated", { threadId: thread, threadName: "n" }],
    ["account/updated", { authMode: null }],
    ["account/rateLimits/updated", { rateLimits: {} }],
    ["account/login/completed", { success: true }],
    ["mcpServer/startupStatus/updated", { name: "x", status: "ready" }],
    ["mcpServer/oauthLogin/completed", { name: "x", success: true }],
    ["skills/changed", {}],
    ["hook/started", { threadId: thread, run: {} }],
    ["hook/completed", { threadId: thread, run: {} }],
    ["model/rerouted", { threadId: thread, turnId: turn }],
    ["model/verification", { threadId: thread, turnId: turn }],
    ["warning", { threadId: thread, message: "careful" }],
    ["configWarning", { summary: "x", details: null }],
    ["serverRequest/resolved", { threadId: thread, requestId: 1 }],
    [
      "item/reasoning/textDelta",
      { threadId: thread, turnId: turn, itemId: "r", delta: "x", contentIndex: 0 },
    ],
    ["item/fileChange/outputDelta", { threadId: thread, turnId: turn, itemId: "f", delta: "x" }],
    ["item/mcpToolCall/progress", { threadId: thread, turnId: turn, itemId: "t", message: "x" }],
  ])("%s reports nothing and counts as nothing dropped", (method, params) => {
    const run = start();
    run.started(message("m1"));
    run.events.length = 0;
    run.note(method, params);
    run.note(method, null);
    expect(run.events).toEqual([]);
    expect(run.drops).toEqual([]);
  });

  test.each([
    "something/new",
    "item/new/delta",
    "newthing",
    "",
    "thread/unheardOf",
    "account/unheardOf",
    "turn/unheardOf",
    "mcpServer",
  ])("the unknown notification %j reports nothing and is dropped once", (method) => {
    const run = start();
    run.note(method, { threadId: thread, turnId: turn });
    expect(run.events).toEqual([]);
    expect(run.drops).toHaveLength(1);
  });
});

describe("what is broken never fails the session", () => {
  const brokenParams: [string, unknown][] = [
    ["params that are not an object", "text"],
    ["no params", undefined],
    ["null params", null],
    ["params that are a list", []],
    ["no thread id", { turnId: turn, item: message("m1") }],
    ["a thread id that is a number", { threadId: 5, turnId: turn, item: message("m1") }],
    ["no turn id", { threadId: thread, item: message("m1") }],
    ["an empty turn id", { threadId: thread, turnId: "", item: message("m1") }],
    [
      "a turn id of 257 characters",
      { threadId: thread, turnId: "t".repeat(257), item: message("m1") },
    ],
    ["no item", { threadId: thread, turnId: turn }],
    ["an item that is not an object", { threadId: thread, turnId: turn, item: "x" }],
    [
      "an item with no id",
      { threadId: thread, turnId: turn, item: { type: "agentMessage", text: "" } },
    ],
    [
      "an item id that is a number",
      { threadId: thread, turnId: turn, item: { type: "agentMessage", id: 1, text: "" } },
    ],
    [
      "an item id of 257 characters",
      { threadId: thread, turnId: turn, item: message("i".repeat(257)) },
    ],
  ];

  test.each(brokenParams)("item/started with %s is dropped once", (_name, params) => {
    const run = start();
    run.note("item/started", params);
    run.note("item/completed", params);
    expect(run.events).toEqual([]);
    expect(run.drops).toHaveLength(2);
  });

  test("an item of a type it does not know is dropped, started or completed", () => {
    const run = start();
    run.started({ type: "hologram", id: "h1" });
    run.completed({ type: "hologram", id: "h1" });
    run.started({ id: "h2" });
    expect(run.events).toEqual([]);
    expect(run.drops).toEqual(Array(3).fill("an item from Codex of an unknown type"));
  });

  test.each([
    ["an agent message whose text is a number", { type: "agentMessage", id: "a", text: 5 }],
    ["reasoning whose summary is not a list of text", { type: "reasoning", id: "a", summary: [1] }],
    [
      "reasoning whose content is a string",
      { type: "reasoning", id: "a", summary: [], content: "x" },
    ],
    ["a command whose command is a number", command("a", { command: 5 })],
    ["a command whose output is a number", command("a", { aggregatedOutput: 5 })],
    ["a command whose exit code is text", command("a", { exitCode: "0" })],
    ["a command whose exit code is a fraction", command("a", { exitCode: 0.5 })],
    [
      "a file change whose changes are not a list",
      { type: "fileChange", id: "a", changes: {}, status: "completed" },
    ],
    ["an MCP call without a tool", mcp("a", { tool: undefined })],
    [
      "a dynamic call whose content is not a list",
      { type: "dynamicToolCall", id: "a", tool: "t", contentItems: "x" },
    ],
    [
      "a call to an agent whose prompt is a number",
      { type: "collabAgentToolCall", id: "a", tool: "t", prompt: 4 },
    ],
    [
      "a dynamic call with a text that is a number",
      {
        type: "dynamicToolCall",
        id: "a",
        tool: "t",
        status: "completed",
        contentItems: [{ type: "inputText", text: 5 }],
      },
    ],
    ["an MCP call whose error's message is a number", mcp("a", { error: { message: 5 } })],
    ...[{ status: "completed", message: 5 }, "done", null].map((state): [string, unknown] => [
      `a call to an agent whose state is ${JSON.stringify(state)}`,
      {
        type: "collabAgentToolCall",
        id: "a",
        tool: "t",
        status: "completed",
        prompt: "p",
        agentsStates: { child: state },
      },
    ]),
    ["a web search without a query", { type: "webSearch", id: "a" }],
    ["an image view without a path", { type: "imageView", id: "a", path: null }],
  ])("%s is dropped, started or completed, and shows nothing", (_name, item) => {
    const run = start();
    run.started(item);
    run.completed(item);
    expect(run.events).toEqual([]);
    expect(run.drops).toEqual(Array(2).fill("an item from Codex that does not match its schema"));
  });

  test("a delta for an item never started is dropped", () => {
    const run = start();
    run.delta("item/agentMessage/delta", "ghost", "x");
    run.delta("item/commandExecution/outputDelta", "ghost", "x");
    run.delta("item/reasoning/summaryTextDelta", "ghost", "x");
    run.note("item/reasoning/summaryPartAdded", {
      threadId: thread,
      turnId: turn,
      itemId: "ghost",
    });
    expect(run.events).toEqual([]);
    expect(run.drops).toEqual(Array(4).fill("a delta from Codex for an item that is not open"));
  });

  test("a delta for an item of another kind is dropped, and what it names is left alone", () => {
    const run = start();
    run.started(command("c1"));
    run.delta("item/agentMessage/delta", "c1", "x");
    run.started(message("m1"));
    run.delta("item/commandExecution/outputDelta", "m1", "x");
    expect(run.events.map((event) => event.type)).toEqual(["item-added", "item-added"]);
    expect(run.drops).toHaveLength(2);
  });

  test("a delta for an item that completed is dropped", () => {
    const run = start();
    run.started(message("m1"));
    run.completed(message("m1", "done"));
    run.delta("item/agentMessage/delta", "m1", "more");
    expect(run.events).toHaveLength(2);
    expect(run.drops).toHaveLength(1);
  });

  test.each([
    ["no text", { threadId: thread, turnId: turn, itemId: "m1" }],
    ["text that is a number", { threadId: thread, turnId: turn, itemId: "m1", delta: 4 }],
    ["no item id", { threadId: thread, turnId: turn, delta: "x" }],
    ["no thread", { turnId: turn, itemId: "m1", delta: "x" }],
    ["params that are text", "x"],
  ])("a delta with %s is dropped", (_name, params) => {
    const run = start();
    run.started(message("m1"));
    run.note("item/agentMessage/delta", params);
    expect(run.events).toHaveLength(1);
    expect(run.drops).toEqual(["a delta from Codex that does not match its schema"]);
  });

  test.each([
    ["no turn", { threadId: thread }],
    ["a turn that is not an object", { threadId: thread, turn: "x" }],
    ["a turn without an id", { threadId: thread, turn: { status: "completed" } }],
    ["no thread", { turn: { id: turn, status: "completed" } }],
    ["params that are null", null],
  ])("a turn's end with %s is dropped, and the turn goes on", (_name, params) => {
    const run = start();
    run.note("turn/completed", params);
    expect(run.events).toEqual([]);
    expect(run.drops).toEqual(["a turn's end from Codex that does not match its schema"]);
    run.end("completed");
    expect(run.events).toEqual([{ type: "turn-ended", outcome: "done" }]);
  });

  test.each([
    ["no error", { threadId: thread, turnId: turn, willRetry: false }],
    [
      "an error that is not an object",
      { threadId: thread, turnId: turn, error: "x", willRetry: false },
    ],
    ["no message", { threadId: thread, turnId: turn, error: {}, willRetry: false }],
    ["no thread", { turnId: turn, error: { message: "x" } }],
    ["params that are text", "x"],
  ])("an error notification with %s is dropped", (_name, params) => {
    const run = start();
    run.note("error", params);
    expect(run.events).toEqual([]);
    expect(run.drops).toHaveLength(1);
    run.end("failed");
    expect(run.events).toEqual([
      { type: "turn-ended", outcome: "failed", error: unknownErrorText },
    ]);
  });

  test("a message that throws when it is read is dropped and does not throw", () => {
    const run = start();
    const hostile = {
      threadId: thread,
      turnId: turn,
      get item(): never {
        throw new Error("boom");
      },
    };
    expect(() => run.note("item/started", hostile)).not.toThrow();
    expect(() => run.note("item/agentMessage/delta", hostile)).not.toThrow();
    expect(() => run.note("turn/completed", hostile)).not.toThrow();
    expect(run.drops).toHaveLength(3);
    expect(run.events).toEqual([]);
  });

  test("the turn goes on after broken input and still ends", () => {
    const run = start();
    run.note("item/started", "junk");
    run.note("brand/new", {});
    run.started({ type: "hologram", id: "h" });
    run.started(message("m1"));
    run.completed(message("m1", "fine"));
    run.end("completed");
    expect(run.events.map((event) => event.type)).toEqual([
      "item-added",
      "item-changed",
      "turn-ended",
    ]);
    expect(run.drops).toHaveLength(3);
  });
});

describe("the end of a turn", () => {
  test("a completed turn ends normally", () => {
    const run = start();
    run.end("completed");
    expect(run.events).toEqual([{ type: "turn-ended", outcome: "done" }]);
    expect(run.drops).toEqual([]);
  });

  test("an interrupted turn is interrupted", () => {
    const run = start();
    run.end("interrupted");
    expect(run.events).toEqual([{ type: "turn-ended", outcome: "interrupted" }]);
  });

  test("a failed turn fails with the error's message", () => {
    const run = start();
    run.end("failed", { message: "You are out of credits" });
    expect(run.events).toEqual([
      { type: "turn-ended", outcome: "failed", error: "You are out of credits" },
    ]);
  });

  test("a failed turn adds the additional details on a new line", () => {
    const run = start();
    run.end("failed", {
      message: "Too many requests",
      additionalDetails: "Try again at 5 pm",
      codexErrorInfo: "x",
    });
    expect(run.events).toEqual([
      { type: "turn-ended", outcome: "failed", error: "Too many requests\nTry again at 5 pm" },
    ]);
  });

  test("a failed turn with only details gives the details", () => {
    const run = start();
    run.end("failed", { message: "", additionalDetails: "details only" });
    expect(run.events).toEqual([{ type: "turn-ended", outcome: "failed", error: "details only" }]);
  });

  test.each([null, undefined, {}, { message: "   " }, { message: 5 }, "text"])(
    "a failed turn with the error %j says Codex reported an error",
    (error) => {
      const run = start();
      run.end("failed", error);
      expect(run.events).toEqual([
        { type: "turn-ended", outcome: "failed", error: "Codex reported an error" },
      ]);
    },
  );

  test("a failed turn cuts a very long message to the limit of a string in an item", () => {
    const run = start();
    run.end("failed", { message: "m".repeat(maxOtherStringLength * 2) });
    expect(failureOf(run.events[0])).toHaveLength(maxOtherStringLength);
  });

  test.each(["inProgress", "paused", "", 7, null, undefined])(
    "a turn's end with the status %j is dropped, and the turn goes on to its reply and its end",
    (status) => {
      const run = start();
      run.started(message("m1"));
      run.end(status as string, { message: "odd" });
      run.completed(message("m1", "the reply"));
      run.end("completed");
      const k = key(turn, "m1");
      expect(run.events).toEqual([
        added(k, agentContent("", true)),
        changed(k, agentContent("the reply", false)),
        { type: "turn-ended", outcome: "done" },
      ]);
      expect(run.drops).toEqual(["a turn's end from Codex with an unknown status"]);
    },
  );

  test("an error that is not marked for retry is kept, and is the failure when the turn's end gives none", () => {
    const run = start();
    run.note("error", {
      threadId: thread,
      turnId: turn,
      error: { message: "The kept one" },
      willRetry: false,
    });
    expect(run.events).toEqual([]);
    run.end("failed");
    expect(run.events).toEqual([{ type: "turn-ended", outcome: "failed", error: "The kept one" }]);
  });

  test("an error with no willRetry is not one Codex retries", () => {
    const run = start();
    run.note("error", { threadId: thread, turnId: turn, error: { message: "kept" } });
    run.end("failed");
    expect(run.events).toEqual([{ type: "turn-ended", outcome: "failed", error: "kept" }]);
  });

  test("the last of several errors is the one kept, and the turn's own message wins over it", () => {
    const run = start();
    run.note("error", {
      threadId: thread,
      turnId: turn,
      error: { message: "one" },
      willRetry: false,
    });
    run.note("error", {
      threadId: thread,
      turnId: turn,
      error: { message: "two" },
      willRetry: false,
    });
    run.end("failed");
    run.mapping.turnStarting();
    run.mapping.turnStarted("turn-2");
    run.note("error", {
      threadId: thread,
      turnId: "turn-2",
      error: { message: "ignored" },
      willRetry: false,
    });
    run.end("failed", { message: "own" }, "turn-2");
    expect(run.events.map(failureOf)).toEqual(["two", "own"]);
  });

  test("an error marked for retry is dropped, the turn goes on, and it is not the failure", () => {
    const run = start();
    run.started(message("m1"));
    run.note("error", {
      threadId: thread,
      turnId: turn,
      error: { message: "retrying" },
      willRetry: true,
    });
    run.delta("item/agentMessage/delta", "m1", "more");
    run.end("failed");
    expect(run.events.map((event) => event.type)).toEqual([
      "item-added",
      "text-appended",
      "turn-ended",
    ]);
    expect(run.events.at(-1)).toEqual({
      type: "turn-ended",
      outcome: "failed",
      error: unknownErrorText,
    });
    expect(run.drops).toEqual([]);
  });

  test("a turn ends once: what follows its end is not shown", () => {
    const run = start();
    run.end("completed");
    run.end("failed");
    run.end("interrupted");
    expect(run.events).toEqual([{ type: "turn-ended", outcome: "done" }]);
  });

  test("running tools are left running by the mapping, for the server to cancel", () => {
    const run = start();
    run.started(command("c1"));
    run.end("interrupted");
    expect(run.events.map((event) => event.type)).toEqual(["item-added", "turn-ended"]);
  });
});

function timelineHarness() {
  const db = memoryDatabase();
  db.prepare("INSERT INTO projects (id, name, path) VALUES ('p', 'api', '/srv/api')").run();
  db.prepare(
    "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq) VALUES ('s', 'p', 'codex', '', 'idle', 1, 1, 0)",
  ).run();
  const clock = new TestClock();
  const failures: unknown[] = [];
  const timeline = new Timeline({
    sessionId: "s",
    store: new SessionStore(db),
    clock,
    seq: 0,
    save: () => {},
    fail: (error) => failures.push(error),
  });
  const reasons: string[] = [];
  return {
    reasons,
    failures,
    apply(events: readonly AdapterEvent[]) {
      for (const event of events) {
        let reason: string | undefined;
        if (event.type === "item-added")
          reason = timeline.add(event.key, event.content, clock.now());
        else if (event.type === "item-changed")
          reason = timeline.change(event.key, event.content, clock.now(), event.keepOutput);
        else if (event.type === "text-appended")
          reason = timeline.append(event.key, event.text, clock.now());
        if (reason !== undefined) reasons.push(reason);
      }
    },
    settle() {
      timeline.commit(() => timeline.settle(clock.now(), undefined));
    },
    bodies(): Record<string, unknown>[] {
      const rows = db.prepare("SELECT body FROM timeline_items ORDER BY seq").all();
      return rows.map((row) => JSON.parse(String(row.body)) as Record<string, unknown>);
    },
  };
}

describe("with a real timeline", () => {
  test("tools still running when the turn ends become cancelled, and streaming text stops", () => {
    const harness = timelineHarness();
    const run = start();
    run.started(command("c1"));
    run.delta("item/commandExecution/outputDelta", "c1", "partial");
    run.started(mcp("t1"));
    run.started(fileChange("f1", [{ path: "a", kind: { type: "add" }, diff: "x" }]));
    run.started({ type: "webSearch", id: "w1", query: "q" });
    run.started({ type: "contextCompaction", id: "x1" });
    run.started(message("m1"));
    run.delta("item/agentMessage/delta", "m1", "half a sentence");
    run.started(command("c2"));
    run.completed(command("c2", { status: "completed", aggregatedOutput: "fin", exitCode: 0 }));
    run.end("interrupted");
    harness.apply(run.events.filter((event) => event.type !== "turn-ended"));
    expect(harness.reasons).toEqual([]);
    harness.settle();
    const bodies = harness.bodies();
    const tools = bodies.filter((body) => body.kind === "tool") as {
      status: string;
      tool: { kind: string; output?: string };
    }[];
    expect(tools.map((body) => [body.tool.kind, body.status])).toEqual([
      ["command", "cancelled"],
      ["other", "cancelled"],
      ["edit", "cancelled"],
      ["search", "cancelled"],
      ["command", "done"],
    ]);
    expect(tools[0]?.tool.output).toBe("partial");
    expect(bodies.find((body) => body.kind === "compaction")).toMatchObject({
      status: "cancelled",
    });
    expect(bodies.find((body) => body.kind === "agent")).toMatchObject({
      text: "half a sentence",
      streaming: false,
    });
  });

  test("a command that grows by deltas and completes without output keeps one copy of its output", () => {
    const harness = timelineHarness();
    const run = start();
    run.started(command("c1"));
    run.delta("item/commandExecution/outputDelta", "c1", "a");
    run.delta("item/commandExecution/outputDelta", "c1", "b");
    run.completed(command("c1", { status: "completed", exitCode: 0 }));
    harness.apply(run.events);
    expect(harness.reasons).toEqual([]);
    harness.settle();
    expect(harness.bodies()).toEqual([
      expect.objectContaining({
        tool: expect.objectContaining({ output: "ab", exitCode: 0 }),
        status: "done",
      }),
    ]);
  });
});

describe("the real timeline and long outputs", () => {
  test("a command's own output at its end replaces what it streamed", () => {
    const harness = timelineHarness();
    const run = start();
    run.started(command("c1"));
    run.delta("item/commandExecution/outputDelta", "c1", "streamed");
    run.completed(command("c1", { status: "completed", aggregatedOutput: "whole", exitCode: 0 }));
    harness.apply(run.events);
    harness.settle();
    expect(harness.bodies()).toMatchObject([{ tool: { output: "whole" }, status: "done" }]);
  });

  test("a command that streams 6 MiB and completes without output keeps its end, and says it was cut", () => {
    const harness = timelineHarness();
    const run = start();
    run.started(command("c1"));
    for (let sent = 0; sent < 96; sent++) {
      run.delta("item/commandExecution/outputDelta", "c1", "x".repeat(64 * 1024));
    }
    run.delta("item/commandExecution/outputDelta", "c1", "THE END");
    run.completed(command("c1", { status: "completed", exitCode: 0 }));
    harness.apply(run.events);
    expect(harness.reasons).toEqual([]);
    harness.settle();
    const [body] = harness.bodies() as [{ tool: { output: string; outputTruncated: boolean } }];
    expect(body.tool.outputTruncated).toBe(true);
    expect(body.tool.output.endsWith("THE END")).toBe(true);
    expect(body.tool.output.length).toBeGreaterThan(1_000_000);
    expect(jsonBytes(body)).toBeLessThanOrEqual(1_048_576);
  });

  test("35 commands that run at once, stream 990,003 bytes each and complete without output each keep all of it", () => {
    const harness = timelineHarness();
    const run = start();
    const ids = Array.from({ length: 35 }, (_, index) => `c${index}`);
    for (const id of ids) run.started(command(id));
    for (let piece = 0; piece < 3; piece++) {
      for (const id of ids) {
        run.delta("item/commandExecution/outputDelta", id, `${piece}`.repeat(330_001));
      }
    }
    for (const id of ids) run.completed(command(id, { status: "completed", exitCode: 0 }));
    harness.apply(run.events);
    expect(harness.reasons).toEqual([]);
    harness.settle();
    const tools = harness.bodies().map((body) => body.tool) as {
      output: string;
      outputTruncated: boolean;
    }[];
    expect(tools.map((tool) => [tool.output.length, tool.outputTruncated])).toEqual(
      Array(35).fill([990_003, false]),
    );
  });
});

describe("what the mapping remembers", () => {
  const mib = 1024 * 1024;

  const childSource = (mappingUrl: string) => `
import { CodexMapping } from ${JSON.stringify(mappingUrl)};

const mib = 1024 * 1024;
const heapUsed = () => {
  globalThis.gc();
  globalThis.gc();
  const { heapUsed, external } = process.memoryUsage();
  return heapUsed + external;
};
const fresh = (size, fill) => {
  const piece = Buffer.alloc(64 * 1024, fill).toString("latin1");
  return Array.from({ length: size / piece.length }, () => piece).join("");
};

const drops = [];
const reported = new Map();
const mapping = new CodexMapping({
  report(event) {
    if (event.type === "item-added" || event.type === "item-changed") {
      reported.set(event.key, event.content);
    }
  },
  drop: (reason) => drops.push(reason),
});
mapping.threadOpened("th", "model");
mapping.turnStarting();
if (process.argv[2] !== "early") mapping.turnStarted("t");
const notify = (method, params) => mapping.notification(method, { threadId: "th", turnId: "t", ...params });

const before = heapUsed();
let refused = 0;
if (process.argv[2] === "early") {
  for (let index = 0; index < 64; index++) {
    notify("item/agentMessage/delta", { itemId: "m", delta: fresh(4 * mib, 48 + index) });
  }
} else if (process.argv[2] === "completed") {
  for (let index = 0; index < 100; index++) {
    const output = fresh(4 * mib, 48 + (index % 64));
    const item = { type: "commandExecution", id: "d" + index, command: "run", status: "completed", aggregatedOutput: output, exitCode: 0 };
    notify("item/completed", { item });
  }
} else if (process.argv[2] === "arguments") {
  const types = ["mcpToolCall", "commandExecution", "dynamicToolCall"];
  for (let index = 0; index < ${maxOpenItems + 1}; index++) {
    const large = fresh(4 * mib, 48 + (index % 64));
    const id = "i" + index;
    const item = [
      { type: "mcpToolCall", id, server: "s", tool: "t", status: "inProgress", arguments: { data: large }, result: null, error: null },
      { type: "commandExecution", id, command: large, status: "inProgress", aggregatedOutput: null, exitCode: null },
      { type: "dynamicToolCall", id, tool: "t", status: "inProgress", arguments: { data: large }, contentItems: null },
    ][index % 3];
    const known = reported.size;
    notify("item/started", { item });
    if (reported.size === known) refused++;
  }
} else {
  const commands = 100;
  for (let index = 0; index < commands; index++) {
    const item = { type: "commandExecution", id: "o" + index, command: "run", status: "inProgress", aggregatedOutput: null, exitCode: null };
    notify("item/started", { item });
  }
  for (let piece = 0; piece < 64; piece++) {
    for (let index = 0; index < commands; index++) {
      notify("item/commandExecution/outputDelta", { itemId: "o" + index, delta: fresh(64 * 1024, 48 + ((piece + index) % 64)) });
    }
  }
}
const growth = heapUsed() - before;
globalThis.held = { mapping, reported };
console.log(JSON.stringify({ growth, open: reported.size, refused, drops }));
`;

  interface Measured {
    growth: number;
    open: number;
    refused: number;
    drops: string[];
  }

  function measure(scenario: "arguments" | "output" | "completed" | "early"): Measured {
    const folder = mkdtempSync(join(tmpdir(), "ws-codex-memory-"));
    try {
      const script = join(folder, "measure.ts");
      const mappingUrl = pathToFileURL(join(import.meta.dirname, "codex-mapping.ts")).href;
      writeFileSync(script, childSource(mappingUrl));
      const result = spawnSync(
        process.execPath,
        ["--expose-gc", "--max-old-space-size=1024", script, scenario],
        { encoding: "utf8", timeout: 240_000, maxBuffer: mib },
      );
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      return JSON.parse(result.stdout) as Measured;
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  // 1,000 open items each hold a string cut to 65,536 characters. The cut ends in "…", which
  // makes it two-byte: 1,000 x 65,536 x 2 bytes is 125 MiB.
  const argumentsBound = 160 * mib;

  test("1,001 items started and never completed, each with 4 MiB of its own arguments, keep the heap under 160 MiB, and the 1,001st is refused", () => {
    const result = measure("arguments");
    expect(result.open).toBe(maxOpenItems);
    expect(result.refused).toBe(1);
    expect(result.drops).toEqual([`an item from Codex past the ${maxOpenItems} open at once`]);
    expect(result.growth).toBeLessThan(argumentsBound);
  }, 300_000);

  // 100 reported outputs, each cut to the last 1 MiB, as 1 MiB of one-byte characters and some
  // records: 100 MiB. Each must not keep the 4 MiB it was cut from.
  const completedBound = 140 * mib;

  test("100 commands that complete with 4 MiB of output each, whose contents stay reported, keep the heap under 140 MiB", () => {
    const result = measure("completed");
    expect(result.open).toBe(100);
    expect(result.drops).toEqual([]);
    expect(result.growth).toBeLessThan(completedBound);
  }, 300_000);

  const outputBound = 4 * mib;

  test("100 commands that each stream 4 MiB of output keep the heap under 4 MiB", () => {
    const result = measure("output");
    expect(result.open).toBe(100);
    expect(result.drops).toEqual([]);
    expect(result.growth).toBeLessThan(outputBound);
  }, 300_000);

  // At most 32 Mi characters are held, one byte each here.
  const earlyBound = 40 * mib;

  test("256 MiB of notifications before the turn's id is known keep the heap under 40 MiB", () => {
    const result = measure("early");
    expect(result.drops).toHaveLength(64 - 7);
    expect(result.growth).toBeLessThan(earlyBound);
  }, 300_000);
});
