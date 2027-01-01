import { planAfterRestart } from "./sessions-test-support.ts";
import { plainText } from "./clean-text.ts";
import { hash } from "node:crypto";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { itemContentSchema, maxCompactionErrorLength, maxNoticeLength } from "@whaleshark/protocol";
import { afterEach, describe, expect, test } from "vite-plus/test";
import type { SDKTaskStartedMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AdapterEvent } from "./adapter.ts";
import {
  ClaudeCodeMapping,
  compactionFailedText,
  isCompactCommand,
  type InitDetails,
} from "./claude-code-mapping.ts";
import { cutString, maxOtherStringLength } from "./item-size.ts";

interface Run {
  mapping: ClaudeCodeMapping;
  events: AdapterEvent[];
  drops: string[];
  versions: string[];
  modes: unknown[];
  startups: [string, string][];
  details: InitDetails[];
  consumed: unknown[][];
  commandLists: unknown[][];
  compactionsEnded: number;
  violations: string[];
  feed(...messages: unknown[]): void;
}

const quiet = {
  consumed: () => {},
  commands: () => {},
  compactionStarting: () => {},
  compactionEnded: () => {},
};

const runs: Run[] = [];

afterEach(() => {
  const finishedRuns = runs.splice(0);
  for (const run of finishedRuns) expect(run.violations).toEqual([]);
});

function start(failInit?: string, inTurn?: () => boolean): Run {
  const events: AdapterEvent[] = [];
  const drops: string[] = [];
  const versions: string[] = [];
  const modes: unknown[] = [];
  const startups: [string, string][] = [];
  const details: InitDetails[] = [];
  const consumed: unknown[][] = [];
  const commandLists: unknown[][] = [];
  const violations: string[] = [];
  const added = new Set<string>();
  const finished = new Set<string>();
  const mapping = new ClaudeCodeMapping({
    clean: plainText,
    inTurn,
    report(event) {
      events.push(event);
      if (event.type === "item-added" || event.type === "item-changed") {
        const parsed = itemContentSchema.safeParse(event.content);
        if (!parsed.success) violations.push(`${event.key} does not match its schema`);
        const content = event.content;
        const done =
          content.kind === "tool"
            ? content.status !== "running"
            : content.kind !== "agent" && content.kind !== "thinking"
              ? false
              : content.streaming === false;
        if (event.type === "item-added") {
          if (added.has(event.key)) violations.push(`${event.key} was added twice`);
          added.add(event.key);
        } else {
          if (!added.has(event.key)) violations.push(`${event.key} changed before it was added`);
          if (finished.has(event.key)) violations.push(`${event.key} changed after it finished`);
        }
        if (done) finished.add(event.key);
      } else if (event.type === "turn-ended") {
        added.clear();
        finished.clear();
      } else if (event.type === "text-appended") {
        if (!added.has(event.key)) violations.push(`${event.key} grew before it was added`);
        if (finished.has(event.key)) violations.push(`${event.key} grew after it finished`);
      }
    },
    drop: (reason) => drops.push(reason),
    init: (version, mode, given) => {
      versions.push(version);
      modes.push(mode);
      details.push(given);
      return failInit;
    },
    startupFailed: (reason, text) => startups.push([reason, text]),
    consumed: (uuids) => consumed.push([...uuids]),
    commands: (list) => commandLists.push([...list]),
    compactionStarting: () => {},
    compactionEnded: () => run.compactionsEnded++,
  });
  const run: Run = {
    mapping,
    events,
    drops,
    versions,
    modes,
    startups,
    details,
    consumed,
    commandLists,
    compactionsEnded: 0,
    violations,
    feed: (...messages) => {
      for (const message of messages) mapping.message(message);
    },
  };
  runs.push(run);
  return run;
}

const stream = (event: unknown, parent: string | null = null) => ({
  type: "stream_event",
  parent_tool_use_id: parent,
  event,
});
const messageStart = (id: string, model = "claude-test") =>
  stream({ type: "message_start", message: { id, model } });
const blockStart = (index: number, block: unknown) =>
  stream({ type: "content_block_start", index, content_block: block });
const textDelta = (index: number, text: string) =>
  stream({ type: "content_block_delta", index, delta: { type: "text_delta", text } });
const thinkingDelta = (index: number, thinking: string) =>
  stream({ type: "content_block_delta", index, delta: { type: "thinking_delta", thinking } });
const assistant = (
  id: string,
  content: unknown[],
  model = "claude-test",
  parent: unknown = null,
) => ({
  type: "assistant",
  parent_tool_use_id: parent,
  message: { id, model, content },
});
const textBlock = (text: string) => ({ type: "text", text });
const thinkingBlock = (thinking: string) => ({ type: "thinking", thinking, signature: "s" });
const toolUse = (id: string, name: string, input: unknown) => ({
  type: "tool_use",
  id,
  name,
  input,
});
const toolResult = (id: string, content: unknown, isError = false) => ({
  type: "tool_result",
  tool_use_id: id,
  content,
  is_error: isError,
});
const user = (blocks: unknown[], structured?: unknown, parent: unknown = null) => ({
  type: "user",
  parent_tool_use_id: parent,
  message: { role: "user", content: blocks },
  tool_use_result: structured,
});
const success = { type: "result", subtype: "success", is_error: false, result: "done" };

const agentContent = (text: string, streaming: boolean, model: string | null = "claude-test") => ({
  kind: "agent",
  author: "Claude Code",
  model,
  text,
  streaming,
});
const thinkingContent = (text: string, streaming: boolean) => ({
  kind: "thinking",
  text,
  streaming,
});
const toolItem = (tool: unknown, status: string) => ({
  kind: "tool",
  tool,
  status,
  duration: null,
});
const none = { output: null, outputTruncated: false };
const commandTool = (command: string, output: string | null = null) => ({
  kind: "command",
  command,
  output,
  outputTruncated: false,
  exitCode: null,
});
const searchTool = (
  query: string,
  path: string | null,
  results: number | null,
  output: string | null = null,
) => ({
  kind: "search",
  query,
  path,
  results,
  output,
  outputTruncated: false,
});
const editTool = (path: string, change: string, hunks: unknown[]) => ({
  kind: "edit",
  changes: [{ change, path, binary: false, hunks, linesOmitted: 0 }],
  changesOmitted: 0,
});

function contentOf(event: AdapterEvent | undefined): Record<string, unknown> {
  if (event?.type !== "item-added" && event?.type !== "item-changed") {
    throw new Error("expected an event with content");
  }
  return event.content;
}
function added(key: string, content: unknown): AdapterEvent {
  return { type: "item-added", key, content: content as Record<string, unknown> };
}
function changed(key: string, content: unknown): AdapterEvent {
  return { type: "item-changed", key, content: content as Record<string, unknown> };
}
const appended = (key: string, text: string): AdapterEvent => ({
  type: "text-appended",
  key,
  text,
});

