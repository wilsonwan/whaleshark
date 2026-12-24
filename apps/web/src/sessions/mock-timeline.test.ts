import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { session, T0 } from "../test/sessions";
import { itemListener } from "../test/timeline";
import {
  toolStatuses,
  type CommandTool,
  type TimelineItem,
  type ToolCall,
  type ToolKind,
} from "../timeline/model";
import { createMockSource, olderPageDelay, type ItemDraft, type Script } from "./mock";
import { sampleSet } from "./sample";
import { scriptedSessions } from "./sample-timelines";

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

describe("the default sample set", () => {
  const sample = sampleSet(T0);
  const source = () => createMockSource(sample);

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
      for (let index = 2; index < replies.length - 1; index++) {
        const grown =
          (replies[index] as { text: string }).text.length -
          (replies[index - 1] as { text: string }).text.length;
        expect(grown).toBeLessThan(40);
      }
    }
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

    test("cover every tool kind and every status", () => {
      expect(new Set(tools.map((tool) => tool.kind))).toEqual(new Set(toolKinds));
      expect(new Set(calls.map((call) => call.status))).toEqual(new Set(toolStatuses));
    });
  });
});
