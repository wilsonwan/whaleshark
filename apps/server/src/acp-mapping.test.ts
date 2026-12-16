import { readFileSync } from "node:fs";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { itemContentSchema, maxItemBytes, maxNoticeLength, type Tool } from "@whaleshark/protocol";
import { afterEach, describe, expect, test } from "vite-plus/test";
import type { AdapterEvent, ReportedTurnEnd } from "./adapter.ts";
import { maxDiffTextBytes } from "./acp-diff.ts";
import type { AcpHooks, AcpToolCall, AcpToolHook } from "./acp-hooks.ts";
import {
  AcpMapping,
  maxChangesPerToolCall,
  maxFinishedToolCalls,
  maxTextUnitsPerItem,
  maxToolCalls,
  promptAnswerEnd,
} from "./acp-mapping.ts";
import { acpTexts } from "./acp-texts.ts";
import { antigravity } from "./antigravity.ts";
import { maxContentBytes, maxOtherStringLength } from "./item-size.ts";
import { acpTest } from "./test-acp-hooks.ts";

const hookSets: [string, AcpHooks][] = [
  ["antigravity", antigravity],
  ["acptest", acpTest],
];

const session = "s1";

interface Run {
  mapping: AcpMapping;
  events: AdapterEvent[];
  drops: string[];
  logs: string[];
  violations: string[];
  feed(...params: unknown[]): void;
}

const runs: Run[] = [];

afterEach(() => {
  const finishedRuns = runs.splice(0);
  for (const run of finishedRuns) expect(run.violations).toEqual([]);
});

function start(hooks: Pick<AcpHooks, "name" | "tool">, options: { turn?: boolean } = {}): Run {
  const events: AdapterEvent[] = [];
  const drops: string[] = [];
  const logs: string[] = [];
  const violations: string[] = [];
  const added = new Set<string>();
  const toolKinds = new Map<string, string>();
  const finished = new Set<string>();
  const mapping = new AcpMapping(hooks, {
    report(event) {
      events.push(event);
      if (event.type === "item-added" || event.type === "item-changed") {
        if (!itemContentSchema.safeParse(event.content).success) {
          violations.push(`${event.key} does not match its schema`);
        }
        const { content } = event;
        if (content.kind === "tool") {
          const { kind } = content.tool as Tool;
          if (toolKinds.get(event.key) !== "other" && (toolKinds.get(event.key) ?? kind) !== kind) {
            violations.push(`${event.key} changed its tool kind, which the server drops`);
          }
          toolKinds.set(event.key, kind);
        }
        const done =
          content.kind === "tool"
            ? content.status !== "running"
            : (content.kind === "agent" || content.kind === "thinking") &&
              content.streaming === false;
        if (event.type === "item-added") {
          if (added.has(event.key)) violations.push(`${event.key} was added twice`);
          added.add(event.key);
        } else {
          if (!added.has(event.key)) violations.push(`${event.key} changed before it was added`);
          if (finished.has(event.key)) violations.push(`${event.key} changed after it finished`);
        }
        if (done) finished.add(event.key);
      } else if (event.type === "text-appended") {
        if (!added.has(event.key)) violations.push(`${event.key} grew before it was added`);
        if (finished.has(event.key)) violations.push(`${event.key} grew after it finished`);
      }
    },
    drop: (reason) => drops.push(reason),
    log: (line) => logs.push(line),
  });
  mapping.setSession(session);
  if (options.turn !== false) mapping.beginTurn();
  const run: Run = {
    mapping,
    events,
    drops,
    logs,
    violations,
    feed: (...params) => {
      for (const one of params) mapping.update(one);
    },
  };
  runs.push(run);
  return run;
}

const note = (update: Record<string, unknown>, sessionId: unknown = session) => ({
  sessionId,
  update,
});
const textBlock = (text: string) => ({ type: "text", text });
const message = (text: string, messageId?: string) =>
  note({
    sessionUpdate: "agent_message_chunk",
    content: textBlock(text),
    ...(messageId === undefined ? {} : { messageId }),
  });
const thought = (text: string, messageId?: string) =>
  note({
    sessionUpdate: "agent_thought_chunk",
    content: textBlock(text),
    ...(messageId === undefined ? {} : { messageId }),
  });
const toolCall = (id: string, fields: Record<string, unknown> = {}) =>
  note({ sessionUpdate: "tool_call", toolCallId: id, title: "A tool", ...fields });
const toolUpdate = (id: string, fields: Record<string, unknown>) =>
  note({ sessionUpdate: "tool_call_update", toolCallId: id, ...fields });
const noticeUpdate = (title: string, description?: string) =>
  note({ sessionUpdate: "notice", severity: "info", title, description });
const output = (text: string) => ({ type: "content", content: textBlock(text) });
const diff = (path: string, oldText: string | null | undefined, newText: string) => ({
  type: "diff",
  path,
  oldText,
  newText,
});

const agentItem = (name: string, text: string, streaming: boolean) => ({
  kind: "agent",
  author: name,
  model: null,
  text,
  streaming,
});
const thinkingItem = (text: string, streaming: boolean) => ({ kind: "thinking", text, streaming });
const toolItem = (tool: Tool, status = "running") => ({
  kind: "tool",
  tool,
  status,
  duration: null,
});
const noOutput = { output: null, outputTruncated: false };
const other = (fields: Partial<Extract<Tool, { kind: "other" }>> = {}): Tool => ({
  kind: "other",
  name: "A tool",
  summary: null,
  input: null,
  output: null,
  outputTruncated: false,
  ...fields,
});
function toolOf(event: AdapterEvent | undefined): Tool | null {
  return event && "content" in event && event.content.kind === "tool"
    ? (event.content.tool as Tool)
    : null;
}
function noticeText(event: AdapterEvent | undefined): string {
  return event && "content" in event && event.content.kind === "notice"
    ? (event.content.text as string)
    : "";
}
const added = (key: string, content: unknown) => ({ type: "item-added", key, content });
const changed = (key: string, content: unknown) => ({ type: "item-changed", key, content });
const appended = (key: string, text: string) => ({ type: "text-appended", key, text });

test.each([undefined, "execute", "edit"])(
  "Antigravity waits for a kind before interpreting CommandLine: %s",
  (kind) => {
    const run = start(antigravity);
    run.feed(
      toolCall("t", { rawInput: { CommandLine: "ls" } }),
      toolUpdate("t", { kind, status: "completed", content: [diff("file", "a", "b")] }),
    );
    expect(toolOf(run.events[0])?.kind).toBe("other");
    expect(toolOf(run.events.at(-1))).toMatchObject(
      kind === "execute" ? { kind: "command", command: "ls" } : { kind: kind ?? "other" },
    );
  },
);

