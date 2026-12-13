import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { parseMarkdown, type Block } from "../markdown/parse";
import { session, T0 } from "../test/sessions";
import { itemListener } from "../test/timeline";
import { bundledLanguages } from "shiki/langs";
import { languageForPath } from "../diff/language";
import { diffLength } from "../diff/model";
import {
  toolStatuses,
  type CommandTool,
  type TimelineItem,
  type ToolCall,
  type ToolKind,
} from "../timeline/model";
import { createMockSource, olderPageDelay, type ItemDraft, type Script } from "./mock";
import { hiddenRanges } from "../ui/Revealed";
import { sampleSet } from "./sample";
import { longSession, markdownSession, scriptedSessions } from "./sample-timelines";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: T0 });
});
afterEach(() => {
  vi.useRealTimers();
});

const user = (id: string, text = id): ItemDraft => ({ id, kind: "user", text, time: T0 });

function withItems(count: number) {
  const source = createMockSource({
    projects: [],
    sessions: [session("a")],
    timelines: { a: Array.from({ length: count }, (_, index) => user(`u${index + 1}`)) },
  });
  return source;
}

describe("the mock source's timelines", () => {
  test("the first page is the newest 50 items, oldest first, and resolves at once", async () => {
    const source = withItems(120);
    let page: Awaited<ReturnType<typeof source.fetchTimeline>> | undefined;
    void source.fetchTimeline("a").then((result) => (page = result));
    await Promise.resolve();
    expect(page?.items.map((item) => item.seq)).toEqual(
      Array.from({ length: 50 }, (_, index) => 71 + index),
    );
    expect(page?.hasOlder).toBe(true);
  });

  test("a page before a seq holds the items before it, after 300ms", async () => {
    const source = withItems(120);
    const resolved = vi.fn();
    void source.fetchTimeline("a", 71).then(resolved);
    await vi.advanceTimersByTimeAsync(olderPageDelay - 1);
    expect(resolved).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const page = resolved.mock.calls[0]![0];
    expect(page.items.map((item: TimelineItem) => item.seq)).toEqual(
      Array.from({ length: 50 }, (_, index) => 21 + index),
    );
    expect(page.hasOlder).toBe(true);
    const last = source.fetchTimeline("a", 21);
    await vi.advanceTimersByTimeAsync(olderPageDelay);
    expect(await last).toMatchObject({ hasOlder: false });
    expect((await last).items).toHaveLength(20);
  });

  test("a timeline with no items, and a session with none, give an empty page", async () => {
    expect(await withItems(0).fetchTimeline("a")).toEqual({ items: [], hasOlder: false });
    expect(await withItems(3).fetchTimeline("missing")).toEqual({ items: [], hasOlder: false });
  });

  test("every version gets the session's next sequence number, and the stream delivers it", async () => {
    const source = withItems(2);
    const streamed: TimelineItem[] = [];
    source.subscribeTimeline(
      "a",
      itemListener((item) => streamed.push(item)),
    );
    const draft = {
      id: "a1",
      kind: "agent",
      author: "Codex",
      model: null,
      streaming: true,
      time: T0 + 1000,
    } as const;
    source.write("a", { ...draft, text: "He" });
    source.write("a", { ...draft, text: "Hello", time: T0 + 5000 });
    source.write("a", user("u3"));
    expect(streamed.map((item) => [item.id, item.seq, item.rev])).toEqual([
      ["a1", 3, 3],
      ["a1", 3, 4],
      ["u3", 5, 5],
    ]);
    // A new version keeps the item's place and the time it was added.
    expect(streamed[1]).toMatchObject({ text: "Hello", time: T0 + 1000 });
    const page = await source.fetchTimeline("a");
    expect(page.items.map((item) => [item.id, item.rev])).toEqual([
      ["u1", 1],
      ["u2", 2],
      ["a1", 4],
      ["u3", 5],
    ]);
  });

  test("the stream delivers only the subscribed session's versions, until unsubscribed", () => {
    const source = createMockSource({ projects: [], sessions: [session("a"), session("b")] });
    const streamed = vi.fn();
    const unsubscribe = source.subscribeTimeline("a", itemListener(streamed));
    source.write("b", user("u1"));
    expect(streamed).not.toHaveBeenCalled();
    source.write("a", user("u1"));
    expect(streamed).toHaveBeenCalledOnce();
    unsubscribe();
    source.write("a", user("u2"));
    expect(streamed).toHaveBeenCalledOnce();
  });

  test("a script plays its steps with timers and ends with the session done", async () => {
    const script: Script = {
      session: "a",
      steps: [
        {
          delay: 100,
          add: { id: "a1", kind: "agent", author: "Codex", model: null, text: "", streaming: true },
        },
        { delay: 50, append: { id: "a1", text: "Hello" } },
        { delay: 50, append: { id: "a1", text: " there" } },
        { delay: 50, finish: "a1" },
        { delay: 0, state: "done" },
      ],
    };
    const source = createMockSource({
      projects: [],
      sessions: [session("a", { state: "working" })],
      scripts: [script],
    });
    const streamed: TimelineItem[] = [];
    source.subscribeTimeline(
      "a",
      itemListener((item) => streamed.push(item)),
    );
    await vi.advanceTimersByTimeAsync(99);
    expect(streamed).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(streamed).toEqual([
      expect.objectContaining({ text: "", streaming: true, time: T0 + 100 }),
    ]);
    await vi.advanceTimersByTimeAsync(100);
    expect(streamed.at(-1)).toMatchObject({ text: "Hello there", streaming: true });
    expect(source.getState()!.sessions[0]!.state).toBe("working");
    await vi.advanceTimersByTimeAsync(50);
    expect(streamed.at(-1)).toMatchObject({ text: "Hello there", streaming: false, rev: 4 });
    // A step with no delay runs on the next turn of the timers.
    await vi.advanceTimersByTimeAsync(1);
    expect(source.getState()!.sessions[0]!.state).toBe("done");
  });

  test("a script that is stopped plays no more steps", async () => {
    const source = createMockSource({ projects: [], sessions: [session("a")] });
    const stop = source.play({
      session: "a",
      steps: [
        { delay: 10, add: user("u1") },
        { delay: 10, add: user("u2") },
      ],
    });
    await vi.advanceTimersByTimeAsync(10);
    stop();
    await vi.advanceTimersByTimeAsync(100);
    expect((await source.fetchTimeline("a")).items.map((item) => item.id)).toEqual(["u1"]);
  });
});

