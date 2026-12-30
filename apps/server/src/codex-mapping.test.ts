import { plainText } from "./clean-text.ts";
import { itemContentSchema, type ItemContent } from "@whaleshark/protocol";
import { afterEach, describe, expect, test } from "vite-plus/test";
import type { AdapterEvent, ReportedContent } from "./adapter.ts";
import { transcript } from "./cli-conversations.ts";
import {
  CodexMapping,
  type MappingSink,
  maxEarlyLength,
  maxEarlyNotifications,
  maxOpenItems,
} from "./codex-mapping.ts";
import { markExamples, standInScripts, type StandInPlayer } from "./codex-stand-in-scripts.ts";
import { unknownErrorText } from "./codex-rpc.ts";
import { jsonBytes, maxContentBytes, maxOtherStringLength } from "./item-size.ts";
import { SessionStore } from "./session-store.ts";
import { memoryDatabase } from "./test-connection.ts";
import { TestClock } from "./test-sessions.ts";
import { Timeline, maxWaitingBytes } from "./timeline.ts";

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

function start(
  model: unknown = "gpt-test",
  phase: "running" | "starting" | "none" = "running",
  mcpApp?: MappingSink["mcpApp"],
) {
  const events: AdapterEvent[] = [];
  const drops: string[] = [];
  const violations: string[] = [];
  const added = new Set<string>();
  const finished = new Set<string>();
  const mapping = new CodexMapping({
    mcpApp,
    clean: plainText,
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

  test("carries the model the thread was opened with, or none", () => {
    const reply = (model: string | null) => {
      const run = start(model);
      run.started(message("m1"));
      run.delta("item/agentMessage/delta", "m1", "Hi");
      return run;
    };
    const k = key(turn, "m1");
    for (const model of [null, ""]) {
      expect(reply(model).events).toEqual([
        added(k, agentContent("", true, null)),
        appended(k, "Hi"),
      ]);
    }
    const longModel = reply("m".repeat(maxOtherStringLength * 2));
    expect(String(contentOf(longModel.events[0]).model)).toHaveLength(maxOtherStringLength);
  });

  test("holds a possible mark until completion, then adds only finished steps", () => {
    const run = start();
    const marks =
      '\n ::browser-complete{title="Read the map"}\n::other{n="1"}\n::browser-complete{title="Read the key"}';
    run.started(message("m", "", "commentary"));
    for (const piece of marks) run.delta("item/agentMessage/delta", "m", piece);
    expect(run.events).toEqual([]);
    run.completed(message("m", marks, "commentary"));
    expect(run.events.map(contentOf)).toEqual([
      toolContent(otherTool("Browser", { summary: "Read the map" }), "done"),
      toolContent(otherTool("Browser", { summary: "Read the key" }), "done"),
    ]);
    expect(run.drops).toEqual([]);
  });

  test("a mark with no step leaves no empty reply, even as the only final answer", () => {
    const run = start();
    run.completed(message("a", "::browser-complete{}", "commentary"));
    run.started(message("b"));
    run.delta("item/agentMessage/delta", "b", "::other{}");
    run.completed(message("b", "::other{}", "final_answer"));
    run.end("completed");
    expect(run.events).toEqual([{ type: "turn-ended", outcome: "done" }]);
    expect(run.drops).toEqual([]);
  });

  test("a leading colon streams as soon as it is ordinary text, even beside a held mark", () => {
    const run = start();
    run.started(message("a"));
    run.started(message("b"));
    run.delta("item/agentMessage/delta", "a", "::browser-");
    run.delta("item/agentMessage/delta", "b", "  ");
    run.delta("item/agentMessage/delta", "b", ":");
    expect(run.events).toEqual([]);
    run.delta("item/agentMessage/delta", "b", "hello");
    run.delta("item/agentMessage/delta", "b", "!");
    const k = key(turn, "b");
    expect(run.events).toEqual([
      added(k, agentContent("", true)),
      appended(k, "  :hello"),
      appended(k, "!"),
    ]);
    run.end("interrupted");
    expect(run.events.at(-1)).toEqual({ type: "turn-ended", outcome: "interrupted" });
    expect(run.drops).toEqual([]);
  });

  test("an example that starts like a mark keeps the full answer and the original model", () => {
    const run = start();
    const mark = '::browser-complete{title="Read the map"}';
    const text = mark + "\n\nHere is what this means.\n";
    run.started(message("a", "", "final_answer"));
    run.delta("item/agentMessage/delta", "a", mark);
    run.mapping.setModel("next");
    run.delta("item/agentMessage/delta", "a", text.slice(mark.length));
    run.completed(message("a", text, "final_answer"));
    expect(run.events.at(-1)).toEqual(changed(key(turn, "a"), agentContent(text, false)));
    expect(run.drops).toEqual([]);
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

  test("with no summary at all, the raw reasoning text is used", () => {
    const run = start();
    run.started(reasoning("r1"));
    run.completed(reasoning("r1", [], ["one", "two"]));
    expect(run.events[1]).toEqual(changed(key(turn, "r1"), thinkingContent("one\n\ntwo", false)));
  });
});

describe("a command", () => {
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
  test("is an edit tool with a change for each entry, running and then done", () => {
    const entries = [
      { path: "a.txt", kind: { type: "add" }, diff: "one" },
      { path: "b.txt", kind: { type: "update", move_path: null }, diff: "@@ -1 +1 @@\n-x\n+y\n" },
    ];
    const run = start();
    run.started(fileChange("f1", entries));
    run.completed(fileChange("f1", entries, "completed"));
    const changes = [
      {
        change: "added",
        path: "a.txt",
        binary: false,
        linesOmitted: 0,
        hunks: [{ oldStart: 0, newStart: 1, lines: [{ kind: "added", text: "one" }] }],
      },
      {
        change: "modified",
        path: "b.txt",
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
});

describe("an MCP tool call", () => {
  test("only a confirmed result adds a view to the completed item", () => {
    const app = "aab164ff-c062-4f74-9def-947abd645e13";
    const result = { content: [], structuredContent: { count: 2 } };
    const run = start(undefined, "running", (server, tool, input, received) => {
      expect([server, tool, input, received]).toEqual([
        "notes",
        "search",
        { query: "cats" },
        result,
      ]);
      return app;
    });
    run.started(mcp("t1"));
    run.completed(mcp("t1", { status: "completed", result }));
    expect(run.events.at(-1)).toMatchObject({ type: "item-changed", content: { tool: { app } } });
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

  test("with arguments of 4 MiB has them cut to the limit of a string in an item", () => {
    const run = start();
    run.started(mcp("t1", { arguments: { data: "d".repeat(4 * 1024 * 1024) } }));
    const { tool } = contentOf(run.events[0]) as { tool: { input: string } };
    expect(tool.input).toHaveLength(maxOtherStringLength);
    expect(tool.input.endsWith("…")).toBe(true);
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

  test("a late plan cannot replace or clear the next turn's plan", () => {
    const run = start();
    run.end("completed");
    run.mapping.turnStarting();
    run.mapping.turnStarted("next");
    const update = (turnId: string, step?: string) =>
      run.note("turn/plan/updated", {
        threadId: thread,
        turnId,
        plan: step ? [{ step, status: "pending" }] : [],
      });
    update("next", "New work");
    update(turn, "Old work");
    update(turn);
    expect(run.events).toEqual([
      { type: "turn-ended", outcome: "done" },
      { type: "plan", steps: [{ text: "New work", state: "todo" }] },
    ]);
  });

  test("a plan waits for confirmation of its turn", () => {
    const run = start(undefined, "starting");
    run.note("turn/plan/updated", { threadId: thread, turnId: turn, plan: [] });
    expect(run.events).toEqual([]);
    run.mapping.turnStarted(turn);
    expect(run.events).toEqual([{ type: "plan", steps: [] }]);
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
  test("a failed command and a failed MCP call are failed, and the turn goes on to its end", () => {
    const run = start();
    run.started(command("c1"));
    run.completed(
      command("c1", { status: "failed", aggregatedOutput: "no such file", exitCode: 2 }),
    );
    run.started(mcp("t1"));
    run.completed(mcp("t1", { status: "failed", error: { message: "it broke" } }));
    run.started(message("m1"));
    run.completed(message("m1", "Both failed"));
    run.end("completed");
    expect(run.events.slice(-1)).toEqual([{ type: "turn-ended", outcome: "done" }]);
    expect(run.events.filter((event) => event.type === "item-changed")).toEqual([
      changed(
        key(turn, "c1"),
        toolContent(commandTool({ output: "no such file", exitCode: 2 }), "failed"),
      ),
      changed(
        key(turn, "t1"),
        toolContent(
          otherTool("notes.search", { input: '{"query":"cats"}', output: "it broke" }),
          "failed",
        ),
      ),
      changed(key(turn, "m1"), agentContent("Both failed", false)),
    ]);
  });

  test("a command that completes as completed, failed or declined is done, failed or declined", () => {
    const run = start();
    for (const status of ["completed", "failed", "declined"]) {
      run.completed(command(status, { status, exitCode: 0 }));
    }
    expect(run.events.map((event) => contentOf(event).status)).toEqual([
      "done",
      "failed",
      "declined",
    ]);
  });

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
});

describe("threads and turns", () => {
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

describe("what is broken never fails the session", () => {
  const brokenParams: [string, unknown][] = [
    ["params that are not an object", "text"],
    ["no thread id", { turnId: turn, item: message("m1") }],
    [
      "a turn id of 257 characters",
      { threadId: thread, turnId: "t".repeat(257), item: message("m1") },
    ],
    ["an item that is not an object", { threadId: thread, turnId: turn, item: "x" }],
    [
      "an item id that is a number",
      { threadId: thread, turnId: turn, item: { type: "agentMessage", id: 1, text: "" } },
    ],
  ];

  test("an item notification with broken params is dropped, started or completed", () => {
    const run = start();
    for (const [, params] of brokenParams) {
      run.note("item/started", params);
      run.note("item/completed", params);
    }
    expect(run.events).toEqual([]);
    expect(run.drops).toHaveLength(brokenParams.length * 2);
  });

  test("an item of a type it does not know is dropped, started or completed", () => {
    const run = start();
    run.started({ type: "hologram", id: "h1" });
    run.completed({ type: "hologram", id: "h1" });
    run.started({ id: "h2" });
    expect(run.events).toEqual([]);
    expect(run.drops).toEqual(Array(3).fill("an item from Codex of an unknown type"));
  });

  const mismatched: [string, unknown][] = [
    ["an agent message whose text is a number", { type: "agentMessage", id: "a", text: 5 }],
    ["reasoning whose summary is not a list of text", { type: "reasoning", id: "a", summary: [1] }],
    ["a command whose command is a number", command("a", { command: 5 })],
    ["a command whose exit code is a fraction", command("a", { exitCode: 0.5 })],
    [
      "a file change whose changes are not a list",
      { type: "fileChange", id: "a", changes: {}, status: "completed" },
    ],
    ["an MCP call without a tool", mcp("a", { tool: undefined })],
    ["an MCP call whose result is text", mcp("a", { result: "text" })],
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
    [
      "a call to an agent whose state is not an object",
      {
        type: "collabAgentToolCall",
        id: "a",
        tool: "t",
        status: "completed",
        prompt: "p",
        agentsStates: { child: "done" },
      },
    ],
    ["a web search without a query", { type: "webSearch", id: "a" }],
    ["an image view without a path", { type: "imageView", id: "a", path: null }],
  ];

  test("an item that does not match its schema is dropped, started or completed, and shows nothing", () => {
    const run = start();
    for (const [, item] of mismatched) {
      run.started(item);
      run.completed(item);
    }
    expect(run.events).toEqual([]);
    expect(run.drops).toEqual(
      Array(mismatched.length * 2).fill("an item from Codex that does not match its schema"),
    );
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

  test.each([["a turn without an id", { threadId: thread, turn: { status: "completed" } }]])(
    "a turn's end with %s is dropped, and the turn goes on",
    (_name, params) => {
      const run = start();
      run.note("turn/completed", params);
      expect(run.events).toEqual([]);
      expect(run.drops).toEqual(["a turn's end from Codex that does not match its schema"]);
      run.end("completed");
      expect(run.events).toEqual([{ type: "turn-ended", outcome: "done" }]);
    },
  );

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
});

describe("the end of a turn", () => {
  test("a turn's end gives its outcome, with the error's message and details, or a general text", () => {
    const ends: [string, unknown, object][] = [
      ["completed", undefined, { outcome: "done" }],
      [
        "cancelled",
        undefined,
        { outcome: "failed", error: "Whaleshark could not tell how the Codex turn ended." },
      ],
      ["interrupted", undefined, { outcome: "interrupted" }],
      [
        "failed",
        { message: "You are out of credits" },
        { outcome: "failed", error: "You are out of credits" },
      ],
      [
        "failed",
        {
          message: "Too many requests",
          additionalDetails: "Try again at 5 pm",
          codexErrorInfo: "x",
        },
        { outcome: "failed", error: "Too many requests\nTry again at 5 pm" },
      ],
      ["failed", null, { outcome: "failed", error: "Codex reported an error" }],
      ["failed", { message: "   " }, { outcome: "failed", error: "Codex reported an error" }],
    ];
    for (const [status, error, end] of ends) {
      const run = start();
      run.end(status, error);
      expect(run.events).toEqual([{ type: "turn-ended", ...end }]);
      expect(run.drops).toEqual([]);
    }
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

test.each(["marks", "mark-examples"])(
  "the stand-in's %s leave the same steps and words live and on replay",
  async (script) => {
    const live = start();
    const history = transcript(plainText);
    const replay = new CodexMapping(history);
    replay.threadOpened(thread, "gpt-test");
    replay.turnStarting();
    replay.turnStarted(turn);
    let id = 0;
    const player: Partial<StandInPlayer> = {
      thread,
      turn,
      params: {},
      priorTurns: 0,
      itemId: () => String(++id),
      turnObject: (status, error) => ({ id: turn, status, error, items: [] }),
      answerTurn: async () => {},
      async notify(method, params) {
        live.note(method, params);
        if (method === "item/completed" || method === "turn/completed")
          replay.notification(method, params);
      },
    };
    await standInScripts[script]!(player as StandInPlayer);
    expect(live.events.at(-1)).toEqual({ type: "turn-ended", outcome: "done" });
    expect(live.drops).toEqual([]);
    const timeline = timelineHarness();
    timeline.apply(live.events);
    timeline.settle();
    expect(timeline.reasons).toEqual([]);
    expect(timeline.failures).toEqual([]);
    const steps = ["Checked the timetable", 'Found "Express" fares', "Read the map"].map(
      (summary) => toolContent(otherTool("Browser", { summary }), "done"),
    );
    if (script === "marks") {
      expect(live.events.filter((event) => "key" in event)).toMatchObject(
        steps.map((content) => ({ type: "item-added", content })),
      );
      expect(timeline.bodies()).toMatchObject(steps.map((step) => ({ ...step, duration: 0 })));
      expect(history.items()).toMatchObject(steps);
    } else {
      const examples = markExamples.map((text) => agentContent(text, false));
      expect(timeline.bodies()).toMatchObject(examples);
      expect(history.items()).toMatchObject(examples);
    }
  },
);

describe("the real timeline and long outputs", () => {
  test("commands that run at once, stream more than the timeline holds waiting and complete without output each keep all of it", () => {
    const harness = timelineHarness();
    const run = start();
    expect(6 * 990_003).toBeGreaterThan(maxWaitingBytes);
    const ids = Array.from({ length: 6 }, (_, index) => `c${index}`);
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
      Array(6).fill([990_003, false]),
    );
  });
});

describe("what the mapping remembers", () => {
  test("of 1,001 items started and never completed the 1,001st is refused", () => {
    const run = start();
    for (let index = 0; index <= maxOpenItems; index++) run.started(command(`c${index}`));
    expect(run.events).toHaveLength(maxOpenItems);
    expect(run.drops).toEqual([`an item from Codex past the ${maxOpenItems} open at once`]);
  });

  test("of more than 32 Mi characters held before the turn's id is known the oldest are dropped", () => {
    const run = start("gpt-test", "starting");
    const piece = "x".repeat(4 * 1024 * 1024);
    for (let index = 0; index < 9; index++) {
      run.delta("item/agentMessage/delta", "m1", piece);
    }
    expect(maxEarlyLength).toBe(32 * 1024 * 1024);
    expect(run.drops).toEqual(
      Array(9 - 7).fill("a notification from Codex past those held before the turn's id is known"),
    );
  });
});