describe("messages and thinking", () => {
  test("streamed blocks are added, grow and become final on the same item, counted per group in index order", () => {
    const run = start();
    run.feed(
      messageStart("m1"),
      blockStart(0, { type: "thinking", thinking: "" }),
      blockStart(1, { type: "text", text: "" }),
      blockStart(2, { type: "tool_use", id: "t", name: "Bash" }),
      blockStart(3, { type: "text", text: "" }),
      thinkingDelta(0, "Hm"),
      textDelta(3, "b"),
      textDelta(1, "Hel"),
      textDelta(1, "lo"),
      stream({ type: "content_block_stop", index: 1 }),
      assistant("m1", [thinkingBlock("Hm")]),
      assistant("m1", [textBlock("Hello")]),
      assistant("m1", [textBlock("b")]),
    );
    expect(run.events).toEqual([
      added("m1/thinking/0", thinkingContent("", true)),
      added("m1/text/0", agentContent("", true)),
      added("m1/text/1", agentContent("", true)),
      appended("m1/thinking/0", "Hm"),
      appended("m1/text/1", "b"),
      appended("m1/text/0", "Hel"),
      appended("m1/text/0", "lo"),
      changed("m1/thinking/0", thinkingContent("Hm", false)),
      changed("m1/text/0", agentContent("Hello", false)),
      changed("m1/text/1", agentContent("b", false)),
    ]);
    expect(run.drops).toEqual([]);
  });

  test("a redacted thinking block is one final item, whether partial or complete comes first", () => {
    const partialFirst = start();
    partialFirst.feed(
      messageStart("m1"),
      blockStart(0, { type: "redacted_thinking", data: "x" }),
      assistant("m1", [{ type: "redacted_thinking", data: "x" }]),
    );
    expect(partialFirst.events).toEqual([added("m1/thinking/0", thinkingContent("", false))]);

    const completeFirst = start();
    completeFirst.feed(
      assistant("m1", [{ type: "redacted_thinking", data: "x" }]),
      messageStart("m1"),
      blockStart(0, { type: "redacted_thinking", data: "x" }),
    );
    expect(completeFirst.events).toEqual([added("m1/thinking/0", thinkingContent("", false))]);
  });

  test("complete messages before their partial messages add each block already final, and leave the partial ones with nothing to report", () => {
    const run = start();
    run.feed(
      assistant("m1", [thinkingBlock("Hm"), textBlock("One")]),
      assistant("m1", [textBlock("Two")]),
      messageStart("m1"),
      blockStart(0, { type: "thinking", thinking: "" }),
      thinkingDelta(0, "Hm"),
      blockStart(1, { type: "text", text: "" }),
      textDelta(1, "One"),
      blockStart(2, { type: "text", text: "" }),
      textDelta(2, "Two"),
    );
    expect(run.events).toEqual([
      added("m1/thinking/0", thinkingContent("Hm", false)),
      added("m1/text/0", agentContent("One", false)),
      added("m1/text/1", agentContent("Two", false)),
    ]);
  });

  test("the model comes from the message start, else the complete message, and a synthetic model is null, error or not", () => {
    const run = start();
    run.feed(
      messageStart("m1", "from-start"),
      blockStart(0, { type: "text" }),
      assistant("m1", [textBlock("a")], "from-complete"),
      assistant("m2", [textBlock("b")], "from-complete"),
      assistant("m3", [textBlock("c")], "<synthetic>"),
      {
        ...assistant("m4", [textBlock("Please log in")], "<synthetic>"),
        error: "authentication_failed",
      },
    );
    expect(run.events).toEqual([
      added("m1/text/0", agentContent("", true, "from-start")),
      changed("m1/text/0", agentContent("a", false, "from-start")),
      added("m2/text/0", agentContent("b", false, "from-complete")),
      added("m3/text/0", agentContent("c", false, null)),
      added("m4/text/0", agentContent("Please log in", false, null)),
    ]);
  });

  test("a tool call is added running from the complete message once per id, and a late delta, result or denial for an item that is already final reports nothing", () => {
    const run = start();
    run.feed(
      messageStart("m1"),
      blockStart(0, { type: "text" }),
      blockStart(1, { type: "tool_use", id: "a", name: "Bash", input: {} }),
      assistant("m1", [textBlock("whole"), toolUse("a", "Bash", { command: "ls" })]),
      assistant("m1", [toolUse("a", "Bash", { command: "ls" })]),
      textDelta(0, "late"),
      user([toolResult("a", "one")]),
      user([toolResult("a", "two")]),
      { type: "system", subtype: "permission_denied", tool_use_id: "a", message: "m" },
    );
    expect(run.events).toEqual([
      added("m1/text/0", agentContent("", true)),
      changed("m1/text/0", agentContent("whole", false)),
      added("tool/a", toolItem(commandTool("ls"), "running")),
      changed("tool/a", toolItem(commandTool("ls", "one"), "done")),
    ]);
    expect(run.drops).toEqual([]);
  });

  test("the pieces of a stream that carry no item report nothing and drop nothing", () => {
    const run = start();
    run.feed(
      messageStart("m1"),
      blockStart(0, { type: "tool_use", id: "t", name: "Bash", input: {} }),
      blockStart(1, { type: "server_tool_use", id: "s", name: "x" }),
      stream({
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: "{" },
      }),
      stream({
        type: "content_block_delta",
        index: 1,
        delta: { type: "signature_delta", signature: "s" },
      }),
      stream({
        type: "content_block_delta",
        index: 1,
        delta: { type: "citations_delta", citation: {} },
      }),
      stream({ type: "content_block_stop", index: 0 }),
      stream({ type: "message_delta", delta: {}, usage: {} }),
      stream({ type: "message_stop" }),
      stream({ type: "ping" }),
      assistant("m1", [{ type: "server_tool_use", id: "s", name: "x", input: {} }]),
    );
    expect(run.events).toEqual([]);
    expect(run.drops).toEqual([]);
  });
});