describe.each(hookSets)("the mapping with the %s hook set", (_label, hooks) => {
  const name = hooks.name;

  describe("messages and thinking", () => {
    test("the chunks of one message are one agent item that grows", () => {
      const run = start(hooks);
      run.feed(message("Hel"), message("lo"));
      expect(run.events).toEqual([
        added("1/text/0", agentItem(name, "Hel", true)),
        appended("1/text/0", "lo"),
      ]);
    });

    test("a new message id starts a new item and finishes the one before with its whole text", () => {
      const run = start(hooks);
      run.feed(message("a", "m1"), message("b", "m1"), message("c", "m2"));
      expect(run.events).toEqual([
        added("1/text/0", agentItem(name, "a", true)),
        appended("1/text/0", "b"),
        changed("1/text/0", agentItem(name, "ab", false)),
        added("1/text/1", agentItem(name, "c", true)),
      ]);
    });

    test("a chunk without a message id after one with an id is a new message, and the same missing id is not", () => {
      const run = start(hooks);
      run.feed(message("a", "m1"), message("b"), message("c"));
      expect(run.events.map((event) => event.type)).toEqual([
        "item-added",
        "item-changed",
        "item-added",
        "text-appended",
      ]);
    });

    test("a tool call between the chunks of one message id starts a new item", () => {
      const run = start(hooks);
      run.feed(message("a", "m1"), toolCall("t1"), message("b", "m1"));
      expect(run.events).toEqual([
        added("1/text/0", agentItem(name, "a", true)),
        changed("1/text/0", agentItem(name, "a", false)),
        added("1/tool/t1", toolItem(other())),
        added("1/text/1", agentItem(name, "b", true)),
      ]);
    });

    test("an update to a tool call that is already there does not end the message", () => {
      const run = start(hooks);
      run.feed(
        toolCall("t1"),
        message("a"),
        toolUpdate("t1", { status: "in_progress" }),
        message("b"),
      );
      expect(run.events.map((event) => event.type)).toEqual([
        "item-added",
        "item-added",
        "item-changed",
        "text-appended",
      ]);
    });

    test("a thought gives a thinking item, and a thought between message chunks makes three items", () => {
      const run = start(hooks);
      run.feed(thought("hm"), thought("m"), message("a"), thought("b"), message("c"));
      expect(run.events).toEqual([
        added("1/text/0", thinkingItem("hm", true)),
        appended("1/text/0", "m"),
        changed("1/text/0", thinkingItem("hmm", false)),
        added("1/text/1", agentItem(name, "a", true)),
        changed("1/text/1", agentItem(name, "a", false)),
        added("1/text/2", thinkingItem("b", true)),
        changed("1/text/2", thinkingItem("b", false)),
        added("1/text/3", agentItem(name, "c", true)),
      ]);
    });

    test("a notice between the chunks of one message id starts a new item", () => {
      const run = start(hooks);
      run.feed(message("a", "m1"), noticeUpdate("Heads up"), message("b", "m1"));
      expect(run.events).toEqual([
        added("1/text/0", agentItem(name, "a", true)),
        changed("1/text/0", agentItem(name, "a", false)),
        added("1/notice/0", { kind: "notice", text: "Heads up" }),
        added("1/text/1", agentItem(name, "b", true)),
      ]);
    });

    test("a chunk with no text reports nothing and does not end the message", () => {
      const run = start(hooks);
      run.feed(message("a", "m1"), message("", "m1"), message("b", "m1"));
      expect(run.events).toEqual([
        added("1/text/0", agentItem(name, "a", true)),
        appended("1/text/0", "b"),
      ]);
    });

    test.each([
      ["text", textBlock("hi"), "hi"],
      ["an image", { type: "image", data: "AAAA", mimeType: "image/png" }, "[image]"],
      ["audio", { type: "audio", data: "AAAA", mimeType: "audio/wav" }, "[audio]"],
      [
        "a resource link",
        { type: "resource_link", name: "a", uri: "file:///a.txt" },
        "file:///a.txt",
      ],
      [
        "an embedded resource",
        { type: "resource", resource: { uri: "file:///b.txt", text: "body" } },
        "file:///b.txt",
      ],
    ])("a content block of %s gives its text", (_kind, content, expected) => {
      const run = start(hooks);
      run.feed(note({ sessionUpdate: "agent_message_chunk", content }));
      expect(run.events).toEqual([added("1/text/0", agentItem(name, expected, true))]);
      expect(run.drops).toEqual([]);
    });

    test.each([
      ["of a type that is not known", { type: "video", uri: "x" }],
      ["text that is not a string", { type: "text", text: 5 }],
      ["a link without a uri", { type: "resource_link", name: "a" }],
      ["a link without a name", { type: "resource_link", uri: "x" }],
      ["a resource without a uri", { type: "resource", resource: { text: "x" } }],
      ["a resource without a body", { type: "resource", resource: { uri: "x" } }],
      ["an image without data", { type: "image", mimeType: "image/png" }],
      ["an image without a MIME type", { type: "image", data: "AAAA" }],
      ["audio without data", { type: "audio", mimeType: "audio/wav" }],
      ["audio without a MIME type", { type: "audio", data: "AAAA" }],
    ])("a content block %s gives nothing and is dropped", (_kind, content) => {
      const run = start(hooks);
      run.feed(note({ sessionUpdate: "agent_message_chunk", content }), message("fine"));
      expect(run.events).toEqual([added("1/text/0", agentItem(name, "fine", true))]);
      expect(run.drops).toHaveLength(1);
    });
  });

  describe("tool calls", () => {
    const rows: [string, Record<string, unknown>, Tool, string][] = [
      [
        "an execute with a command string, output and exit code",
        {
          kind: "execute",
          rawInput: { command: "ls -l" },
          content: [output("a"), output("b")],
          rawOutput: { exitCode: 0 },
          status: "completed",
        },
        { kind: "command", command: "ls -l", output: "a\nb", outputTruncated: false, exitCode: 0 },
        "done",
      ],
      [
        "an execute with a command given as words",
        { kind: "execute", rawInput: { command: ["git", "status"] }, status: "in_progress" },
        { kind: "command", command: "git status", ...noOutput, exitCode: null },
        "running",
      ],
      [
        "an execute whose command is not text or words",
        { kind: "execute", rawInput: { command: ["git", 1] } },
        { kind: "command", command: "A tool", ...noOutput, exitCode: null },
        "running",
      ],
      [
        "an execute that failed, with the exit code in snake case",
        { kind: "execute", rawOutput: { exit_code: 2 }, status: "failed" },
        { kind: "command", command: "A tool", ...noOutput, exitCode: 2 },
        "failed",
      ],
      [
        "an execute whose exit code is not an integer",
        { kind: "execute", rawOutput: { exitCode: 1.5 } },
        { kind: "command", command: "A tool", ...noOutput, exitCode: null },
        "running",
      ],
      [
        "a read with a location",
        { kind: "read", locations: [{ path: "/src/a.ts", line: 3 }, { path: "/src/b.ts" }] },
        { kind: "read", path: "/src/a.ts", lines: null },
        "running",
      ],
      [
        "a read without a location, which is an other",
        { kind: "read", title: "Read a file", status: "completed" },
        other({ name: "Read a file" }),
        "done",
      ],
      [
        "a search with a query, a location and output",
        {
          kind: "search",
          rawInput: { query: "needle" },
          locations: [{ path: "/src" }],
          content: [output("hit")],
        },
        {
          kind: "search",
          query: "needle",
          path: "/src",
          results: null,
          output: "hit",
          outputTruncated: false,
        },
        "running",
      ],
      [
        "a search with a pattern and no location",
        { kind: "search", rawInput: { pattern: "*.ts" } },
        { kind: "search", query: "*.ts", path: null, results: null, ...noOutput },
        "running",
      ],
      [
        "a search with no input",
        { kind: "search", title: "Find things" },
        { kind: "search", query: "Find things", path: null, results: null, ...noOutput },
        "running",
      ],
      [
        "a fetch with a url and output",
        { kind: "fetch", rawInput: { url: "https://example.org/" }, content: [output("page")] },
        { kind: "fetch", url: "https://example.org/", output: "page", outputTruncated: false },
        "running",
      ],
      [
        "a fetch without a url, which is an other",
        { kind: "fetch", title: "Fetch it", status: "completed" },
        other({ name: "Fetch it" }),
        "done",
      ],
      ["a think", { kind: "think", title: "Pondering" }, other({ name: "Pondering" }), "running"],
      [
        "a switch_mode",
        { kind: "switch_mode", title: "Switching" },
        other({ name: "Switching" }),
        "running",
      ],
      [
        "an other with a name, input and a raw output but no content",
        {
          kind: "other",
          name: "web_search",
          title: "Search the web",
          rawInput: { q: 1 },
          rawOutput: { ok: true },
        },
        other({
          name: "web_search",
          summary: "Search the web",
          input: '{"q":1}',
          output: '{"ok":true}',
        }),
        "running",
      ],
      [
        "an other with content, whose image is shown as text",
        {
          kind: "other",
          rawOutput: { ignored: true },
          content: [
            output("one"),
            { type: "content", content: { type: "image", data: "A", mimeType: "image/png" } },
          ],
        },
        other({ output: "one\n[image]" }),
        "running",
      ],
      ["a tool call with no kind", {}, other(), "running"],
      ["a tool call of a kind that is not known", { kind: "future" }, other(), "running"],
      [
        "an edit without a diff",
        { kind: "edit", title: "Edit a file", content: [output("done")], status: "completed" },
        other({ name: "Edit a file", output: "done" }),
        "done",
      ],
    ];

    test.each(rows)("%s", (_label, fields, tool, status) => {
      const run = start(hooks);
      run.feed(toolCall("t1", fields));
      expect(run.events).toEqual([added("1/tool/t1", toolItem(tool, status))]);
      expect(run.drops).toEqual([]);
    });

    test.each([
      ["pending", "running"],
      ["in_progress", "running"],
      ["completed", "done"],
      ["failed", "failed"],
    ])("the status %s is %s", (status, expected) => {
      const run = start(hooks);
      run.feed(toolCall("t1", { status }));
      expect(run.events).toEqual([added("1/tool/t1", toolItem(other(), expected))]);
    });

    describe("diffs", () => {
      const editOf = (...changes: unknown[]) => ({ kind: "edit", changes, changesOmitted: 0 });

      test("a diff with no old text adds a file", () => {
        const run = start(hooks);
        run.feed(toolCall("t1", { kind: "edit", content: [diff("/a.txt", null, "x\ny\n")] }));
        expect(run.events).toEqual([
          added(
            "1/tool/t1",
            toolItem(
              editOf({
                change: "added",
                path: "/a.txt",
                binary: false,
                hunks: [
                  {
                    oldStart: 0,
                    newStart: 1,
                    lines: [
                      { kind: "added", text: "x" },
                      { kind: "added", text: "y" },
                    ],
                  },
                ],
                linesOmitted: 0,
              }) as Tool,
            ),
          ),
        ]);
      });

      test("a diff with old text modifies a file", () => {
        const run = start(hooks);
        run.feed(
          toolCall("t1", { kind: "edit", content: [diff("/a.txt", "a\nb\nc\n", "a\nB\nc\n")] }),
        );
        expect(run.events).toEqual([
          added(
            "1/tool/t1",
            toolItem(
              editOf({
                change: "modified",
                path: "/a.txt",
                binary: false,
                hunks: [
                  {
                    oldStart: 1,
                    newStart: 1,
                    lines: [
                      { kind: "context", text: "a" },
                      { kind: "removed", text: "b" },
                      { kind: "added", text: "B" },
                      { kind: "context", text: "c" },
                    ],
                  },
                ],
                linesOmitted: 0,
              }) as Tool,
            ),
          ),
        ]);
      });

      test.each(["delete", "edit"])(
        "a diff before %s has the same classification as a diff after it",
        (kind) => {
          const content = [
            diff("empty", "old", ""),
            diff("nonempty", "old", "new"),
            diff("new", null, ""),
          ];
          const run = start(hooks);
          run.feed(
            toolCall("late", { content }),
            toolUpdate("late", { kind, status: "completed" }),
            toolCall("first", { kind, content, status: "completed" }),
          );
          expect(toolOf(run.events[1])).toEqual(toolOf(run.events[2]));
        },
      );

      test.each(["delete", "edit"])("a conflicting diff cannot replace the initial %s", (kind) => {
        const run = start(hooks);
        run.feed(
          toolCall("t", { kind }),
          toolUpdate("t", {
            kind: kind === "delete" ? "edit" : "delete",
            content: [diff("file", "old", "")],
          }),
        );
        expect(toolOf(run.events.at(-1))).toMatchObject({
          changes: [{ change: kind === "delete" ? "deleted" : "modified" }],
        });
      });

      test("a delete that leaves no text deletes a file", () => {
        const run = start(hooks);
        run.feed(toolCall("t1", { kind: "delete", content: [diff("/a.txt", "a\n", "")] }));
        expect(run.events).toEqual([
          added(
            "1/tool/t1",
            toolItem(
              editOf({
                change: "deleted",
                path: "/a.txt",
                binary: false,
                hunks: [{ oldStart: 1, newStart: 0, lines: [{ kind: "removed", text: "a" }] }],
                linesOmitted: 0,
              }) as Tool,
            ),
          ),
        ]);
      });

      test("a move with a diff is an edit, and several diffs are several changes in order", () => {
        const run = start(hooks);
        run.feed(
          toolCall("t1", {
            kind: "move",
            content: [
              diff("/b.txt", "1\n", "2\n"),
              output("moved"),
              diff("/a.txt", undefined, "x\n"),
            ],
          }),
        );
        const [event] = run.events;
        const tool = toolOf(event);
        expect(tool).toMatchObject({ kind: "edit", changesOmitted: 0 });
        expect(
          tool?.kind === "edit" && tool.changes.map((change) => [change.path, change.change]),
        ).toEqual([
          ["/b.txt", "modified"],
          ["/a.txt", "added"],
        ]);
      });

      test("a tool call with more changes than the mapping keeps counts the rest as omitted", () => {
        const run = start(hooks);
        const content = Array.from({ length: maxChangesPerToolCall + 3 }, (_, index) =>
          diff(`/f${index}.txt`, null, "x\n"),
        );
        run.feed(toolCall("t1", { kind: "edit", content }));
        const [event] = run.events;
        const tool = toolOf(event);
        expect(tool).toMatchObject({ kind: "edit", changesOmitted: 3 });
        expect(tool?.kind === "edit" && tool.changes).toHaveLength(maxChangesPerToolCall);
      });

      test("a diff over the size limit is an edit with no lines and one log line without its text", () => {
        const run = start(hooks);
        const big = "secret ".repeat(maxDiffTextBytes / 7 + 1);
        run.feed(toolCall("t1", { kind: "edit", content: [diff("/a.txt", "a\n", big)] }));
        const [event] = run.events;
        const tool = toolOf(event);
        expect(tool?.kind === "edit" && tool.changes[0]?.hunks).toEqual([]);
        expect(run.logs).toHaveLength(1);
        expect(run.logs[0]).not.toContain("secret");
      });

      test("the kind that came with a delete is used when its diff arrives in an update", () => {
        const run = start(hooks);
        run.feed(
          toolCall("t1", { kind: "delete" }),
          toolUpdate("t1", { content: [diff("/a.txt", "a\n", "")] }),
        );
        const last = run.events.at(-1);
        const tool = toolOf(last);
        expect(tool?.kind === "edit" && tool.changes[0]?.change).toBe("deleted");
      });
    });

    describe("a call whose details come later", () => {
      const path = "/a.txt";
      const edit = (status: string) =>
        toolItem(
          {
            kind: "edit",
            changes: [
              {
                path,
                change: "modified",
                hunks: [
                  {
                    oldStart: 1,
                    newStart: 1,
                    lines: [
                      { kind: "removed", text: "a" },
                      { kind: "added", text: "b" },
                    ],
                  },
                ],
              },
            ],
            changesOmitted: 0,
          } as unknown as Tool,
          status,
        );

      test.each([
        ["edit", { content: [diff(path, "a\n", "b\n")] }, edit("done")],
        [
          "read",
          { locations: [{ path }] },
          toolItem({ kind: "read", path, lines: null } as Tool, "done"),
        ],
        [
          "fetch",
          { rawInput: { url: "https://example.org/" } },
          toolItem({ kind: "fetch", url: "https://example.org/", ...noOutput }, "done"),
        ],
      ])("the details of %s that come only with its end give one item", (kind, details, item) => {
        const run = start(hooks);
        run.feed(toolCall("t1", { kind, status: "in_progress" }));
        expect(run.events).toEqual([]);
        run.feed(toolUpdate("t1", { status: "completed", ...details }));
        expect(run.events).toMatchObject([added("1/tool/t1", item)]);
      });

      test("an edit whose diff comes while it runs is added then, and changes to its end", () => {
        const run = start(hooks);
        run.feed(
          toolCall("t1", { kind: "edit" }),
          toolUpdate("t1", { content: [diff(path, "a\n", "b\n")] }),
          toolUpdate("t1", { status: "completed" }),
        );
        expect(run.events).toMatchObject([
          added("1/tool/t1", edit("running")),
          changed("1/tool/t1", edit("done")),
        ]);
      });

      test("an edit that fails without a diff is an other with the agent's text", () => {
        const run = start(hooks);
        run.feed(
          toolCall("t1", { kind: "edit" }),
          toolUpdate("t1", { status: "failed", content: [output("no such file")] }),
        );
        expect(run.events).toEqual([
          added("1/tool/t1", toolItem(other({ output: "no such file" }), "failed")),
        ]);
      });

      test("a call still without its details when the turn ends is added before the end", () => {
        const run = start(hooks);
        run.feed(toolCall("t1", { kind: "edit" }));
        run.mapping.endTurn({ outcome: "interrupted" });
        expect(run.events).toEqual([
          added("1/tool/t1", toolItem(other())),
          { type: "turn-ended", outcome: "interrupted" },
        ]);
      });

      test("a call added at the turn's end shows its whole output", () => {
        const run = start(hooks);
        const long = "o".repeat(maxOtherStringLength * 2);
        run.feed(toolCall("t1", { kind: "edit", content: [output(long)] }));
        run.mapping.endTurn({ outcome: "done" });
        expect(run.events[0]).toEqual(added("1/tool/t1", toolItem(other({ output: long }))));
      });

      test("text goes on in a new item after the call starts, and ends when the call is added", () => {
        const run = start(hooks);
        run.feed(
          message("a", "m1"),
          toolCall("t1", { kind: "edit" }),
          message("b", "m1"),
          toolUpdate("t1", { status: "failed" }),
        );
        expect(run.events).toEqual([
          added("1/text/0", agentItem(name, "a", true)),
          changed("1/text/0", agentItem(name, "a", false)),
          added("1/text/1", agentItem(name, "b", true)),
          changed("1/text/1", agentItem(name, "b", false)),
          added("1/tool/t1", toolItem(other(), "failed")),
        ]);
      });

      test("an edit keeps its changes when its last content holds no diff", () => {
        const run = start(hooks);
        run.feed(
          toolCall("t1", { kind: "edit", content: [diff(path, "a\n", "b\n")] }),
          toolUpdate("t1", { status: "completed", content: [output("Made 1 replacement")] }),
        );
        expect(run.events).toMatchObject([
          added("1/tool/t1", edit("running")),
          changed("1/tool/t1", edit("done")),
        ]);
      });

      test("a late kind settles the original call with its output", () => {
        const run = start(hooks);
        run.feed(
          toolCall("t1"),
          toolUpdate("t1", { kind: "execute", status: "completed", content: [output("out")] }),
        );
        expect(run.events).toEqual([
          added("1/tool/t1", toolItem(other())),
          changed(
            "1/tool/t1",
            toolItem(
              {
                kind: "command",
                command: "A tool",
                output: "out",
                outputTruncated: false,
                exitCode: null,
              },
              "done",
            ),
          ),
        ]);
      });
    });

    test("approval subjects follow the first specific kind and command input alone is inconclusive", () => {
      const run = start(hooks);
      const request = { toolCallId: "t", title: "Run" };
      run.feed(toolCall("t", { title: "Run", rawInput: { command: "ls" } }));
      expect(run.mapping.permission(request, false)?.subject?.kind).toBe("tool");
      run.feed(toolUpdate("t", { kind: "execute" }), toolUpdate("t", { kind: "edit" }));
      expect(run.mapping.permission(request, false)?.subject).toEqual({
        kind: "command",
        command: "ls",
      });
      run.feed(
        toolUpdate("t", { status: "completed", rawOutput: { exitCode: 0 } }),
        toolUpdate("t", { kind: "read" }),
      );
      expect(run.events.map((e) => toolOf(e)?.kind)).toEqual([
        "other",
        "command",
        "command",
        "command",
      ]);
      expect(toolOf(run.events.at(-1))).toMatchObject({ command: "ls", exitCode: 0 });
    });

    test.each([undefined, "edit", "think"])(
      "a call without details stays other for %s, even after a late execute",
      (kind) => {
        const run = start(hooks);
        run.feed(
          toolCall("t", { rawInput: { command: "ls" } }),
          toolUpdate("t", { kind, status: "completed" }),
          toolUpdate("t", { kind: "execute" }),
        );
        expect(run.events.map((e) => toolOf(e)?.kind)).toEqual(["other", "other"]);
      },
    );

    test.each([0, 1])("a late command at the item byte budget plus %i", (extra) => {
      const run = start(hooks);
      const empty = toolItem(
        { kind: "command", command: "A tool", output: "", outputTruncated: false, exitCode: null },
        "done",
      );
      const size = maxContentBytes - JSON.stringify(empty).length;
      run.feed(
        toolCall("t"),
        toolUpdate("t", {
          kind: "execute",
          status: "completed",
          content: [output("x".repeat(size + extra))],
        }),
      );
      const event = run.events.at(-1)!;
      expect(toolOf(event)).toMatchObject({ kind: "command", outputTruncated: extra === 1 });
      if ("content" in event)
        expect(JSON.stringify(event.content).length).toBeLessThanOrEqual(maxContentBytes);
    });

    describe("updates", () => {
      test("an update replaces the fields it holds and keeps the others, and its content replaces the whole list", () => {
        const run = start(hooks);
        run.feed(
          toolCall("t1", { kind: "execute", title: "Run it", rawInput: { command: "ls" } }),
          toolUpdate("t1", { status: "in_progress", content: [output("one"), output("two")] }),
          toolUpdate("t1", { content: [output("three")], rawOutput: { exitCode: 0 } }),
          toolUpdate("t1", { status: "completed" }),
        );
        const command = (text: string | null, exitCode: number | null) =>
          ({
            kind: "command",
            command: "ls",
            output: text,
            outputTruncated: false,
            exitCode,
          }) as Tool;
        expect(run.events).toEqual([
          added("1/tool/t1", toolItem(command(null, null))),
          changed("1/tool/t1", toolItem(command("one\ntwo", null))),
          changed("1/tool/t1", toolItem(command("three", 0))),
          changed("1/tool/t1", toolItem(command("three", 0), "done")),
        ]);
      });

      test("an update for a tool call never added adds it once, with an empty title when it has none", () => {
        const run = start(hooks);
        run.feed(
          toolUpdate("t9", { kind: "execute", status: "in_progress" }),
          toolUpdate("t9", { content: [output("x")] }),
        );
        expect(run.events).toEqual([
          added(
            "1/tool/t9",
            toolItem({ kind: "command", command: "", ...noOutput, exitCode: null }),
          ),
          changed(
            "1/tool/t9",
            toolItem({
              kind: "command",
              command: "",
              output: "x",
              outputTruncated: false,
              exitCode: null,
            }),
          ),
        ]);
      });

      test("tool calls reported once and already finished are each added once, final", () => {
        const run = start(hooks);
        run.feed(
          toolCall("t1", { status: "completed" }),
          toolUpdate("t2", { status: "failed", title: "Broken" }),
        );
        expect(run.events).toEqual([
          added("1/tool/t1", toolItem(other(), "done")),
          added("1/tool/t2", toolItem(other({ name: "Broken" }), "failed")),
        ]);
      });

      test("a tool call that is finished reports nothing more, even when it is announced again", () => {
        const run = start(hooks);
        run.feed(
          toolCall("t1"),
          toolUpdate("t1", { status: "failed" }),
          toolUpdate("t1", { status: "in_progress" }),
          toolCall("t1"),
        );
        expect(run.events.map((event) => event.type)).toEqual(["item-added", "item-changed"]);
      });

      test(`the ids of finished tool calls are kept for ${maxFinishedToolCalls} calls, the oldest forgotten first`, () => {
        const run = start(hooks);
        for (let call = 0; call <= maxFinishedToolCalls; call++) {
          if (call === maxFinishedToolCalls) {
            run.feed(toolUpdate("t0", { kind: "execute" }));
            expect(run.events).toHaveLength(maxFinishedToolCalls);
          }
          run.feed(toolCall(`t${call}`, { status: "completed" }));
        }
        const before = run.events.length;
        run.feed(toolUpdate(`t${maxFinishedToolCalls}`, { status: "in_progress" }));
        expect(run.events).toHaveLength(before);
        run.feed(toolUpdate("t0", { status: "in_progress" }));
        expect(run.events).toHaveLength(before + 1);
        expect(run.violations.splice(0)).toEqual(["1/tool/t0 was added twice"]);
      });

      test("the output of a tool call keeps its end, within the item budget, and says it was cut", () => {
        const kept: (string | null)[] = [];
        const run = start({
          name,
          tool: (call) => {
            kept.push(call.text);
            return undefined;
          },
        });
        const long = `${"A".repeat(maxItemBytes * 2)}THE END`;
        run.feed(toolCall("t1", { kind: "execute", content: [output(long)] }));
        expect(kept[0]?.length).toBeLessThanOrEqual(maxItemBytes);
        expect(kept[0]?.endsWith("THE END")).toBe(true);
        const [event] = run.events;
        const tool = toolOf(event);
        expect(tool?.kind === "command" && tool.outputTruncated).toBe(true);
        expect(tool?.kind === "command" && tool.output?.endsWith("THE END")).toBe(true);
        expect(JSON.stringify(event).length).toBeLessThanOrEqual(maxContentBytes + 100);
      });

      test("raw output shown for want of content keeps its end too, and says it was cut", () => {
        const run = start(hooks);
        const long = `${"A".repeat(1_100_000)}THE END`;
        run.feed(
          toolCall("t1", { kind: "other", rawOutput: long }),
          toolUpdate("t1", { status: "completed" }),
        );
        for (const event of run.events) {
          const tool = toolOf(event);
          if (tool?.kind !== "other") throw new Error("expected an other");
          expect(tool.output?.endsWith('THE END"')).toBe(true);
          expect(tool.output?.length).toBeGreaterThan(1_000_000);
          expect(tool.outputTruncated).toBe(true);
        }
        expect(run.events).toHaveLength(2);
      });

      test("a hook is told when the output it is given was cut, also by a later update", () => {
        const flags: (boolean | null)[] = [];
        const run = start({
          name,
          tool: (_call, mapped) => {
            flags.push("outputTruncated" in mapped ? mapped.outputTruncated : null);
            return undefined;
          },
        });
        const long = "o".repeat(maxItemBytes * 2);
        for (const [id, fields] of [
          ["t1", { content: [output(long)] }],
          ["t2", { rawOutput: long }],
        ] as const) {
          run.feed(
            toolCall(id, fields),
            toolUpdate(id, { status: "in_progress" }),
            toolUpdate(id, { content: [output("short")], rawOutput: "short" }),
          );
        }
        expect(flags).toEqual([true, true, false, true, true, false]);
      });

      test("a kind or a status that is not in the schema leaves the call's own", () => {
        const seen: unknown[] = [];
        const run = start({
          name,
          tool: (call) => {
            seen.push([call.kind, call.status]);
            return undefined;
          },
        });
        run.feed(
          toolCall("t1", { kind: "execute", status: "in_progress" }),
          toolUpdate("t1", { kind: "future", status: "weird", content: [output("out")] }),
        );
        expect(seen).toEqual([
          ["execute", "in_progress"],
          ["execute", "in_progress"],
        ]);
        expect(run.events.at(-1)).toMatchObject({ content: { tool: { output: "out" } } });
      });

      test("every text of a tool call is cut to the limit of a string in an item, before the call is kept", () => {
        const kept: AcpToolCall[] = [];
        const run = start({
          name,
          tool: (call) => {
            kept.push(call);
            return undefined;
          },
        });
        const long = "c".repeat(maxOtherStringLength * 3);
        run.feed(
          toolCall("t1", { kind: "execute", rawInput: { command: long } }),
          toolCall("t2", { kind: "fetch", rawInput: { url: long } }),
          toolCall("t3", { title: long, rawInput: { q: long } }),
          toolCall("t4", { kind: "read", locations: [{ path: long }] }),
        );
        const tools = run.events.map((event) => toolOf(event));
        expect(tools[0]?.kind === "command" && tools[0].command).toHaveLength(maxOtherStringLength);
        expect(tools[1]?.kind === "fetch" && tools[1].url).toHaveLength(maxOtherStringLength);
        expect(tools[2]?.kind === "other" && tools[2].name).toHaveLength(maxOtherStringLength);
        expect(tools[2]?.kind === "other" && tools[2].input).toHaveLength(maxOtherStringLength);
        expect(tools[3]?.kind === "read" && tools[3].path).toHaveLength(maxOtherStringLength);
        const lengths = kept.flatMap((call) => [
          call.title,
          call.path,
          call.input.json,
          call.input.command,
          call.input.url,
        ]);
        expect(lengths.filter((text) => text !== null).length).toBeGreaterThan(4);
        for (const text of lengths)
          expect(text?.length ?? 0).toBeLessThanOrEqual(maxOtherStringLength);
      });

      test(`a turn holds at most ${maxToolCalls} tool calls, drops the rest with one log line, and still ends`, () => {
        const run = start(hooks);
        for (let call = 0; call < maxToolCalls + 50; call++) run.feed(toolCall(`t${call}`));
        const adds = run.events.filter((event) => event.type === "item-added");
        expect(adds).toHaveLength(maxToolCalls);
        expect(
          run.events.some((event) => "key" in event && event.key === `1/tool/t${maxToolCalls}`),
        ).toBe(false);
        expect(run.logs).toHaveLength(1);
        expect(run.drops).toEqual([]);
        run.feed(toolUpdate("t0", { status: "completed" }));
        expect(run.events.at(-1)).toEqual(changed("1/tool/t0", toolItem(other(), "done")));
        run.mapping.endTurn({ outcome: "done" });
        expect(run.events.at(-1)).toEqual({ type: "turn-ended", outcome: "done" });
        run.mapping.beginTurn();
        run.feed(toolCall("fresh"));
        expect(run.events.at(-1)).toEqual(added("2/tool/fresh", toolItem(other())));
        expect(run.logs).toHaveLength(1);
      });

      test("a call that finished frees its place among the tool calls held", () => {
        const run = start(hooks);
        for (let call = 0; call < maxToolCalls; call++) run.feed(toolCall(`t${call}`));
        run.feed(toolUpdate("t0", { status: "completed" }), toolCall("late"));
        expect(run.events.at(-1)).toEqual(added("1/tool/late", toolItem(other())));
      });
    });

    describe("the tool hook", () => {
      const hooked = other({ name: "hooked", summary: "by the hook" });

      test("a hook that returns another tool is applied, and sees the merged call and the generic tool", () => {
        const seen: [AcpToolCall, Tool][] = [];
        const tool: AcpToolHook = (call, mapped) => {
          seen.push([call, mapped]);
          return { ...hooked, output: call.text };
        };
        const run = start({ name, tool });
        run.feed(
          toolCall("t1", { kind: "execute", rawInput: { command: "ls" } }),
          toolUpdate("t1", { content: [output("out")], status: "completed" }),
        );
        expect(run.events).toEqual([
          added("1/tool/t1", toolItem(hooked)),
          changed("1/tool/t1", toolItem({ ...hooked, output: "out" } as Tool, "done")),
        ]);
        expect(seen[1]?.[0]).toMatchObject({
          title: "A tool",
          kind: "execute",
          status: "completed",
          input: { command: "ls" },
          text: "out",
        });
        expect(seen[1]?.[1]).toEqual({
          kind: "command",
          command: "ls",
          output: "out",
          outputTruncated: false,
          exitCode: null,
        });
      });

      test("a hook that returns nothing keeps the generic mapping", () => {
        const run = start({ name, tool: () => undefined });
        run.feed(toolCall("t1", { kind: "fetch", rawInput: { url: "https://example.org/" } }));
        expect(run.events).toEqual([
          added("1/tool/t1", toolItem({ kind: "fetch", url: "https://example.org/", ...noOutput })),
        ]);
      });

      test("a hook that throws leaves the generic mapping and drops once", () => {
        const run = start({
          name,
          tool: () => {
            throw new Error("broken");
          },
        });
        run.feed(toolCall("t1"));
        expect(run.events).toEqual([added("1/tool/t1", toolItem(other()))]);
        expect(run.drops).toHaveLength(1);
      });

      test("a hook's tool is fitted to the item limits", () => {
        const run = start({
          name,
          tool: () => other({ name: "n".repeat(maxOtherStringLength * 2) }),
        });
        run.feed(toolCall("t1"));
        const [event] = run.events;
        const tool = toolOf(event);
        expect(tool?.kind === "other" && tool.name).toHaveLength(maxOtherStringLength);
      });
    });
  });

  describe("keys", () => {
    test("the same tool call id and message id in two turns give different items", () => {
      const run = start(hooks);
      run.feed(message("a", "m1"), toolCall("t1", { status: "completed" }));
      run.mapping.endTurn({ outcome: "done" });
      run.mapping.beginTurn();
      run.feed(message("b", "m1"), toolCall("t1", { status: "completed" }));
      const keys = run.events.flatMap((event) => (event.type === "item-added" ? [event.key] : []));
      expect(keys).toEqual(["1/text/0", "1/tool/t1", "2/text/0", "2/tool/t1"]);
    });

    test("a tool call id that holds a slash cannot take the key of a message", () => {
      const run = start(hooks);
      run.feed(toolCall("text/0"), message("a"));
      const keys = run.events.flatMap((event) => (event.type === "item-added" ? [event.key] : []));
      expect(new Set(keys).size).toBe(2);
    });
  });

  describe("sessions", () => {
    test("an update for another session reports nothing, drops nothing and counts for nothing", () => {
      const run = start(hooks);
      run.feed(
        { ...message("sub"), sessionId: "other" },
        { ...toolCall("t1"), sessionId: "other" },
        { sessionId: "other", update: "not even an update" },
      );
      run.mapping.endTurn({ outcome: "done" });
      run.feed({ ...message("sub"), sessionId: "other" });
      run.mapping.close();
      expect(run.events).toEqual([{ type: "turn-ended", outcome: "done" }]);
      expect(run.drops).toEqual([]);
      expect(run.logs).toEqual([]);
    });

    test("nothing is shown before a session is set", () => {
      const run = start(hooks, { turn: false });
      const mapping = new AcpMapping(hooks, {
        report: (event) => run.events.push(event),
        drop: (reason) => run.drops.push(reason),
        log: (line) => run.logs.push(line),
      });
      mapping.beginTurn();
      mapping.update(message("x"));
      mapping.close();
      expect(run.events).toEqual([]);
      expect(run.logs).toEqual([]);
    });
  });

  describe("what is dropped", () => {
    test.each([
      "plan_update",
      "plan_removed",
      "available_commands_update",
      "current_mode_update",
      "config_option_update",
      "session_info_update",
      "usage_update",
      "compaction_update",
      "compaction_summary_chunk",
      "subagent_update",
      "session_message",
      "session_message_chunk",
      "user_message_chunk",
    ])("an update of the type %s reports nothing and drops nothing", (type) => {
      const run = start(hooks);
      run.feed(
        note({ sessionUpdate: type, content: textBlock("hello"), entries: [], title: "x" }),
        message("fine"),
      );
      expect(run.events).toEqual([added("1/text/0", agentItem(name, "fine", true))]);
      expect(run.drops).toEqual([]);
      expect(run.logs).toEqual([]);
    });

    test.each<[string, unknown]>([
      ["params that are not an object", "text"],
      ["params that are null", null],
      ["params that are a list", []],
      ["a missing session id", { update: { sessionUpdate: "plan" } }],
      ["a session id that is not text", { sessionId: 4, update: {} }],
      ["a missing update", { sessionId: session }],
      ["an update that is not an object", note("plan" as never)],
      ["an update with no type", note({})],
      ["an update of a type that is not known", note({ sessionUpdate: "future_update" })],
      ["a chunk with no content", note({ sessionUpdate: "agent_message_chunk" })],
      [
        "a chunk whose content is text",
        note({ sessionUpdate: "agent_message_chunk", content: "hi" }),
      ],
      [
        "a thought whose content is a list",
        note({ sessionUpdate: "agent_thought_chunk", content: [] }),
      ],
      ["a tool call with no id", note({ sessionUpdate: "tool_call", title: "x" })],
      ["a tool call whose id is empty", toolCall("")],
      ["a tool call whose id is a number", toolCall(5 as never)],
      ["a tool call whose id is over 256 characters", toolCall("i".repeat(257))],
      ["a new tool call whose title is a number", toolCall("t1", { title: 5 })],
      ["a new tool call without a title", toolCall("t1", { title: undefined })],
      ["a tool update with no id", note({ sessionUpdate: "tool_call_update", status: "failed" })],
      ["a notice with no title", note({ sessionUpdate: "notice", severity: "info" })],
      ["a notice with no severity", note({ sessionUpdate: "notice", title: "Hi" })],
      [
        "a notice whose severity is a number",
        note({ sessionUpdate: "notice", title: "Hi", severity: 1 }),
      ],
    ])("%s is dropped, reports nothing, and the turn goes on", (_label, params) => {
      const run = start(hooks);
      run.feed(params);
      expect(run.events).toEqual([]);
      expect(run.drops).toHaveLength(1);
      run.feed(message("fine"));
      expect(run.events).toEqual([added("1/text/0", agentItem(name, "fine", true))]);
    });

    test("an optional field of the wrong kind counts as absent, as in the library's schema", () => {
      const run = start(hooks);
      run.feed(
        note({ sessionUpdate: "agent_message_chunk", content: textBlock("x"), messageId: 5 }),
        toolCall("t1", { kind: 5, status: "weird", content: "x", locations: {}, name: 5 }),
        noticeUpdate("Hi", 5 as never),
      );
      expect(run.events).toEqual([
        added("1/text/0", agentItem(name, "x", true)),
        changed("1/text/0", agentItem(name, "x", false)),
        added("1/tool/t1", toolItem(other())),
        added("1/notice/0", { kind: "notice", text: "Hi" }),
      ]);
      expect(run.drops).toEqual([]);
    });

    test("tool call content that cannot be read is skipped with one drop, and the rest is used", () => {
      const run = start(hooks);
      run.feed(
        toolCall("t1", {
          kind: "execute",
          content: [
            output("kept"),
            { type: "mystery" },
            5,
            { type: "diff", path: 1, newText: "x" },
          ],
        }),
      );
      expect(run.events).toEqual([
        added(
          "1/tool/t1",
          toolItem({
            kind: "command",
            command: "A tool",
            output: "kept",
            outputTruncated: false,
            exitCode: null,
          }),
        ),
      ]);
      expect(run.drops).toHaveLength(1);
    });

    test("terminal and session content of a tool call is left out without a drop", () => {
      const run = start(hooks);
      run.feed(
        toolCall("t1", {
          kind: "execute",
          content: [
            { type: "terminal", terminalId: "x" },
            { type: "session", sessionId: "y" },
          ],
        }),
      );
      expect(run.drops).toEqual([]);
    });

    test("an update that makes the mapping throw is dropped, and never throws out", () => {
      const run = start(hooks);
      const hostile = {
        get sessionId(): string {
          throw new Error("hostile");
        },
      };
      expect(() => run.mapping.update(hostile)).not.toThrow();
      expect(run.drops).toHaveLength(1);
    });
  });

  describe("after the turn's end", () => {
    test("updates that come after the end are dropped without a trace in the items, and counted in one line", () => {
      const run = start(hooks);
      run.feed(message("a"), toolCall("t1"));
      run.mapping.endTurn({ outcome: "done" });
      const before = run.events.length;
      run.feed(message("late one"), toolUpdate("t1", { status: "completed" }), message("late two"));
      expect(run.events).toHaveLength(before);
      expect(run.logs).toEqual([]);
      run.mapping.beginTurn();
      expect(run.logs).toEqual(["3 updates came after the turn ended and were dropped"]);
      run.mapping.close();
      run.mapping.beginTurn();
      expect(run.logs).toHaveLength(1);
      expect(run.drops).toEqual([]);
    });

    test("a late change of an ended turn's tool call never enters the next turn, and a new call with its id does", () => {
      const run = start(hooks);
      run.feed(toolCall("open"), toolCall("done", { status: "completed" }));
      run.mapping.endTurn({ outcome: "done" });
      run.mapping.beginTurn();
      const before = run.events.length;
      run.feed(
        toolUpdate("open", { status: "completed" }),
        toolUpdate("done", { status: "completed" }),
      );
      expect(run.events).toHaveLength(before);
      run.feed(toolCall("open"), toolUpdate("open", { status: "completed" }));
      expect(run.events.slice(before)).toEqual([
        added("2/tool/open", toolItem(other())),
        changed("2/tool/open", toolItem(other(), "done")),
      ]);
      run.mapping.close();
      expect(run.logs).toEqual(["2 updates came after the turn ended and were dropped"]);
    });

    test("updates before the first turn are counted the same way", () => {
      const run = start(hooks, { turn: false });
      run.feed(message("early"), message("earlier"));
      expect(run.events).toEqual([]);
      run.mapping.beginTurn();
      expect(run.logs).toEqual(["2 updates came after the turn ended and were dropped"]);
    });

    test("closing logs the count that is still waiting, once", () => {
      const run = start(hooks);
      run.mapping.endTurn({ outcome: "interrupted" });
      run.feed(message("late"));
      run.mapping.close();
      run.mapping.close();
      expect(run.logs).toEqual(["1 updates came after the turn ended and were dropped"]);
    });

    test("a turn that ends reports its end only, and forgets what it held", () => {
      const run = start(hooks);
      run.feed(message("a"), toolCall("t1"), message("b"));
      run.events.length = 0;
      run.mapping.endTurn({ outcome: "failed", error: "It broke." });
      expect(run.events).toEqual([{ type: "turn-ended", outcome: "failed", error: "It broke." }]);
      run.mapping.beginTurn();
      run.feed(toolCall("t1"));
      expect(run.events.at(-1)).toEqual(added("2/tool/t1", toolItem(other())));
    });

    test("ending a turn that is not running reports nothing", () => {
      const run = start(hooks, { turn: false });
      run.mapping.endTurn({ outcome: "done" });
      run.mapping.beginTurn();
      run.mapping.endTurn({ outcome: "done" });
      run.mapping.endTurn({ outcome: "done" });
      expect(run.events).toEqual([{ type: "turn-ended", outcome: "done" }]);
    });
  });

  describe("notices", () => {
    test("a notice update gives its title, then its description on a new line", () => {
      const run = start(hooks);
      run.feed(noticeUpdate("Title", "More"), noticeUpdate("Only a title"), noticeUpdate("Hi", ""));
      expect(run.events).toEqual([
        added("1/notice/0", { kind: "notice", text: "Title\nMore" }),
        added("1/notice/1", { kind: "notice", text: "Only a title" }),
        added("1/notice/2", { kind: "notice", text: "Hi" }),
      ]);
    });

    test("a notice is cut to the protocol's limit", () => {
      const run = start(hooks);
      run.feed(noticeUpdate("t".repeat(10), "d".repeat(maxNoticeLength * 2)));
      const [event] = run.events;
      const text = noticeText(event);
      expect(Array.from(text)).toHaveLength(maxNoticeLength);
      expect(text.endsWith("…")).toBe(true);
    });

    test("a notice with no text is dropped", () => {
      const run = start(hooks);
      run.feed(noticeUpdate(""));
      expect(run.events).toEqual([]);
      expect(run.drops).toHaveLength(1);
    });

    test("a notice from the adapter is added like a notice update and ends the message", () => {
      const run = start(hooks);
      run.feed(message("a"));
      run.mapping.notice("Please look at this.");
      run.feed(message("b"));
      expect(run.events).toEqual([
        added("1/text/0", agentItem(name, "a", true)),
        changed("1/text/0", agentItem(name, "a", false)),
        added("1/notice/0", { kind: "notice", text: "Please look at this." }),
        added("1/text/1", agentItem(name, "b", true)),
      ]);
    });

    test("a notice from the adapter while no turn runs is not added", () => {
      const run = start(hooks, { turn: false });
      run.mapping.notice("Nobody is listening.");
      expect(run.events).toEqual([]);
    });
  });

  describe("the open message", () => {
    const chunkOf = (size: number, fill: string) => fill.repeat(size);

    test("a message of exactly the limit is finished with its whole text when the next item starts", () => {
      const run = start(hooks);
      const first = chunkOf(maxTextUnitsPerItem - 10, "a");
      run.feed(message(first, "m"), message("0123456789", "m"), toolCall("t1"));
      const change = run.events.find((event) => event.type === "item-changed");
      expect(change).toEqual(changed("1/text/0", agentItem(name, `${first}0123456789`, false)));
    });

    test.each([
      [
        "in small chunks",
        (text: string) => [text.slice(0, -2), text.slice(-2, -1), text.slice(-1)],
      ],
      ["in one chunk", (text: string) => [text]],
    ])("a message over the limit %s goes on in a new item, and both are finished", (_how, cut) => {
      const run = start(hooks);
      const whole = `${chunkOf(maxTextUnitsPerItem - 1, "a")}bc`;
      for (const chunk of cut(whole)) run.feed(message(chunk, "m"));
      run.feed(toolCall("t1"));
      expect(run.events.filter((event) => event.type === "item-changed")).toEqual([
        changed("1/text/0", agentItem(name, whole.slice(0, -1), false)),
        changed("1/text/1", agentItem(name, "c", false)),
      ]);
      expect(run.events.at(-1)).toEqual(added("1/tool/t1", toolItem(other())));
    });

    test("a message over the limit is never cut inside a surrogate pair", () => {
      const run = start(hooks);
      const first = chunkOf(maxTextUnitsPerItem - 1, "a");
      run.feed(message(`${first}\u{1f988}!`), toolCall("t1"));
      expect(run.events.filter((event) => event.type === "item-changed")).toEqual([
        changed("1/text/0", agentItem(name, first, false)),
        changed("1/text/1", agentItem(name, "\u{1f988}!", false)),
      ]);
    });

    test("two long message ids that differ only at their end are two messages", () => {
      const run = start(hooks);
      const long = "m".repeat(300);
      run.feed(message("a", `${long}1`), message("b", `${long}1`), message("c", `${long}2`));
      expect(run.events).toEqual([
        added("1/text/0", agentItem(name, "a", true)),
        appended("1/text/0", "b"),
        changed("1/text/0", agentItem(name, "ab", false)),
        added("1/text/1", agentItem(name, "c", true)),
      ]);
    });
  });

  describe("how a prompt's answer ends the turn", () => {
    const answer = (stopReason: unknown, log: (line: string) => void = () => {}) =>
      promptAnswerEnd(name, { stopReason }, log);

    test.each<[string, ReportedTurnEnd]>([
      ["end_turn", { outcome: "done" }],
      ["cancelled", { outcome: "interrupted" }],
      ["max_tokens", { outcome: "failed", error: acpTexts.maxTokens(name) }],
      ["max_turn_requests", { outcome: "failed", error: acpTexts.maxTurnRequests(name) }],
      ["refusal", { outcome: "failed", error: acpTexts.refusal(name) }],
    ])("the stop reason %s", (reason, end) => {
      const logs: string[] = [];
      expect(answer(reason, (line) => logs.push(line))).toEqual(end);
      expect(logs).toEqual([]);
    });

    test("a stop reason that is not known fails the turn and logs it, quoted and cut to 64 characters", () => {
      const logs: string[] = [];
      const end = answer(`odd"${"x".repeat(100)}`, (line) => logs.push(line));
      expect(end).toEqual({ outcome: "failed", error: acpTexts.unknownStopReason(name) });
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain('"odd\\"');
      expect(logs[0]).toMatch(/"\.\.\.$/);
      expect(logs[0]!.length).toBeLessThan(160);
    });

    test.each([[7], [null], [{ big: "x".repeat(1000) }], [undefined]])(
      "a stop reason that is not text, %j, is logged as its kind of value",
      (value) => {
        const logs: string[] = [];
        expect(answer(value, (line) => logs.push(line)).outcome).toBe("failed");
        expect(logs).toHaveLength(1);
        expect(logs[0]!.length).toBeLessThan(160);
      },
    );

    test("an error answer fails the turn with the agent's message, cut to 2,000 characters", () => {
      const short = promptAnswerEnd(
        name,
        { error: { code: -32603, message: "It broke." } },
        () => {},
      );
      expect(short).toEqual({ outcome: "failed", error: "It broke." });
      const long = promptAnswerEnd(
        name,
        { error: { code: -32603, message: "m".repeat(5000) } },
        () => {},
      );
      expect(long.outcome === "failed" && Array.from(long.error)).toHaveLength(2000);
    });

    test("the authentication error fails the turn with the signed-out text and never the agent's", () => {
      const end = promptAnswerEnd(
        name,
        { error: { code: -32000, message: "token abc123 expired" } },
        () => {},
      );
      expect(end).toEqual({ outcome: "failed", error: acpTexts.signedOutTurn(name) });
    });
  });
});

describe("the generic files", () => {
  const generic = [
    "acp.ts",
    "acp-mapping.ts",
    "acp-diff.ts",
    "acp-stream.ts",
    "acp-texts.ts",
    "acp-hooks.ts",
    "acp-answers.ts",
    "acp-updates.ts",
  ];

  test.each(generic)("%s names neither hook set's id, name nor program", (file) => {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    for (const [, hooks] of hookSets) {
      for (const word of [hooks.id, hooks.name, hooks.program.file]) {
        expect(source.includes(word), `${file} holds ${word}`).toBe(false);
      }
    }
  });
});

describe.each(hookSets)("what the mapping remembers with the %s hook set", (_label, hooks) => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const heapUsed = () => {
    collect();
    collect();
    const { heapUsed, external } = process.memoryUsage();
    return heapUsed + external;
  };
  const silent = {
    report: () => {},
    drop: () => {},
    log: () => {},
  };

  test("1,001 tool calls that never end, each with 4 MiB of input, keep its memory under 64 MiB, and the 1,001st is not reported", () => {
    // V8 keeps a text that holds "…" in two bytes a character.
    const bound = 64 * 1024 * 1024;
    const reported = new Set<string>();
    const mapping = new AcpMapping(hooks, {
      ...silent,
      report: (event) => {
        if (event.type === "item-added") reported.add(event.key);
      },
    });
    mapping.setSession(session);
    mapping.beginTurn();
    const warm = Buffer.alloc(1024, "w").toString();
    mapping.update(toolCall("warm", { rawInput: { data: warm } }));
    mapping.endTurn({ outcome: "done" });
    mapping.beginTurn();
    const before = heapUsed();
    const large = Buffer.alloc(4 * 1024 * 1024, "d").toString();
    for (let call = 0; call <= maxToolCalls; call++) {
      mapping.update(toolCall(`t${call}`, { kind: "execute", rawInput: { data: large, call } }));
      if (call % 100 === 99 && heapUsed() - before > bound) break;
    }
    expect(heapUsed() - before).toBeLessThan(bound);
    expect([...reported].filter((key) => key.startsWith("2/"))).toHaveLength(maxToolCalls);
    expect(reported.has(`2/tool/t${maxToolCalls}`)).toBe(false);
    expect(reported.has(`2/tool/t${maxToolCalls - 1}`)).toBe(true);
  }, 120_000);

  const filled = (lines: number) => Array.from({ length: lines }, () => "a".repeat(200)).join("\n");

  test("one call with four diffs of 900 KiB is kept within the size of one item, like what is shown of it", () => {
    let kept: AcpToolCall | undefined;
    let shown: Tool | null = null;
    const mapping = new AcpMapping(
      { name: hooks.name, tool: (call) => void (kept = call) },
      { ...silent, report: (event) => (shown = toolOf(event)) },
    );
    mapping.setSession(session);
    mapping.beginTurn();
    const content = ["a", "b", "c", "d"].map((path) => diff(path, null, filled(4500)));
    mapping.update(toolCall("t1", { kind: "edit", content }));
    expect(kept?.changes).toHaveLength(4);
    expect(JSON.stringify(kept?.changes).length).toBeLessThanOrEqual(maxItemBytes);
    expect(shown).toMatchObject({ kind: "edit", changes: kept?.changes, changesOmitted: 0 });
  });

  test("all open calls together keep at most 16 Mi characters, and a call past them keeps the end of its output and says so", () => {
    const mebi = 1024 * 1024;
    const kept = new Map<string, AcpToolCall>();
    let shown: Tool | null = null;
    const mapping = new AcpMapping(
      { name: hooks.name, tool: (call) => void kept.set(call.title, call) },
      { ...silent, report: (event) => (shown = toolOf(event)) },
    );
    mapping.setSession(session);
    mapping.beginTurn();
    const long = `${"A".repeat(2 * mebi)}THE END`;
    for (let call = 0; call < 40; call++) {
      mapping.update(
        toolCall(`t${call}`, {
          title: `call ${call}`,
          kind: "execute",
          content: [output(long), diff("a", null, filled(4500))],
          rawOutput: long,
        }),
      );
      expect(shown).toMatchObject({ kind: "command", outputTruncated: true });
      expect((shown as { output?: string } | null)?.output?.endsWith("THE END")).toBe(true);
    }
    const size = [...kept.values()].reduce((sum, call) => sum + JSON.stringify(call).length, 0);
    expect(size).toBeLessThan(16 * mebi);
  });

  test.each([
    ["text", (long: string) => ({ content: [output(long)] })],
    ["raw output", (long: string) => ({ rawOutput: long })],
  ])("%s within one item's size that is cut to the room left says so", (_kind, fields) => {
    const flags: boolean[] = [];
    const mapping = new AcpMapping(hooks, {
      ...silent,
      report: (event) => {
        const tool = toolOf(event);
        if (tool?.kind === "other") flags.push(tool.outputTruncated);
      },
    });
    mapping.setSession(session);
    mapping.beginTurn();
    const open = (calls: number) => {
      for (let call = 0; call < calls; call++) {
        mapping.update(toolCall(`t${call}`, fields("o".repeat(600 * 1024))));
      }
    };
    open(40);
    expect(flags[0]).toBe(false);
    expect(flags.at(-1)).toBe(true);
    mapping.endTurn({ outcome: "done" });
    mapping.beginTurn();
    open(1);
    expect(flags.at(-1)).toBe(false);
  });

  test("a call that ends gives back its place in what the open calls keep", () => {
    const seen: number[] = [];
    const mapping = new AcpMapping(
      { name: hooks.name, tool: (call) => void seen.push(call.text?.length ?? 0) },
      silent,
    );
    mapping.setSession(session);
    mapping.beginTurn();
    const long = "A".repeat(maxItemBytes);
    for (let call = 0; call < 40; call++) {
      mapping.update(toolCall(`t${call}`, { kind: "execute", content: [output(long)] }));
      mapping.update(toolUpdate(`t${call}`, { status: "completed" }));
    }
    expect(new Set(seen)).toEqual(new Set([maxContentBytes]));
  });

  test("20 tool calls with output of 8 MiB keep its memory under 40 MiB, because the kept end is a copy", () => {
    const bound = 40 * 1024 * 1024;
    const mapping = new AcpMapping(hooks, silent);
    mapping.setSession(session);
    mapping.beginTurn();
    mapping.update(toolCall("warm", { content: [output("warm")] }));
    const before = heapUsed();
    for (let call = 0; call < 20; call++) {
      const long = Buffer.alloc(8 * 1024 * 1024, String(call % 10)).toString();
      mapping.update(toolCall(`t${call}`, { kind: "execute", content: [output(long)] }));
    }
    expect(heapUsed() - before).toBeLessThan(bound);
  }, 60_000);

  test("a message of 64 MiB in chunks of 1 MiB keeps its memory under 8 MiB, loses nothing, and goes on in items of 512 Ki characters", () => {
    const bound = 8 * 1024 * 1024;
    const mebi = 1024 * 1024;
    let units = 0;
    const finished = new Set<number>();
    const mapping = new AcpMapping(hooks, {
      ...silent,
      report: (event) => {
        if (event.type === "text-appended") units += event.text.length;
        if (event.type === "item-added") units += String(event.content.text).length;
        if (event.type === "item-changed") finished.add(String(event.content.text).length);
      },
    });
    mapping.setSession(session);
    mapping.beginTurn();
    mapping.update(message("a"));
    const before = heapUsed();
    const send = (size: number, fill: string) =>
      mapping.update(message(Buffer.alloc(size, fill).toString()));
    for (let chunk = 0; chunk < 64; chunk++) send(mebi, String(chunk % 10));
    expect(heapUsed() - before).toBeLessThan(bound);
    expect(units).toBe(64 * mebi + 1);
    expect([...finished]).toEqual([mebi / 2]);
    send(16 * mebi + 1000, "z");
    // V8 keeps the last text a regular expression was run on.
    /x/u.test("x");
    expect(heapUsed() - before).toBeLessThan(bound);
  }, 60_000);
});