const toolKinds: ToolKind[] = ["command", "edit", "read", "search", "fetch", "other"];

/** Every block in a tree, depth first. */
function allBlocks(blocks: readonly Block[]): Block[] {
  return blocks.flatMap((block) => [
    block,
    ...(block.type === "blockquote"
      ? allBlocks(block.children)
      : block.type === "list"
        ? block.items.flatMap((item) => allBlocks(item.children))
        : []),
  ]);
}

describe("the default sample set", () => {
  const sample = sampleSet(T0);
  const source = () => createMockSource(sample);
  const timeline = (id: string) => sample.timelines?.[id] ?? [];

  test("holds thinking that streams and thinking that finished, and an item only a newer app shows", () => {
    const items = Object.values(sample.timelines ?? {}).flat();
    const thinking = items.flatMap((item) => (item.kind === "thinking" ? [item] : []));
    expect(thinking.some((item) => item.streaming)).toBe(true);
    expect(thinking.some((item) => !item.streaming && item.text.length > 0)).toBe(true);
    expect(items.some((item) => item.kind === "unknown")).toBe(true);
  });

  test("never reloads a timeline", async () => {
    const mock = source();
    const reload = vi.fn();
    for (const entry of sample.sessions) {
      mock.subscribeTimeline(entry.id, { item: () => {}, reload });
    }
    await vi.runAllTimersAsync();
    expect(reload).not.toHaveBeenCalled();
  });

  test("every session has a timeline, and at least one has no items", () => {
    for (const entry of sample.sessions) expect(sample.timelines).toHaveProperty([entry.id]);
    expect(sample.sessions.some((entry) => timeline(entry.id).length === 0)).toBe(true);
  });

  test("one session shows every Markdown element and the code blocks the issue lists", () => {
    const blocks = allBlocks(
      timeline(markdownSession).flatMap((item) => ("text" in item ? parseMarkdown(item.text) : [])),
    );
    const types = new Set(blocks.map((block) => block.type));
    for (const type of ["paragraph", "heading", "list", "blockquote", "table", "rule", "code"]) {
      expect(types).toContain(type);
    }
    const headings = new Set(
      blocks.flatMap((block) => (block.type === "heading" ? [block.level] : [])),
    );
    expect([...headings].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
    const lists = blocks.filter((block) => block.type === "list");
    expect(lists.some((list) => list.ordered)).toBe(true);
    expect(lists.some((list) => list.items.some((item) => item.checked !== null))).toBe(true);
    const code = blocks.flatMap((block) => (block.type === "code" ? [block.lang] : []));
    const known = code.filter(
      (lang) => lang && ["ts", "python", "rust", "go", "json", "sh"].includes(lang),
    );
    expect(new Set(known).size).toBeGreaterThanOrEqual(5);
    expect(code).toContain(null);
    expect(code).toContain("zorblang");
    const text = timeline(markdownSession)
      .map((item) => ("text" in item ? item.text : ""))
      .join("\n");
    for (const piece of [
      "*jittered*",
      "**stale listeners**",
      "~~gone~~",
      "`reconnect()`",
      "\\\n",
      "](https://",
      "<https://",
      "www.",
      "@example.com",
      "![",
      "<script>",
      "javascript:",
    ]) {
      expect(text).toContain(piece);
    }
  });

  test(`one session has 2,000 items`, () => {
    expect(timeline(longSession)).toHaveLength(2000);
  });

  test("there is a session for each turn end outcome", () => {
    const outcomes = Object.values(sample.timelines ?? {}).flatMap((items) =>
      items.flatMap((item) => (item.kind === "turn-end" ? [item.outcome] : [])),
    );
    expect(new Set(outcomes)).toEqual(new Set(["stopped", "interrupted", "failed"]));
  });

  test("it has the messages that test the column's width", () => {
    const items = Object.values(sample.timelines ?? {}).flat();
    const texts = items.flatMap((item) => ("text" in item ? [item.text] : []));
    expect(items.some((item) => item.kind === "user" && item.text.split("\n").length >= 3)).toBe(
      true,
    );
    expect(texts.some((text) => /\S{200,}/.test(text))).toBe(true);
    const blocks = texts.flatMap((text) => allBlocks(parseMarkdown(text)));
    expect(blocks.some((block) => block.type === "table" && block.head.length >= 8)).toBe(true);
    expect(
      blocks.some(
        (block) =>
          block.type === "code" && block.text.split("\n").some((line) => line.length > 120),
      ),
    ).toBe(true);
  });

  test("agent messages come from at least two authors, with and without a model label", () => {
    const agents = Object.values(sample.timelines ?? {})
      .flat()
      .flatMap((item) => (item.kind === "agent" ? [item] : []));
    expect(new Set(agents.map((item) => item.author)).size).toBeGreaterThanOrEqual(2);
    expect(agents.some((item) => item.model !== null)).toBe(true);
    expect(agents.some((item) => item.model === null)).toBe(true);
  });

  test("times are relative to the moment the app starts", () => {
    const later = sampleSet(T0 + 1000);
    expect(later.timelines?.s01?.[0]?.time).toBe((sample.timelines?.s01?.[0]?.time ?? 0) + 1000);
  });

  test("each working session without a hold runs a command and an edit, streams a reply with a code block, then is done", async () => {
    const mock = source();
    const working = sample.sessions
      .filter((entry) => entry.state === "working" && !entry.hold)
      .map((entry) => entry.id);
    expect(working).toEqual([...scriptedSessions]);
    expect(
      sample.sessions.filter((entry) => entry.state === "working" && entry.hold),
    ).toMatchObject([{ id: "s11", parent: "s05", hold: { reason: "Waiting for the builds" } }]);
    const streamed = new Map<string, TimelineItem[]>();
    for (const id of working) {
      streamed.set(id, []);
      mock.subscribeTimeline(
        id,
        itemListener((item) => streamed.get(id)!.push(item)),
      );
    }
    await vi.advanceTimersByTimeAsync(13_000);
    for (const id of working) {
      expect(mock.getState()!.sessions.find((entry) => entry.id === id)!.state).toBe("working");
    }
    await vi.advanceTimersByTimeAsync(5_000);
    for (const id of working) {
      const versions = streamed.get(id)!;
      expect(mock.getState()!.sessions.find((entry) => entry.id === id)!.state).toBe("done");

      // The command runs for about three seconds while its output grows line by line.
      const command = versions.filter(
        (item): item is ToolCall => item.kind === "tool" && item.tool.kind === "command",
      );
      expect(command[0]).toMatchObject({ status: "running", duration: null });
      const outputs = command.map((item) => (item.tool as CommandTool).output ?? "");
      for (let index = 1; index < outputs.length - 1; index++) {
        expect(outputs[index]!.startsWith(outputs[index - 1]!)).toBe(true);
        expect(outputs[index]!.split("\n").length).toBe(outputs[index - 1]!.split("\n").length + 1);
      }
      expect(outputs.length).toBeGreaterThan(20);
      const ran = command.at(-1)!;
      expect(ran).toMatchObject({ status: "done", tool: { exitCode: 0 } });
      expect(ran.duration).toBeGreaterThanOrEqual(2_800);
      expect(ran.duration).toBeLessThanOrEqual(3_200);

      // The edit appears as running and then becomes done.
      const edit = versions.filter(
        (item): item is ToolCall => item.kind === "tool" && item.tool.kind === "edit",
      );
      expect(edit.map((item) => item.status)).toEqual(["running", "done"]);
      expect(edit[1]!.duration).toBeGreaterThan(0);

      const replies = versions.filter((item) => item.kind === "agent");
      expect(replies.length).toBeGreaterThan(150);
      const last = versions.at(-1)!;
      expect(last).toMatchObject({ kind: "agent", streaming: false });
      expect(last.kind === "agent" && last.text).toContain("```");
      // Each version adds a few words.
      for (let index = 2; index < replies.length - 1; index++) {
        const grown =
          (replies[index] as { text: string }).text.length -
          (replies[index - 1] as { text: string }).text.length;
        expect(grown).toBeLessThan(40);
      }
    }
    // The read the second session started with, running, is done.
    expect(streamed.get("s08")!.find((item) => item.id === "r1")).toMatchObject({
      status: "done",
      duration: 1800,
    });
  });

  describe("tool calls", () => {
    const calls = Object.values(sample.timelines ?? {})
      .flat()
      .flatMap((item) => (item.kind === "tool" ? [item] : []));
    const tools = calls.map((call) => call.tool);
    const changes = tools.flatMap((tool) => (tool.kind === "edit" ? tool.changes : []));
    const edits = tools.flatMap((tool) => (tool.kind === "edit" ? [tool] : []));
    const commands = tools.flatMap((tool) => (tool.kind === "command" ? [tool] : []));

    test("cover every tool kind and every status", () => {
      expect(new Set(tools.map((tool) => tool.kind))).toEqual(new Set(toolKinds));
      expect(new Set(calls.map((call) => call.status))).toEqual(new Set(toolStatuses));
    });

    test("include the commands the issue lists", () => {
      expect(commands.some((tool) => (tool.output ?? "").split("\n").length > 2000)).toBe(true);
      expect(commands.some((tool) => (tool.output ?? "").includes("\u001b["))).toBe(true);
      expect(
        calls.some(
          (call) =>
            call.status === "failed" &&
            call.tool.kind === "command" &&
            call.tool.exitCode !== null &&
            call.tool.exitCode !== 0,
        ),
      ).toBe(true);
    });

    test("include a read with a line range, a search with no results and another tool with input and output", () => {
      expect(tools.some((tool) => tool.kind === "read" && tool.lines !== null)).toBe(true);
      expect(tools.some((tool) => tool.kind === "search" && tool.results === 0)).toBe(true);
      expect(
        tools.some((tool) => tool.kind === "other" && tool.input !== null && tool.output !== null),
      ).toBe(true);
    });

    test("include an edit of several files, with an added, a deleted, a renamed and a binary file", () => {
      expect(
        edits.some((tool) => {
          const kinds = new Set(tool.changes.map((change) => change.change));
          return (
            tool.changes.length > 1 &&
            ["added", "modified", "deleted", "renamed"].every((kind) => kinds.has(kind as never)) &&
            tool.changes.some((change) => change.binary)
          );
        }),
      ).toBe(true);
    });

    test("include edits of more than 20 and more than 2,000 lines, and one in an unknown language", async () => {
      const lengths = changes.map((change) => diffLength(change.hunks ?? []));
      expect(lengths.some((length) => length > 20 && length <= 2000)).toBe(true);
      expect(lengths.some((length) => length > 2000)).toBe(true);
      const unknown = changes.filter((change) => {
        const lang = languageForPath(change.path);
        return (
          !change.binary &&
          change.hunks.length > 0 &&
          lang !== null &&
          !Object.hasOwn(bundledLanguages, lang)
        );
      });
      expect(unknown.length).toBeGreaterThan(0);
    });

    test("hold output and diffs the server cut to fit", () => {
      expect(
        tools.some((tool) => tool.kind !== "edit" && tool.kind !== "read" && tool.outputTruncated),
      ).toBe(true);
      expect(changes.some((change) => (change.linesOmitted ?? 0) > 0)).toBe(true);
      expect(edits.some((edit) => (edit.changesOmitted ?? 0) > 0)).toBe(true);
    });

    test("hold every hidden character on their lines and in their diff lines", () => {
      const lineTexts = tools.flatMap((tool) => {
        switch (tool.kind) {
          case "command":
            return [tool.command, tool.output ?? ""];
          case "read":
            return [tool.path];
          case "search":
            return [tool.query, tool.path ?? "", tool.output ?? ""];
          case "fetch":
            return [tool.url, tool.output ?? ""];
          case "other":
            return [tool.name, tool.summary ?? "", tool.input ?? "", tool.output ?? ""];
          case "edit":
            return [];
        }
      });
      const diffTexts = changes.flatMap((change) =>
        (change.hunks ?? []).flatMap((part) => part.lines.map((line) => line.text)),
      );
      for (const [low, high] of hiddenRanges) {
        for (let code = low; code <= high; code++) {
          const character = String.fromCharCode(code);
          expect([code, lineTexts.some((text) => text.includes(character))]).toEqual([code, true]);
          expect([code, diffTexts.some((text) => text.includes(character))]).toEqual([code, true]);
        }
      }
      const subjects = [
        ...commands.map((tool) => tool.command),
        ...tools.flatMap((tool) => (tool.kind === "read" ? [tool.path] : [])),
      ];
      expect(subjects.some((text) => text.includes(String.fromCharCode(0x202e)))).toBe(true);
    });

    test("the long session includes tool calls among its 2,000 items", () => {
      const long = timeline(longSession);
      expect(long).toHaveLength(2000);
      expect(long.filter((item) => item.kind === "tool").length).toBeGreaterThan(100);
    });
  });
});