describe("tool calls", () => {
  test("Bash takes its output from the structured result without an empty stream, else from the result text, and an error result fails it", () => {
    const run = start();
    run.feed(
      assistant("m1", [
        toolUse("t1", "Bash", { command: "ls" }),
        toolUse("t2", "Bash", { command: "a" }),
        toolUse("t3", "Bash", {}),
        toolUse("t4", "Bash", { command: "false" }),
      ]),
      user([toolResult("t1", "ignored")], { stdout: "out", stderr: "err" }),
      user([toolResult("t2", "x")], { stdout: "", stderr: "err" }),
      user([
        toolResult("t3", [
          { type: "text", text: "line one" },
          { type: "text", text: "two" },
        ]),
      ]),
      user([toolResult("t4", "exit 1", true)], "Error: exit 1"),
    );
    expect(run.events.slice(4)).toEqual([
      changed("tool/t1", toolItem(commandTool("ls", "out\nerr"), "done")),
      changed("tool/t2", toolItem(commandTool("a", "err"), "done")),
      changed("tool/t3", toolItem(commandTool("", "line one\ntwo"), "done")),
      changed("tool/t4", toolItem(commandTool("false", "exit 1"), "failed")),
    ]);
    expect(run.drops).toEqual([]);
  });

  test("a tool stopped by an interrupt is cancelled, without Claude Code's text about a rejection", () => {
    const run = start();
    run.feed(assistant("m1", [toolUse("t1", "Bash", { command: "sleep 30" })]));
    run.mapping.interruptRequested();
    run.feed(
      user(
        [
          toolResult(
            "t1",
            "The user doesn't want to proceed with this tool use. The tool use was rejected.",
            true,
          ),
        ],
        "Error: rejected",
      ),
    );
    expect(run.events[1]).toEqual(
      changed("tool/t1", toolItem(commandTool("sleep 30"), "cancelled")),
    );
  });

  test("Edit becomes modified, with hunks from the structured patch", () => {
    const run = start();
    run.feed(
      assistant("m1", [toolUse("t1", "Edit", { file_path: "/p/a.ts" })]),
      user([toolResult("t1", "ok")], {
        structuredPatch: [
          {
            oldStart: 3,
            oldLines: 2,
            newStart: 4,
            newLines: 2,
            lines: [" keep", "-old", "+new", ""],
          },
        ],
      }),
    );
    expect(run.events).toEqual([
      added("tool/t1", toolItem(editTool("/p/a.ts", "modified", []), "running")),
      changed(
        "tool/t1",
        toolItem(
          editTool("/p/a.ts", "modified", [
            {
              oldStart: 3,
              newStart: 4,
              lines: [
                { kind: "context", text: "keep" },
                { kind: "removed", text: "old" },
                { kind: "added", text: "new" },
                { kind: "context", text: "" },
              ],
            },
          ]),
          "done",
        ),
      ),
    ]);
  });

  test("an Edit followed by a Write counts the created file in the added lines", () => {
    const run = start();
    run.feed(
      assistant("m1", [toolUse("t1", "Edit", { file_path: "/p/a.ts" })]),
      user([toolResult("t1", "ok")], {
        structuredPatch: [{ oldStart: 1, newStart: 1, lines: ["-old", "+new"] }],
      }),
      assistant("m2", [toolUse("t2", "Write", { file_path: "/p/new.ts" })]),
      user([toolResult("t2", "ok")], {
        type: "create",
        content: "export const created = true;\n",
        structuredPatch: [],
      }),
    );
    const hunks = run.events.flatMap((event) => {
      if (event.type !== "item-changed") return [];
      const item = itemContentSchema.parse(event.content);
      if (item.kind !== "tool" || item.tool.kind !== "edit") return [];
      return item.tool.changes.flatMap((change) => change.hunks ?? []);
    });
    expect(hunks[1]).toEqual({
      oldStart: 0,
      newStart: 1,
      lines: [{ kind: "added", text: "export const created = true;" }],
    });
    const lines = hunks.flatMap((hunk) => hunk.lines);
    expect(lines.filter((line) => line.kind === "added")).toHaveLength(2);
    expect(lines.filter((line) => line.kind === "removed")).toHaveLength(1);
  });

  test("a Write that creates a file becomes added, one that updates it stays modified, and so does a failed Edit, with no hunks", () => {
    const run = start();
    run.feed(
      assistant("m1", [
        toolUse("t1", "Write", { file_path: "/p/new.ts" }),
        toolUse("t2", "Write", { file_path: "/p/old.ts" }),
        toolUse("t3", "Edit", { file_path: "/p/a.ts" }),
      ]),
      user([toolResult("t1", "ok")], { type: "create", structuredPatch: [] }),
      user([toolResult("t2", "ok")], { type: "update", content: "existing", structuredPatch: [] }),
      user([toolResult("t3", "no match", true)]),
    );
    expect(run.events.slice(3)).toEqual([
      changed("tool/t1", toolItem(editTool("/p/new.ts", "added", []), "done")),
      changed("tool/t2", toolItem(editTool("/p/old.ts", "modified", []), "done")),
      changed("tool/t3", toolItem(editTool("/p/a.ts", "modified", []), "failed")),
    ]);
  });

  test("Read gives its range while running from the offset and limit, when both are positive integers", () => {
    const run = start();
    run.feed(
      assistant("m1", [
        toolUse("a", "Read", { file_path: "/f", offset: 10, limit: 5 }),
        toolUse("b", "Read", { file_path: "/f", offset: 10 }),
        toolUse("c", "Read", { file_path: "/f", limit: 5 }),
        toolUse("d", "Read", { file_path: "/f", offset: 0, limit: 5 }),
        toolUse("e", "Read", { file_path: "/f", offset: 1.5, limit: 5 }),
      ]),
    );
    const lines = run.events.map((event) => (contentOf(event).tool as { lines: unknown }).lines);
    expect(lines).toEqual([{ first: 10, last: 14 }, null, null, null, null]);
  });

  test("Read takes its lines from the structured result: null for the whole file, else the range", () => {
    const run = start();
    const text = (startLine: number, numLines: number, totalLines: number) => ({
      type: "text",
      file: { filePath: "/f", content: "secret", startLine, numLines, totalLines },
    });
    run.feed(
      assistant("m1", [
        toolUse("whole", "Read", { file_path: "/f" }),
        toolUse("range", "Read", { file_path: "/f" }),
        toolUse("tail", "Read", { file_path: "/f", offset: 1, limit: 2 }),
        toolUse("empty", "Read", { file_path: "/f" }),
        toolUse("image", "Read", { file_path: "/f" }),
      ]),
      user([toolResult("whole", "x")], text(1, 40, 40)),
      user([toolResult("range", "x")], text(11, 20, 100)),
      user([toolResult("tail", "x")], text(5, 0, 8)),
      user([toolResult("empty", "x")], text(1, 0, 0)),
      user([toolResult("image", "x")], { type: "image", file: { base64: "AAAA" } }),
    );
    const read = (key: string, lines: unknown) =>
      changed(`tool/${key}`, toolItem({ kind: "read", path: "/f", lines }, "done"));
    expect(run.events.slice(5)).toStrictEqual([
      read("whole", null),
      read("range", { first: 11, last: 30 }),
      read("tail", { first: 5, last: 5 }),
      read("empty", null),
      read("image", null),
    ]);
    expect(JSON.stringify(run.events)).not.toContain("secret");
    expect(run.drops).toEqual([]);
  });

  test("Grep gives the matches, else the files, and the content, else the file names, and Glob the files and their names", () => {
    const run = start();
    run.feed(
      assistant("m1", [
        toolUse("a", "Grep", { pattern: "foo", path: "/src" }),
        toolUse("b", "Grep", { pattern: "bar" }),
        toolUse("c", "Grep", { pattern: "baz" }),
        toolUse("d", "Grep", { pattern: "qux", path: 7 }),
        toolUse("e", "Glob", { pattern: "*.ts", path: "/src" }),
      ]),
      user([toolResult("a", "x")], {
        numFiles: 2,
        numMatches: 5,
        content: "a:1:foo",
        filenames: [],
      }),
      user([toolResult("b", "x")], { numFiles: 2, filenames: ["a.ts", "b.ts"] }),
      user([toolResult("c", "x")], { filenames: [] }),
      user([toolResult("d", "x")], { numFiles: 0 }),
      user([toolResult("e", "x")], { numFiles: 2, filenames: ["a.ts", "b.ts"], truncated: false }),
    );
    expect(run.events[4]).toEqual(
      added("tool/e", toolItem(searchTool("*.ts", "/src", null), "running")),
    );
    expect(run.events.slice(5)).toEqual([
      changed("tool/a", toolItem(searchTool("foo", "/src", 5, "a:1:foo"), "done")),
      changed("tool/b", toolItem(searchTool("bar", null, 2, "a.ts\nb.ts"), "done")),
      changed("tool/c", toolItem(searchTool("baz", null, null, ""), "done")),
      changed("tool/d", toolItem(searchTool("qux", null, 0, null), "done")),
      changed("tool/e", toolItem(searchTool("*.ts", "/src", 2, "a.ts\nb.ts"), "done")),
    ]);
  });

  test("WebFetch and WebSearch take their output from the result text, with an image shown as a marker", () => {
    const run = start();
    run.feed(
      assistant("m1", [
        toolUse("a", "WebFetch", { url: "https://example.test/", prompt: "p" }),
        toolUse("b", "WebSearch", { query: "whales" }),
      ]),
      user([toolResult("a", "page text")], { bytes: 9 }),
      user([
        toolResult("b", [
          { type: "text", text: "one" },
          { type: "image", source: { type: "base64", data: "AAAABBBB" } },
          { type: "document", source: {} },
          { type: "text", text: "two" },
        ]),
      ]),
    );
    expect(run.events.slice(2)).toEqual([
      changed(
        "tool/a",
        toolItem(
          {
            kind: "fetch",
            url: "https://example.test/",
            output: "page text",
            outputTruncated: false,
          },
          "done",
        ),
      ),
      changed("tool/b", toolItem(searchTool("whales", null, null, "one\n[image]\ntwo"), "done")),
    ]);
    expect(JSON.stringify(run.events)).not.toContain("AAAABBBB");
  });

  test("other tools keep their details and only a successful TodoWrite replaces the saved plan", async () => {
    const run = start();
    const input = { description: "Run the tests", extra: 1 };
    const todos = [
      { content: "Read the code", status: "completed", activeForm: "Reading the code" },
      { content: "Fix the bug", status: "in_progress", activeForm: "Fixing the bug" },
      { content: "Run the tests", status: "pending", activeForm: "Running the tests" },
    ];
    const other = (output: string | null) =>
      toolItem(
        {
          kind: "other",
          name: "mcp__server__tool",
          summary: "Run the tests",
          input: JSON.stringify(input),
          output,
          outputTruncated: false,
        },
        output === null ? "running" : "done",
      );
    run.feed(
      assistant("m1", [
        toolUse("a", "mcp__server__tool", input),
        toolUse("b", "TodoWrite", { todos }),
      ]),
      user([toolResult("a", "result")], { anything: true }),
    );
    expect(run.events).toEqual([
      added("tool/a", other(null)),
      added(
        "tool/b",
        toolItem(
          {
            kind: "other",
            name: "TodoWrite",
            summary: null,
            input: JSON.stringify({ todos }),
            ...none,
          },
          "running",
        ),
      ),
      changed("tool/a", other("result")),
    ]);
    run.feed(user([toolResult("b", "Saved")]));
    run.feed(
      assistant("m2", [toolUse("c", "TodoWrite", { todos: [] })]),
      user([toolResult("c", "Failed", true)]),
    );
    const steps = [
      { text: "Read the code", state: "done" },
      { text: "Fix the bug", state: "doing" },
      { text: "Run the tests", state: "todo" },
    ];
    expect(run.events.filter((event) => event.type === "plan")).toEqual([{ type: "plan", steps }]);
    expect(await planAfterRestart(run.events)).toEqual(steps);
  });

  test("the summary is the first non-empty string in the listed order, cut to its first line and 200 characters", () => {
    const summaryOf = (input: unknown) => {
      const run = start();
      run.feed(assistant("m1", [toolUse("a", "Other", input)]));
      return (contentOf(run.events[0]).tool as { summary: string | null }).summary;
    };
    expect(summaryOf({ command: "c", prompt: "p", description: "" })).toBe("c");
    expect(summaryOf({ prompt: "p", skill: "s", description: "  " })).toBe("s");
    expect(summaryOf({ description: 3, subject: "sub" })).toBe("sub");
    expect(summaryOf({ prompt: "first\nsecond" })).toBe("first");
    expect(summaryOf({ prompt: "\n  lead\r\nsecond" })).toBe("lead");
    expect(summaryOf({ prompt: "é".repeat(500) })).toBe("é".repeat(200));
    expect(summaryOf({ other: "x" })).toBeNull();
    expect(summaryOf("not an object")).toBeNull();
  });

  test("a field a kind needs that is not a string becomes empty, and the item is still added", () => {
    const run = start();
    run.feed(
      assistant("m1", [
        toolUse("a", "Bash", { command: 3 }),
        toolUse("b", "Edit", {}),
        toolUse("c", "Read", null),
        toolUse("d", "Grep", { pattern: [] }),
        toolUse("e", "WebFetch", { url: 1 }),
        toolUse("f", "WebSearch", { query: {} }),
      ]),
    );
    expect(run.events).toEqual([
      added("tool/a", toolItem(commandTool(""), "running")),
      added("tool/b", toolItem(editTool("", "modified", []), "running")),
      added("tool/c", toolItem({ kind: "read", path: "", lines: null }, "running")),
      added("tool/d", toolItem(searchTool("", null, null), "running")),
      added("tool/e", toolItem({ kind: "fetch", url: "", ...none }, "running")),
      added("tool/f", toolItem(searchTool("", null, null), "running")),
    ]);
    expect(run.drops).toEqual([]);
  });

  test("the structured result is used only when the message holds exactly one tool result", () => {
    const run = start();
    run.feed(
      assistant("m1", [
        toolUse("a", "Bash", { command: "a" }),
        toolUse("b", "Bash", { command: "b" }),
      ]),
      user([toolResult("a", "text a"), toolResult("b", "text b")], {
        stdout: "structured",
        stderr: "",
      }),
    );
    expect(run.events.slice(2)).toEqual([
      changed("tool/a", toolItem(commandTool("a", "text a"), "done")),
      changed("tool/b", toolItem(commandTool("b", "text b"), "done")),
    ]);
    expect(run.drops).toEqual([]);
  });

  test.each([
    ["Bash", { command: "ls" }, { stdout: 1, stderr: "" }],
    ["Bash", { command: "ls" }, "a string"],
    ["Edit", { file_path: "/f" }, { structuredPatch: "no" }],
    ["Edit", { file_path: "/f" }, { structuredPatch: [{ oldStart: -1, newStart: 1, lines: [] }] }],
    ["Edit", { file_path: "/f" }, { structuredPatch: [{ oldStart: 1, newStart: 1, lines: [1] }] }],
    ["Write", { file_path: "/f" }, { type: 3, structuredPatch: [] }],
    ["Read", { file_path: "/f" }, { type: "text", file: { startLine: "1" } }],
    ["Read", { file_path: "/f" }, { file: {} }],
    ["Grep", { pattern: "p" }, { numMatches: "3" }],
    ["Grep", { pattern: "p" }, { content: 3 }],
    ["Grep", { pattern: "p" }, { filenames: "a" }],
    ["Glob", { pattern: "p" }, { numFiles: -1 }],
    ["Glob", { pattern: "p" }, { filenames: [1] }],
  ])(
    "a structured result of %s that does not match its schema gives the text, one drop",
    (name, input, structured) => {
      const run = start();
      run.feed(
        assistant("m1", [toolUse("a", name, input)]),
        user([toolResult("a", "the text")], structured),
      );
      expect(run.events).toHaveLength(2);
      const final = { content: contentOf(run.events[1]) };
      expect(final.content.status).toBe("done");
      if (name === "Bash" || name === "Grep" || name === "Glob") {
        expect((final.content.tool as { output: unknown }).output).toBe("the text");
      }
      expect(run.drops).toEqual([`a structured result of ${name} that does not match its schema`]);
    },
  );

  test("every other user message reports nothing", () => {
    const run = start();
    run.feed(
      { type: "user", parent_tool_use_id: null, message: { role: "user", content: "hello" } },
      user([{ type: "text", text: "hello" }]),
      { ...user([{ type: "text", text: "synthetic" }]), isSynthetic: true },
      { ...user([]), isReplay: true },
    );
    expect(run.events).toEqual([]);
    expect(run.drops).toEqual([]);
  });
});