describe("the plan", () => {
  const entry = (content: string, status: string) => ({ content, priority: "medium", status });

  test("each plan update reports the whole plan in the common form", () => {
    const run = start(acpTest);
    run.feed(
      note({
        sessionUpdate: "plan",
        entries: [entry("Read the code", "in_progress"), entry("Fix the bug", "pending")],
      }),
      note({
        sessionUpdate: "plan",
        entries: [entry("Read the code", "completed"), entry("Fix the bug", "in_progress")],
      }),
    );
    expect(run.events).toEqual([
      {
        type: "plan",
        steps: [
          { text: "Read the code", state: "doing" },
          { text: "Fix the bug", state: "todo" },
        ],
      },
      {
        type: "plan",
        steps: [
          { text: "Read the code", state: "done" },
          { text: "Fix the bug", state: "doing" },
        ],
      },
    ]);
    expect(run.drops).toEqual([]);
  });

  test("a plan with a step it cannot read is dropped", () => {
    const run = start(acpTest);
    run.feed(note({ sessionUpdate: "plan", entries: [entry("Read", "blocked")] }));
    expect(run.events).toEqual([]);
    expect(run.drops).toEqual(["a plan that cannot be read"]);
  });
});

describe("prompt suggestions", () => {
  const suggestions = (...prompts: unknown[]) =>
    note({
      sessionUpdate: "prompt_suggestions_update",
      suggestions: prompts.map((prompt) => ({ prompt })),
    });
  const suggested = (text: string) => ({ type: "prompt-suggestion", text });

  test("the first suggestion made only of text is reported, its blocks joined", () => {
    const run = start(acpTest);
    run.feed(
      suggestions(
        [textBlock("Open "), { type: "resource_link", name: "a.ts", uri: "file:///a.ts" }],
        [],
        [textBlock("Run the "), textBlock("tests")],
        [textBlock("Ship it")],
      ),
    );
    expect(run.events).toEqual([suggested("Run the tests")]);
    expect(run.drops).toEqual([]);
  });

  test("an update with no text-only suggestion, or an empty list, withdraws the suggestion", () => {
    const run = start(acpTest);
    run.feed(
      suggestions([{ type: "image", data: "AA==", mimeType: "image/png" }]),
      note({ sessionUpdate: "prompt_suggestions_update", suggestions: [] }),
    );
    expect(run.events).toEqual([suggested(""), suggested("")]);
  });

  test("an update after the turn's end is still reported, since suggestions come between turns", () => {
    const run = start(acpTest);
    run.mapping.endTurn({ outcome: "done" });
    run.feed(suggestions([textBlock("Run the tests")]));
    expect(run.events.at(-1)).toEqual(suggested("Run the tests"));
    run.mapping.beginTurn();
    expect(run.logs).toEqual([]);
  });

  test("an update without a list is dropped", () => {
    const run = start(acpTest);
    run.feed(note({ sessionUpdate: "prompt_suggestions_update", suggestions: "Run it" }));
    expect(run.events).toEqual([]);
    expect(run.drops).toEqual(["prompt suggestions that are not a list"]);
  });
});