describe("denied tools", () => {
  const denied = (id: string, message = "No one can approve this") => ({
    type: "system",
    subtype: "permission_denied",
    tool_name: "Bash",
    tool_use_id: id,
    message,
  });

  test("a tool refused by a rule or by auto mode is declined with the message as the output of a kind that has one, and its later result changes nothing", () => {
    const run = start();
    run.feed(
      assistant("m1", [
        toolUse("a", "Bash", { command: "sudo x" }),
        toolUse("b", "WebFetch", { url: "u" }),
        toolUse("c", "Grep", { pattern: "p" }),
        toolUse("d", "Skill", { skill: "s" }),
        toolUse("e", "Edit", { file_path: "/f" }),
        toolUse("f", "Read", { file_path: "/g" }),
      ]),
      denied("a"),
      denied("b", "no fetch"),
      denied("c", "no grep"),
      denied("d", "no skill"),
      denied("e"),
      denied("f"),
      user([toolResult("a", "denied", true)]),
    );
    expect(run.events.slice(6)).toEqual([
      changed("tool/a", toolItem(commandTool("sudo x", "No one can approve this"), "declined")),
      changed(
        "tool/b",
        toolItem(
          { kind: "fetch", url: "u", output: "no fetch", outputTruncated: false },
          "declined",
        ),
      ),
      changed("tool/c", toolItem(searchTool("p", null, null, "no grep"), "declined")),
      changed(
        "tool/d",
        toolItem(
          {
            kind: "other",
            name: "Skill",
            summary: "s",
            input: '{"skill":"s"}',
            output: "no skill",
            outputTruncated: false,
          },
          "declined",
        ),
      ),
      changed("tool/e", toolItem(editTool("/f", "modified", []), "declined")),
      changed("tool/f", toolItem({ kind: "read", path: "/g", lines: null }, "declined")),
    ]);
    expect(run.drops).toEqual([]);
  });

  test("only a refusal by the check of auto mode marks the step", () => {
    const run = start();
    run.feed(
      assistant(
        "m1",
        ["a", "b", "c", "d"].map((id) => toolUse(id, "Bash", { command: "ls" })),
      ),
      { ...denied("a"), decision_reason_type: "classifier" },
      { ...denied("b"), decision_reason_type: "rule" },
      denied("c"),
      { ...denied("d"), decision_reason_type: "classifier", agent_id: "sub" },
    );
    const declined = toolItem(commandTool("ls", "No one can approve this"), "declined");
    expect(run.events.slice(4)).toEqual([
      { ...changed("tool/a", declined), refusedByAgent: true },
      changed("tool/b", declined),
      changed("tool/c", declined),
    ]);
  });

  test("a denial for an unknown id is dropped, and one from a subagent is dropped silently", () => {
    const run = start();
    run.feed(
      denied("ghost"),
      { ...denied("ghost"), agent_id: "sub" },
      {
        type: "system",
        subtype: "permission_denied",
      },
    );
    expect(run.events).toEqual([]);
    expect(run.drops).toHaveLength(2);
  });

  test("a call a person refused is declined with Claude Code's text when its result is an error, even when told before the call is seen", () => {
    const run = start();
    run.mapping.refusedByPerson("b");
    run.feed(
      assistant("m1", [
        toolUse("a", "Bash", { command: "ls" }),
        toolUse("b", "Bash", { command: "rm" }),
      ]),
    );
    run.mapping.refusedByPerson("a");
    run.feed(
      user([toolResult("a", "The user denied this action.", true)]),
      user([toolResult("b", "refused", true)]),
    );
    expect(run.events.slice(2)).toEqual([
      changed("tool/a", toolItem(commandTool("ls", "The user denied this action."), "declined")),
      changed("tool/b", toolItem(commandTool("rm", "refused"), "declined")),
    ]);
    expect(run.drops).toEqual([]);
  });

  test("a refusal does not outlive its turn, and a successful result of a refused id is done", () => {
    const run = start();
    run.mapping.refusedByPerson("a");
    run.feed(
      success,
      assistant("m1", [toolUse("a", "Bash", { command: "ls" })]),
      user([toolResult("a", "x", true)]),
    );
    expect(run.events.at(-1)).toEqual(
      changed("tool/a", toolItem(commandTool("ls", "x"), "failed")),
    );
  });

  test("the refusals it remembers are bounded, oldest first, and an id too long is not kept", () => {
    const run = start();
    for (let id = 0; id < 1100; id++) run.mapping.refusedByPerson(`t${id}`);
    run.mapping.refusedByPerson("x".repeat(300));
    run.feed(
      assistant("m1", [
        toolUse("t0", "Bash", { command: "a" }),
        toolUse("t1099", "Bash", { command: "b" }),
      ]),
      user([toolResult("t0", "o", true)]),
      user([toolResult("t1099", "o", true)]),
    );
    expect(
      run.events.slice(2).map((event) => event.type === "item-changed" && event.content),
    ).toEqual([
      toolItem(commandTool("a", "o"), "failed"),
      toolItem(commandTool("b", "o"), "declined"),
    ]);
  });
});

describe("subagents", () => {
  test.each(["call first", "start first", "completed first", "parent task only"])(
    "a nested foreground report stays on its own task with %s",
    (order) => {
      const run = start();
      const outer: SDKTaskStartedMessage = {
        type: "system",
        subtype: "task_started",
        task_type: "local_agent",
        task_id: "outer-task",
        tool_use_id: "outer-call",
        spawn_depth: 1,
        description: "Review",
        is_backgrounded: false,
        session_id: "session",
        uuid: "00000000-0000-4000-8000-000000000001",
      };
      const inner: SDKTaskStartedMessage = {
        ...outer,
        task_id: "inner-task",
        tool_use_id: "inner-call",
        spawn_depth: 2,
        description: "Inspect",
        uuid: "00000000-0000-4000-8000-000000000002",
        ...((order === "call first" || order === "parent task only") && {
          parent_task_id: outer.task_id,
        }),
      };
      const call = assistant("nested", [toolUse("inner-call", "Agent", {})], "model", "outer-call");
      run.feed(assistant("main", [toolUse("outer-call", "Agent", {})]), outer);
      if (order === "start first") run.feed(inner, call);
      else if (order === "parent task only") run.feed(inner);
      else run.feed(call, inner);
      if (order === "completed first")
        run.feed({
          type: "system",
          subtype: "task_updated",
          task_id: inner.task_id,
          patch: { status: "completed" },
        });
      run.feed(
        user([toolResult("inner-call", "Unrelated")], undefined, "other-call"),
        user([toolResult("inner-call", "Inner report")], undefined, "outer-call"),
        user([toolResult("outer-call", "Outer report")]),
        success,
      );
      const added = run.events.filter((event) => event.type === "item-added");
      expect(added).toHaveLength(2);
      const last = (key: string) =>
        run.events.findLast((event) => event.type === "item-changed" && event.key === key);
      expect(last(added[1]!.key)).toMatchObject({
        content: { description: "Inspect", status: "done", result: "Inner report" },
      });
      expect(last(added[0]!.key)).toMatchObject({
        content: { description: "Review", status: "done", result: "Outer report" },
      });
    },
  );

  test("a message, partial message or tool result with a parent tool call is dropped silently", () => {
    const run = start();
    run.feed(
      assistant("m1", [toolUse("agent", "Agent", { description: "Look around" })]),
      stream({ type: "message_start", message: { id: "s1", model: "m" } }, "agent"),
      stream({ type: "content_block_start", index: 0, content_block: { type: "text" } }, "agent"),
      assistant(
        "s1",
        [textBlock("inner"), toolUse("inner", "Bash", { command: "ls" })],
        "m",
        "agent",
      ),
      user([toolResult("inner", "x")], undefined, "agent"),
      user([toolResult("agent", "report")]),
    );
    expect(run.events).toEqual([]);
    run.mapping.turnEndedWithoutResult();
    const agent = (output: string | null) =>
      toolItem(
        {
          kind: "other",
          name: "Agent",
          summary: "Look around",
          input: '{"description":"Look around"}',
          output,
          outputTruncated: false,
        },
        output === null ? "running" : "done",
      );
    expect(run.events).toEqual([
      added("tool/agent", agent(null)),
      changed("tool/agent", agent("report")),
    ]);
    expect(run.drops).toEqual([]);
  });
});

describe("the mode Claude Code reports", () => {
  const init = (mode: unknown = "default") => ({
    type: "system",
    subtype: "init",
    claude_code_version: "2.1.345",
    permissionMode: mode,
  });
  const text = "Claude Code would not run in the mode auto";

  test("init gives the sink its version, mode and details and reports nothing, and one without a version string is dropped and asks the sink nothing", () => {
    const run = start();
    run.feed(
      {
        ...init("acceptEdits"),
        capabilities: ["interrupt_cancel_queued_v1"],
        terminal_slash_commands: ["statusline"],
      },
      { ...init(), permissionMode: undefined },
      { type: "system", subtype: "init", permissionMode: "default" },
      { ...init(), claude_code_version: 3 },
    );
    expect(run.versions).toEqual(["2.1.345", "2.1.345"]);
    expect(run.modes).toEqual(["acceptEdits", undefined]);
    expect(run.details[0]).toEqual({
      capabilities: ["interrupt_cancel_queued_v1"],
      terminalCommands: ["statusline"],
    });
    expect(run.events).toEqual([]);
    expect(run.drops).toHaveLength(2);
  });

  test("a mode the sink refuses fails the turn at once with its text, the rest of the turn is discarded up to its result, and the next turn maps as any other", () => {
    const run = start(text);
    run.feed(
      init(),
      messageStart("m1"),
      blockStart(0, { type: "text", text: "" }),
      textDelta(0, "never shown"),
      assistant("m1", [textBlock("never shown"), toolUse("a", "Bash", { command: "ls" })]),
      user([toolResult("a", "out")]),
      { type: "system", subtype: "permission_denied", tool_use_id: "a", message: "m" },
      { type: "not-a-message" },
    );
    expect(run.events).toEqual([
      { type: "turn-ended", outcome: "failed", error: text, usagePending: true },
    ]);
    expect(run.drops).toEqual([]);
    run.feed({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["x"] });
    expect(run.events).toHaveLength(1);
    run.feed(assistant("m2", [textBlock("Hello")]), success);
    expect(run.events.slice(1)).toEqual([
      added("m2/text/0", agentContent("Hello", false)),
      { type: "turn-ended", outcome: "done" },
    ]);
  });

  test("a late result after a refused mode accounts for usage without ending the turn again", () => {
    const run = start(text);
    const result = (n: number) => ({
      ...success,
      total_cost_usd: n,
      modelUsage: {
        m: {
          inputTokens: n,
          outputTokens: n,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
        },
      },
    });
    run.feed(init(), result(2), result(5));
    expect(run.events).toMatchObject([
      { type: "turn-ended", outcome: "failed" },
      { type: "usage", input: 2, cost: 2000000 },
      { type: "usage", input: 3, cost: 3000000 },
      { type: "turn-ended", outcome: "done" },
    ]);
  });

  test("the turn is discarded even if its result is interrupted, and state from before is let go", () => {
    const run = start(text);
    run.feed(assistant("m0", [toolUse("a", "Bash", { command: "ls" })]));
    run.mapping.interruptRequested();
    run.feed(init(), success);
    run.feed(user([toolResult("a", "late")]));
    expect(run.events.map((event) => event.type)).toEqual(["item-added", "turn-ended"]);
    expect(run.events[1]).toEqual({
      type: "turn-ended",
      outcome: "failed",
      error: text,
      usagePending: true,
    });
    expect(run.drops).toEqual(["a tool result for a tool call never seen"]);
  });

  test("a failed result with a startup reason tells the sink before the turn end, and a result that did not fail does not", () => {
    const order: string[] = [];
    const run = start();
    const mapping = new ClaudeCodeMapping({
      clean: plainText,
      report: (event) => order.push(event.type),
      drop: () => {},
      init: () => undefined,
      startupFailed: (reason, message) => order.push(`startup:${reason}:${message}`),
      ...quiet,
    });
    mapping.message({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      errors: ["No root"],
      startup_failure_reason: "bypass_root",
    });
    mapping.message({ ...success, startup_failure_reason: "bypass_root" });
    expect(order).toEqual(["startup:bypass_root:No root", "turn-ended", "turn-ended"]);
    run.feed({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      errors: ["Plain failure"],
    });
    expect(run.startups).toEqual([]);
    run.mapping.interruptRequested();
    run.feed({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      errors: ["x"],
      startup_failure_reason: "bypass_root",
    });
    expect(run.startups).toEqual([]);
    expect(run.events.at(-1)).toEqual({ type: "turn-ended", outcome: "interrupted" });
  });
});

test("system messages and kinds with nothing to show report and drop nothing", () => {
  const run = start();
  const subtypes = ["status", "api_retry", "hook_started", "task_started", "notification", "new"];
  const types = ["tool_progress", "auth_status", "tool_use_summary", "rate_limit_event"];
  run.feed(
    ...subtypes.map((subtype) => ({ type: "system", subtype })),
    ...types.map((type) => ({ type })),
    {
      type: "command_lifecycle",
      command_uuid: "a",
      state: "queued",
      uuid: "b",
      session_id: "c",
      written_at: "time",
    },
  );
  expect(run.events).toEqual([]);
  expect(run.drops).toEqual([]);
});

test("turn notices keep the agent's text without exposing request or message ids", () => {
  let running = true;
  const run = start(undefined, () => running);
  const long = "x".repeat(maxNoticeLength + 1);
  run.feed(
    { type: "system", subtype: "informational", level: "info", content: "Progress" },
    {
      type: "system",
      subtype: "informational",
      level: "info",
      content: "Stopped by a hook",
      prevent_continuation: true,
    },
    { type: "system", subtype: "informational", level: "warning", content: long },
    { type: "system", subtype: "model_refusal_fallback", content: "Retrying", request_id: "r" },
    { type: "system", subtype: "model_refusal_no_fallback", content: "No retry" },
    { type: "system", subtype: "notification", text: "Ready", key: "internal" },
    { type: "system", subtype: "notification", text: "  " },
  );
  running = false;
  run.feed({ type: "system", subtype: "notification", text: "Too late" });
  expect(run.events).toEqual(
    ["Stopped by a hook", cutString(long, maxNoticeLength), "Retrying", "No retry", "Ready"].map(
      (text, index) => added(`notice/${index}`, { kind: "notice", text }),
    ),
  );
  expect(run.drops).toEqual([]);
});

describe("prompt suggestions", () => {
  const suggestion = (text: unknown) => ({
    type: "prompt_suggestion",
    suggestion: text,
    uuid: "4b8f8f8e-5f0e-4f57-9b1a-1d2c3b4a5f60",
    session_id: "conversation",
  });

  test("a suggestion after the turn's result is the predicted next prompt, one while a turn runs is left out, and one without text is dropped", () => {
    let running = true;
    const run = start(undefined, () => running);
    run.feed(suggestion("From the turn before"), { type: "result", subtype: "success" });
    running = false;
    run.feed(suggestion("Run the tests again"), suggestion(undefined), suggestion(42));
    expect(run.events.slice(1)).toEqual([
      { type: "prompt-suggestion", text: "Run the tests again" },
    ]);
    expect(run.drops).toEqual([
      "a prompt suggestion without text",
      "a prompt suggestion without text",
    ]);
  });
});

test("a resumed background task replaces the old run even without an empty list", () => {
  const run = start();
  const task = { task_id: "shell", task_type: "local_bash", description: "Check" };
  const list = (tasks: object[]) => ({
    type: "system",
    subtype: "background_tasks_changed",
    tasks,
  });
  const ended = (run_id: string, status: string) => ({
    type: "system",
    subtype: "task_notification",
    task_id: "shell",
    run_id,
    status,
  });
  run.feed(
    list([{ ...task, run_id: "a" }]),
    ended("a", "completed"),
    list([{ ...task, run_id: "b" }]),
    ended("b", "stopped"),
    list([{ ...task, run_id: "a" }]),
    ended("a", "failed"),
    list([]),
  );
  expect(run.events.filter((event) => event.type === "background").at(-1)?.works).toMatchObject([
    { key: "background/1", end: { how: "done" } },
    { key: "background/2", end: { how: "stopped" } },
  ]);
  expect(run.drops).toEqual([]);
});

test("a background list can arrive before the resumed subagent's first update", () => {
  const run = start();
  const task = { task_id: "agent", task_type: "local_agent", description: "Check" };
  const started = { ...task, type: "system", subtype: "task_started", is_backgrounded: true };
  const list = (run_id: string) => ({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: [{ ...task, run_id }],
  });
  run.feed({ ...started, run_id: "a" }, list("a"), list("b"));
  const latest = () => run.events.filter((event) => event.type === "background").at(-1)?.works;
  expect(latest()?.[0]?.subagent).toBeDefined();
  expect(latest()?.[1]?.subagent).toBeUndefined();
  run.feed({ ...started, run_id: "b" });
  expect(latest()?.[1]?.subagent).toBeDefined();
  expect(latest()?.[1]?.subagent).not.toBe(latest()?.[0]?.subagent);
});

test("a thinking update acknowledges its message without charging estimated tokens", () => {
  const run = start();
  run.feed({
    type: "system",
    subtype: "thinking_tokens",
    user_message_uuid: "send",
    estimated_tokens: 90,
    estimated_tokens_delta: 10,
  });
  expect(run.consumed).toEqual([["send"]]);
  expect(run.events).toEqual([]);
});

describe("the turn's end", () => {
  const ended = (run: Run) => run.events.filter((event) => event.type === "turn-ended");

  test("an abort can come from the agent, and the next ordinary turn still succeeds", () => {
    const run = start();
    run.feed(
      { ...success, terminal_reason: "aborted_streaming" },
      { type: "result", subtype: "error_during_execution", terminal_reason: "aborted_tools" },
      { ...success, terminal_reason: "completed" },
      { ...success, terminal_reason: "future_reason" },
    );
    expect(ended(run).map((event) => event.outcome)).toEqual([
      "interrupted",
      "interrupted",
      "done",
      "done",
    ]);
  });

  test("an abort from the agent also settles background subagents", () => {
    const run = start();
    run.feed(
      {
        type: "system",
        subtype: "task_started",
        task_type: "local_agent",
        task_id: "background",
        description: "Check",
        is_backgrounded: true,
      },
      { ...success, terminal_reason: "aborted_tools" },
    );
    expect(run.events.at(-2)).toMatchObject({
      type: "item-changed",
      content: { kind: "subagent", status: "stopped" },
    });
  });

  test("structured failures fill in absent errors and keep the agent's own explanation", () => {
    const run = start();
    const error = { type: "result", subtype: "error_during_execution", errors: [" "] };
    run.feed(
      { ...error, terminal_reason: "turn_setup_failed" },
      { ...error, terminal_reason: "budget_exhausted", errors: ["Out of funds"] },
      { ...success, terminal_reason: "five_hour_line_reached" },
      { ...success, terminal_reason: "tool_deferred_unavailable" },
    );
    expect(ended(run)).toMatchObject([
      { outcome: "failed", error: "Claude Code could not start the turn." },
      { outcome: "failed", error: "Out of funds" },
      { outcome: "failed", limit: { resetsAt: null }, error: expect.stringContaining("five-hour") },
      { outcome: "failed", error: expect.stringContaining("defer") },
    ]);
  });

  test("the final assistant text after an unchecked denial is not an error explanation", () => {
    const run = start();
    for (const reason of ["no_verdict", "no_check_in_session", "nobody_to_ask"]) {
      run.feed({
        ...success,
        is_error: true,
        result: "Here is what I did.",
        permission_denials: [{ auto_mode_unchecked: reason }],
      });
    }
    expect(ended(run)).toMatchObject([
      { outcome: "failed", error: expect.stringContaining("could not check") },
      { outcome: "failed", error: expect.stringContaining("could not check") },
      { outcome: "failed", error: expect.stringContaining("could not ask") },
    ]);
  });

  test.each([
    [{ subtype: "success", is_error: false, result: "done" }, { outcome: "done" }],
    [{ subtype: "success" }, { outcome: "done" }],
    [{ subtype: "success", is_error: true, result: "Not logged in" }, { error: "Not logged in" }],
    [
      { subtype: "error_during_execution", is_error: true, result: "text", errors: ["a"] },
      { error: "text" },
    ],
    [{ subtype: "error_during_execution", is_error: true, errors: ["a", "b"] }, { error: "a\nb" }],
    [{ subtype: "error_max_turns", errors: ["a", 3, "b"], result: "  " }, { error: "a\nb" }],
    [{ subtype: "error_during_execution", errors: [] }, { error: "Claude Code reported an error" }],
    [{ subtype: "error_max_turns", errors: "no" }, { error: "Claude Code reported an error" }],
    [{ is_error: true }, { error: "Claude Code reported an error" }],
  ])("a result %j ends the turn with %j", (fields, end) => {
    const run = start();
    run.feed({ type: "result", ...fields });
    const outcome = "error" in end ? { outcome: "failed", ...end } : end;
    expect(ended(run)).toEqual([{ type: "turn-ended", ...outcome }]);
    expect(run.drops).toEqual([]);
  });

  test("any result after an interrupt request ends the turn as interrupted, once", () => {
    const run = start();
    run.mapping.interruptRequested();
    run.feed({ type: "result", subtype: "error_during_execution", errors: ["aborted"] }, success);
    expect(ended(run)).toEqual([
      { type: "turn-ended", outcome: "interrupted" },
      { type: "turn-ended", outcome: "done" },
    ]);
  });

  test("a result clears the turn's state, so keys and tool ids can be used again", () => {
    const run = start();
    run.feed(
      assistant("m1", [textBlock("a"), toolUse("t", "Bash", { command: "ls" })]),
      success,
      assistant("m1", [textBlock("b"), toolUse("t", "Bash", { command: "ls" })]),
      user([toolResult("t", "x")]),
    );
    expect(run.events.filter((event) => event.type === "item-added")).toHaveLength(4);
    expect(run.events.at(-1)).toEqual(changed("tool/t", toolItem(commandTool("ls", "x"), "done")));
    expect(run.drops).toEqual([]);
  });

  test("a result after a partial message of an earlier turn does not leak its block", () => {
    const run = start();
    run.feed(messageStart("m1"), blockStart(0, { type: "text" }), success, textDelta(0, "late"));
    expect(run.drops).toHaveLength(1);
    expect(run.events.filter((event) => event.type === "text-appended")).toEqual([]);
  });
});

describe("unreadable input", () => {
  const broken: [string, unknown][] = [
    ["null", null],
    ["an array", []],
    ["an unknown type", { type: "from_the_future" }],
    ["a stream event without an event", { type: "stream_event" }],
    ["a stream event of an unknown type", stream({ type: "novel" })],
    [
      "a message start with a long id",
      stream({ type: "message_start", message: { id: "x".repeat(257) } }),
    ],
    ["a block start with a negative index", blockStart(-1, { type: "text" })],
    ["a block start before any message start", blockStart(0, { type: "text" })],
    [
      "a delta of an unknown type",
      stream({ type: "content_block_delta", index: 0, delta: { type: "x" } }),
    ],
    ["a delta without a delta", stream({ type: "content_block_delta", index: 0 })],
    ["a text delta for a block never started", textDelta(0, "a")],
    ["an assistant message without content", { type: "assistant", message: { id: "m" } }],
    ["an assistant text block without text", assistant("m", [{ type: "text" }])],
    [
      "an assistant thinking block with a number",
      assistant("m", [{ type: "thinking", thinking: 3 }]),
    ],
    ["an assistant block that is not an object", assistant("m", ["text"])],
    ["an assistant block of an unknown type", assistant("m", [{ type: "hologram" }])],
    ["a tool call without a name", assistant("m", [{ type: "tool_use", id: "t", input: {} }])],
    ["a tool call with a long id", assistant("m", [toolUse("t".repeat(257), "Bash", {})])],
    ["a user message without a message", { type: "user" }],
    ["a tool result without an id", user([{ type: "tool_result", content: "x" }])],
    ["a tool result for an unknown tool", user([toolResult("ghost", "x")])],
    [
      "a denial without a message",
      { type: "system", subtype: "permission_denied", tool_use_id: "t" },
    ],
  ];

  test.each(broken)("%s reports nothing but one drop", (_name, message) => {
    const run = start();
    run.feed(message);
    expect(run.events).toEqual([]);
    expect(run.versions).toEqual([]);
    expect(run.drops).toHaveLength(1);
  });

  test("the reasons are fixed texts that hold nothing the agent wrote", () => {
    const run = start();
    for (const [, message] of broken) run.feed(message);
    run.feed(
      { type: "secret-type" },
      assistant("m", [{ type: "secret-block" }]),
      stream({ type: "secret-event" }),
    );
    for (const reason of run.drops) expect(reason).not.toContain("secret");
    expect(run.drops.every((reason) => reason.length < 80)).toBe(true);
  });

  test("a broken block does not stop the good blocks around it", () => {
    const run = start();
    run.feed(assistant("m", [textBlock("a"), { type: "hologram" }, textBlock("b")]));
    expect(run.events).toEqual([
      added("m/text/0", agentContent("a", false)),
      added("m/text/1", agentContent("b", false)),
    ]);
    expect(run.drops).toHaveLength(1);
  });

  test("a value that throws when read is a drop, never a throw", () => {
    const run = start();
    const hostile = {
      type: "assistant",
      get message(): never {
        throw new Error("boom");
      },
    };
    expect(() => run.mapping.message(hostile)).not.toThrow();
    expect(run.drops).toHaveLength(1);
  });
});

describe("what the mapping remembers", () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const heapUsed = () => {
    collect();
    return process.memoryUsage().heapUsed;
  };

  test("100 tool calls with inputs of 4 MiB that get no result keep its heap under 12 MiB", () => {
    const bound = 12 * 1024 * 1024;
    const ended: AdapterEvent[] = [];
    const mapping = new ClaudeCodeMapping({
      clean: plainText,
      report: (event) => {
        if (event.type === "turn-ended") ended.push(event);
      },
      drop: () => {},
      init: () => undefined,
      startupFailed: () => {},
      ...quiet,
    });
    const before = heapUsed();
    for (let call = 0; call < 100; call++) {
      const large = Buffer.alloc(4 * 1024 * 1024, String(call).padStart(8, "0")).toString();
      const input = call % 2 === 0 ? { command: large } : { data: large };
      const name = call % 2 === 0 ? "Bash" : "mcp__notes__store";
      mapping.message(assistant(`m${call}`, [toolUse(`t${call}`, name, input)]));
    }
    expect(heapUsed() - before).toBeLessThan(bound);
    mapping.message(success);
    expect(ended).toEqual([{ type: "turn-ended", outcome: "done" }]);
  });

  test("a model name is kept cut to the limit of a string in an item", () => {
    const run = start();
    const model = "m".repeat(maxOtherStringLength * 2);
    run.feed(messageStart("m1", model), blockStart(0, textBlock("")));
    expect(run.events).toEqual([added("m1/text/0", agentContent("", true, cutString(model)))]);
    expect(cutString(model).length).toBeLessThanOrEqual(maxOtherStringLength);
  });

  test("a message's state is let go once it has stopped and every block it streamed is complete, and a late complete message is still one item", () => {
    const run = start();
    run.feed(
      messageStart("m1"),
      blockStart(0, { type: "text", text: "" }),
      textDelta(0, "Hi"),
      stream({ type: "message_stop" }),
      assistant("m1", [textBlock("Hi")]),
      messageStart("m2"),
      blockStart(0, { type: "text", text: "" }),
      assistant("m2", [textBlock("Yo")]),
      stream({ type: "message_stop" }),
    );
    expect(run.events.map((event) => [event.type, "key" in event ? event.key : ""])).toEqual([
      ["item-added", "m1/text/0"],
      ["text-appended", "m1/text/0"],
      ["item-changed", "m1/text/0"],
      ["item-added", "m2/text/0"],
      ["item-changed", "m2/text/0"],
    ]);
    expect(run.drops).toEqual([]);
  });
});

const system = (subtype: string, fields: Record<string, unknown> = {}) => ({
  type: "system",
  subtype,
  ...fields,
});
const compacting = system("status", { status: "compacting" });
const boundary = (trigger: unknown, pre: unknown, post?: unknown) =>
  system("compact_boundary", {
    compact_metadata: {
      trigger,
      pre_tokens: pre,
      ...(post === undefined ? {} : { post_tokens: post }),
    },
  });
const compaction = (trigger: string, status: string, fields: Record<string, unknown> = {}) => ({
  kind: "compaction",
  trigger,
  status,
  tokensBefore: null,
  tokensAfter: null,
  ...fields,
});

describe("compaction", () => {
  test("a compacting status adds a running auto compaction, and its boundary makes it done with its trigger and tokens", () => {
    const run = start();
    run.feed(compacting, boundary("auto", 120_000, 9000));
    expect(run.events).toEqual([
      { type: "item-added", key: "compaction/0", content: compaction("auto", "running") },
      {
        type: "item-changed",
        key: "compaction/0",
        content: compaction("auto", "done", { tokensBefore: 120_000, tokensAfter: 9000 }),
      },
    ]);
    expect(run.compactionsEnded).toBe(1);
    expect(run.drops).toEqual([]);
  });

  test("each ask of the session makes one compaction manual until the turn's end, the boundary's own trigger wins, and one that cannot be read keeps the trigger asked for with no tokens", () => {
    const run = start();
    run.mapping.compactionAsked();
    run.feed(compacting, boundary("auto", 50, 10));
    run.mapping.compactionAsked();
    run.feed(
      compacting,
      system("compact_boundary", { compact_metadata: { trigger: "later", pre_tokens: -1 } }),
    );
    run.mapping.compactionAsked();
    run.feed(success, compacting);
    expect(run.events).toEqual([
      added("compaction/0", compaction("manual", "running")),
      changed("compaction/0", compaction("auto", "done", { tokensBefore: 50, tokensAfter: 10 })),
      added("compaction/1", compaction("manual", "running")),
      changed("compaction/1", compaction("manual", "done")),
      { type: "turn-ended", outcome: "done" },
      added("compaction/2", compaction("auto", "running")),
    ]);
  });

  test("a boundary with no status before it adds the item already done, with no tokens after when it gives none", () => {
    const run = start();
    run.feed(boundary("auto", 70_000));
    expect(run.events).toEqual([
      {
        type: "item-added",
        key: "compaction/0",
        content: compaction("auto", "done", { tokensBefore: 70_000, tokensAfter: null }),
      },
    ]);
    expect(run.compactionsEnded).toBe(1);
  });

  test("a failed compaction result makes the item failed with Claude Code's error, cut to the protocol's length, or says so with none, and one with no status before it is added failed", () => {
    const run = start();
    const error = "e".repeat(maxCompactionErrorLength + 10);
    run.feed(
      compacting,
      system("status", { status: null, compact_result: "failed", compact_error: error }),
    );
    expect(run.compactionsEnded).toBe(1);
    run.feed(system("status", { status: null, compact_result: "failed" }));
    expect(run.events.slice(1)).toEqual([
      changed(
        "compaction/0",
        compaction("auto", "failed", { error: cutString(error, maxCompactionErrorLength) }),
      ),
      added("compaction/1", compaction("auto", "failed", { error: compactionFailedText })),
    ]);
  });

  test("each compaction has its own key, a second compacting status adds nothing, and a success status changes nothing", () => {
    const run = start();
    run.feed(
      compacting,
      compacting,
      boundary("auto", 2, 1),
      system("status", { status: null, compact_result: "success" }),
      compacting,
      boundary("auto", 2, 1),
    );
    expect(run.events.map((event) => [event.type, "key" in event ? event.key : ""])).toEqual([
      ["item-added", "compaction/0"],
      ["item-changed", "compaction/0"],
      ["item-added", "compaction/1"],
      ["item-changed", "compaction/1"],
    ]);
  });

  test.each([
    ["/compact", true],
    ["/compact keep the plan", true],
    ["/compactly", false],
    ["compact", false],
    [" /compact", false],
    ["/compacting now", false],
  ])("%j is the command that compacts: %s", (text, compacts) => {
    expect(isCompactCommand(text)).toBe(compacts);
  });
});

describe("commands and local output", () => {
  test("a changed list of commands goes to the sink as it is, and one that is not a list is dropped", () => {
    const run = start();
    const commands = [{ name: "deploy", description: "", argumentHint: "<target>" }];
    run.feed(system("commands_changed", { commands }), system("commands_changed", { commands: 3 }));
    expect(run.commandLists).toEqual([commands]);
    expect(run.drops).toEqual(["a list of commands that does not match its schema"]);
    expect(run.events).toEqual([]);
  });

  test("a local command's output is a final agent message of Claude Code with no model, each with its own key", () => {
    const run = start();
    run.feed(
      system("local_command_output", { content: "Total cost: $0.00" }),
      system("local_command_output", { content: "Done" }),
      system("local_command_output", { content: 5 }),
    );
    expect(run.events).toEqual([
      {
        type: "item-added",
        key: "local-output/0",
        content: agentContent("Total cost: $0.00", false, null),
      },
      { type: "item-added", key: "local-output/1", content: agentContent("Done", false, null) },
    ]);
    expect(run.drops).toEqual(["a local command's output that does not match its schema"]);
  });
});

describe("consumed messages", () => {
  const echoed = (uuids: unknown, single?: string) => ({
    ...(uuids === undefined ? {} : { user_message_uuids: uuids }),
    ...(single === undefined ? {} : { user_message_uuid: single }),
  });

  test("an assistant message, a stream event and a result each hand the sink their list, before the turn's end", () => {
    const order: string[] = [];
    const mapping = new ClaudeCodeMapping({
      clean: plainText,
      report: (event) => order.push(event.type),
      drop: () => {},
      init: () => undefined,
      startupFailed: () => {},
      consumed: (uuids) => order.push(`consumed:${uuids.join(",")}`),
      commands: () => {},
      compactionStarting: () => {},
      compactionEnded: () => {},
    });
    mapping.message({ ...messageStart("m1"), ...echoed(["a"], "a") });
    mapping.message({ ...assistant("m1", [textBlock("hi")]), ...echoed(["a", "b"], "b") });
    mapping.message({ ...success, ...echoed(["a", "b", "c"], "c") });
    expect(order).toEqual([
      "consumed:a",
      "consumed:a,b",
      "item-added",
      "consumed:a,b,c",
      "turn-ended",
    ]);
  });

  test("the status before a model request hands its list, without a list the single UUID is the list, and a message with neither hands nothing", () => {
    const run = start();
    run.feed(
      { type: "system", subtype: "status", status: "requesting", ...echoed(["a", "b"]) },
      { ...success, ...echoed(undefined, "only") },
      { ...success },
      { ...success, ...echoed("x") },
    );
    expect(run.consumed).toEqual([["a", "b"], ["only"]]);
  });

  test("clearing the conversation reports the message that asked for it", () => {
    const run = start();
    run.feed(
      { type: "conversation_reset", trigger: "clear", user_message_uuid: "clear" },
      { type: "conversation_reset", trigger: "fresh_session" },
    );
    expect(run.consumed).toEqual([["clear"]]);
    expect(run.events).toEqual([]);
  });

  test("an init hands its list once the session accepted it, and a refused one hands nothing", () => {
    const order: string[] = [];
    let refusal: string | undefined;
    const mapping = new ClaudeCodeMapping({
      clean: plainText,
      ...quiet,
      report: (event) => order.push(event.type),
      drop: () => {},
      init: () => {
        order.push("init");
        return refusal;
      },
      startupFailed: () => {},
      consumed: (uuids) => order.push(`consumed:${uuids.join(",")}`),
    });
    const initMessage = { type: "system", subtype: "init", claude_code_version: "2.1.345" };
    mapping.message({ ...initMessage, ...echoed(["a"]) });
    refusal = "The mode was refused";
    mapping.message({ ...initMessage, ...echoed(["b"]) });
    expect(order).toEqual(["init", "consumed:a", "init", "turn-ended"]);
  });

  test("a subagent's messages and the user's own messages hand nothing", () => {
    const run = start();
    run.feed(
      { ...assistant("m1", [textBlock("hi")], "claude-test", "toolu_1"), ...echoed(["a"], "a") },
      { ...stream({ type: "message_start", message: { id: "m2" } }, "toolu_1"), ...echoed(["b"]) },
      { ...user([toolResult("t", "x")]), ...echoed(["c"]) },
    );
    expect(run.consumed).toEqual([]);
  });
});

test.each(["clear", "plan_mode_exit", undefined])(
  "a reset by %s starts new usage totals even when the next result exceeds the old one",
  (trigger) => {
    const run = start();
    const result = (inputTokens: number, costUSD: number) => ({
      ...success,
      total_cost_usd: costUSD,
      modelUsage: {
        small: {
          inputTokens,
          outputTokens: 2,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          costUSD,
        },
      },
    });
    const empty = { ...success, total_cost_usd: 0, modelUsage: {} };
    run.feed(
      result(10, 1),
      empty,
      result(12, 2),
      { type: "conversation_reset", trigger },
      empty,
      result(14, 3),
    );
    expect(run.events.filter((event) => event.type === "usage")).toMatchObject([
      { input: 10, output: 2, cost: 1_000_000 },
      { input: 2, output: 0, cost: 1_000_000 },
      { totalsOnly: true, totals: { cost: "0", models: [] } },
      { input: 14, output: 2, cost: 3_000_000 },
    ]);
    expect(run.drops).toEqual([]);
  },
);

test("bad usage cannot prevent settlement or replace the last valid totals", () => {
  const run = start();
  const model = {
    inputTokens: 10,
    outputTokens: 4,
    cacheReadInputTokens: 1,
    cacheCreationInputTokens: 0,
  };
  run.feed(
    { ...success, total_cost_usd: 0.0000005, modelUsage: { m: model } },
    { ...success, total_cost_usd: 1, modelUsage: { m: { ...model, inputTokens: -1 } } },
    { ...success, total_cost_usd: -1, modelUsage: {} },
    { ...success, total_cost_usd: 0.00000149, modelUsage: { m: { ...model, inputTokens: 11 } } },
  );
  expect(run.events.filter((event) => event.type === "usage")).toMatchObject([
    { input: 10, cost: 1 },
    { input: 1, cost: 0 },
  ]);
  expect(run.drops).toHaveLength(2);
  expect(run.events.filter((event) => event.type === "turn-ended")).toHaveLength(4);
});

test("a cost without a model is recorded up to the adapter limit", () => {
  const run = start();
  run.feed(
    { ...success, total_cost_usd: 1000000, modelUsage: {} },
    { ...success, total_cost_usd: 2000001, modelUsage: {} },
  );
  expect(run.events.filter((event) => event.type === "usage")).toMatchObject([
    { model: null, cost: 1000000000000 },
  ]);
  expect(run.drops).toHaveLength(1);
});

test("a resumed model uses the id as stored even when the SDK sends a longer one", () => {
  const events: AdapterEvent[] = [];
  const mapping = new ClaudeCodeMapping({
    clean: plainText,
    ...quiet,
    usageSoFar: {
      cost: "0.000001",
      models: [
        {
          key: hash("sha256", "m".repeat(101)),
          input: 3,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: null,
          cost: "0.000001",
        },
      ],
    },
    report: (event) => events.push(event),
    drop: () => {},
    init: () => undefined,
    startupFailed: () => {},
  });
  mapping.message({
    ...success,
    total_cost_usd: 0.000003,
    modelUsage: {
      ["m".repeat(101)]: {
        inputTokens: 8,
        outputTokens: 2,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        costUSD: 0.000003,
      },
    },
  });
  expect(events).toMatchObject([
    { type: "usage", input: 5, output: 1, cost: 2 },
    { type: "turn-ended" },
  ]);
});

test("Claude Code bounds a result at 1,024 models and refuses the next one whole", () => {
  const run = start();
  const model = {
    inputTokens: 1,
    outputTokens: 1,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    costUSD: Number.MIN_VALUE,
  };
  const modelUsage = Object.fromEntries(Array.from({ length: 1024 }, (_, i) => [String(i), model]));
  run.feed(
    { ...success, total_cost_usd: 1, modelUsage: { ...modelUsage, extra: model } },
    { ...success, total_cost_usd: 1, modelUsage },
  );
  expect(run.drops).toEqual(["too many Claude Code usage models"]);
  const events = run.events.filter((e) => e.type === "usage");
  expect(events).toHaveLength(1024);
  expect(events.at(-1)?.totals?.models).toHaveLength(1024);
  expect(events.reduce((sum, e) => sum + (e.cost ?? 0), 0)).toBe(1000000);
});

test("a bad thinking difference refuses the whole result before any model is reported", () => {
  const run = start();
  const model = {
    inputTokens: 1,
    outputTokens: 10,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    thinkingTokens: 1,
  };
  const result = (n: number, thinkingTokens: number) => ({
    ...success,
    total_cost_usd: n,
    modelUsage: {
      first: { ...model, inputTokens: n },
      second: { ...model, outputTokens: n, thinkingTokens },
    },
  });
  run.feed(result(10, 1), result(11, 3), result(12, 2));
  expect(run.drops).toHaveLength(1);
  expect(run.events.filter((e) => e.type === "usage")).toMatchObject([
    { model: "first", input: 10 },
    { model: "second", output: 10 },
    { model: "first", input: 2 },
    { model: "second", output: 2, reasoning: 1 },
  ]);
});

test("a native assignment and nested calls stay on the run, even across an early start and late report", () => {
  const run = start();
  const task = { type: "system", task_id: "native-run", tool_use_id: "delegate" };
  run.feed(
    assistant("main", [toolUse("delegate", "Agent", { prompt: "Read the guide" })]),
    assistant(
      "first",
      [thinkingBlock("private reasoning"), toolUse("a-call", "Bash", { command: "ls docs" })],
      "model",
      "delegate",
    ),
    { ...task, subtype: "task_started", task_type: "local_agent", description: "Guide" },
    assistant(
      "second",
      [toolUse("b-call", "Read", { file_path: "docs/guide.md" })],
      "model",
      "delegate",
    ),
    user(
      [toolResult("b-call", "private output"), toolResult("a-call", "private listing")],
      undefined,
      "delegate",
    ),
    { ...task, subtype: "task_updated", patch: { status: "completed" } },
    user([
      toolResult(
        "delegate",
        "<task-notification><task-id>native-run</task-id><output-file>/private/report</output-file><result>**Done**\n\n<em>Example</em></result></task-notification>",
      ),
    ]),
  );
  expect(run.events.filter((event) => event.type === "item-added")).toHaveLength(1);
  expect(run.events.at(-1)).toMatchObject({
    type: "item-changed",
    content: {
      kind: "subagent",
      task: "Read the guide",
      status: "done",
      steps: [
        { label: "List folder docs", status: "done" },
        { label: "Read docs/guide.md", status: "done" },
      ],
      result: "**Done**\n\n<em>Example</em>",
    },
  });
  expect(JSON.stringify(run.events)).not.toMatch(/private|native-run|a-call|b-call/);
});
