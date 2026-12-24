import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { Answer } from "../requests/model";
import { minute, needing, project, session, T0 } from "../test/sessions";
import type { TimelineItem } from "../timeline/model";
import { createMockSource, defaultAuthor, type ItemDraft, type MockOptions } from "./mock";
import { replyDelay, scriptWord } from "./mock-agent";
import type { Session } from "./model";
import { sampleSet } from "./sample";
import { sampleScripts } from "./sample-timelines";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: T0 });
});
afterEach(() => {
  vi.useRealTimers();
});

const projects = [project("p1", "p1", "/code/p1")];

function setUp(
  sessions: Session[] = [session("a")],
  items: ItemDraft[] = [],
  options: MockOptions = {},
) {
  const source = createMockSource({ projects, sessions, timelines: { a: items } }, options);
  const entry = (id = "a") => source.getState()!.sessions.find((candidate) => candidate.id === id);
  const timeline = async (id = "a") => (await source.fetchTimeline(id)).items;
  return { source, entry, timeline };
}

const playOut = () => vi.runAllTimersAsync();

const kinds = (items: readonly TimelineItem[]) => items.map((item) => item.kind);
const last = <T>(list: readonly T[]) => list.at(-1)!;

async function reply(text: string, sessions?: Session[]) {
  const context = setUp(sessions);
  await context.source.send("a", text, "start");
  await playOut();
  return context;
}

async function openRequest(context: ReturnType<typeof setUp>) {
  const entry = context.entry();
  if (entry?.state !== "needs-you") throw new Error("The session does not need the user");
  const details = await context.source.requestDetails("a", entry.request.id);
  if (!details.ok) throw new Error(details.failure.message);
  return details.value;
}

async function answerOpen(context: ReturnType<typeof setUp>, answer: Answer) {
  const entry = context.entry();
  if (entry?.state !== "needs-you") throw new Error("The session does not need the user");
  await context.source.answer("a", entry.request.id, answer);
  await playOut();
}

describe("send", () => {
  test("adds the user's message, sets last activity, clears snoozed and archived, and works", async () => {
    const { source, entry, timeline } = setUp([
      session("a", { state: "done", snoozedUntil: T0 + minute, archivedAt: T0 - minute }),
    ]);
    vi.setSystemTime(T0 + 5000);
    await source.send("a", "Hello there", "start");
    expect(entry()).toMatchObject({
      state: "working",
      lastActivity: T0 + 5000,
      snoozedUntil: null,
      archivedAt: null,
    });
    expect(last(await timeline())).toMatchObject({ kind: "user", text: "Hello there" });
  });

  test("a start fails as busy while the session works or needs the user, and changes nothing", async () => {
    for (const busy of [session("a", { state: "working" }), needing("a")]) {
      const { source, entry, timeline } = setUp([busy]);
      const before = entry();
      const outcome = await source.send("a", "Hello", "start");
      await playOut();
      expect(outcome).toEqual({
        ok: false,
        failure: {
          code: "session_busy",
          message: "The session is working on a turn, so it cannot take a message",
        },
      });
      expect(entry()).toBe(before);
      expect(await timeline()).toEqual([]);
    }
  });
});

describe("stop", () => {
  const slowAgent: MockOptions = {
    agent: {
      reply: (_text, context) => [
        {
          delay: 100,
          add: { id: "a1", kind: "agent", ...context.author, text: "Hi", streaming: true },
        },
        {
          delay: 100,
          add: {
            id: "t1",
            kind: "tool",
            tool: { kind: "command", command: "make", output: "", exitCode: null },
            status: "running",
            duration: null,
          },
        },
        { delay: 10_000, state: "done" },
      ],
      followUp: () => [],
    },
  };

  test("ends the reply: streaming stops, a running tool is cancelled, and a stopped turn end follows", async () => {
    const { source, entry, timeline } = setUp(undefined, undefined, slowAgent);
    await source.send("a", "Go", "start");
    await vi.advanceTimersByTimeAsync(300);
    await source.stop("a");
    const items = await timeline();
    expect(kinds(items)).toEqual(["user", "agent", "tool", "turn-end"]);
    expect(items[1]).toMatchObject({ streaming: false });
    expect(items[2]).toMatchObject({ status: "cancelled" });
    expect(items[3]).toMatchObject({ outcome: "stopped" });
    expect(entry()?.state).toBe("stopped");
    await playOut();
    expect(entry()?.state).toBe("stopped");
    expect(await timeline()).toHaveLength(4);
  });

  test("before the reply's first text, adds no agent message", async () => {
    const { source, timeline } = setUp(undefined, undefined, slowAgent);
    await source.send("a", "Go", "start");
    await vi.advanceTimersByTimeAsync(50);
    await source.stop("a");
    expect(kinds(await timeline())).toEqual(["user", "turn-end"]);
  });

  test.each(["hello", "fail"])(
    "just after the %s reply starts, leaves no empty agent message",
    async (text) => {
      const { source, timeline } = setUp();
      await source.send("a", text, "start");
      await vi.advanceTimersByTimeAsync(replyDelay + 10);
      await source.stop("a");
      const items = await timeline();
      expect(last(items)).toMatchObject({ kind: "turn-end", outcome: "stopped" });
      for (const item of items) {
        if (item.kind === "agent") expect(item.text).not.toBe("");
      }
    },
  );

  test("a sample session stopped just after its reply starts leaves no empty agent message", async () => {
    for (const script of sampleScripts()) {
      const source = createMockSource(sampleSet(T0));
      const start = script.steps.findIndex((step) => "add" in step && step.add.kind === "agent");
      const at = script.steps.slice(0, start + 1).reduce((sum, step) => sum + step.delay, 0);
      await vi.advanceTimersByTimeAsync(at + 10);
      await source.stop(script.session);
      const items = (await source.fetchTimeline(script.session)).items;
      expect(last(items)).toMatchObject({ kind: "turn-end", outcome: "stopped" });
      for (const item of items) {
        if (item.kind === "agent") expect(item.text).not.toBe("");
      }
      vi.clearAllTimers();
    }
  });

  test("cancels an open request and clears the session's request", async () => {
    const context = await reply("approval please");
    expect(context.entry()?.state).toBe("needs-you");
    await context.source.stop("a");
    const items = await context.timeline();
    expect(items.at(-2)).toMatchObject({ kind: "request", outcome: "cancelled" });
    expect(last(items)).toMatchObject({ kind: "turn-end", outcome: "stopped" });
    expect(context.entry()).toMatchObject({ state: "stopped" });
    expect(context.entry()).not.toHaveProperty("request");
  });

  test("is ignored unless the session works or needs the user", async () => {
    for (const state of ["done", "idle", "stopped", "error"] as const) {
      const { source, entry, timeline } = setUp([session("a", { state })]);
      const before = entry();
      await source.stop("a");
      expect(entry()).toBe(before);
      expect(await timeline()).toEqual([]);
    }
  });

  test("stops a sample session's script", async () => {
    const source = createMockSource(sampleSet(T0));
    await vi.advanceTimersByTimeAsync(1000);
    await source.stop("s07");
    await playOut();
    const state = source.getState()!.sessions.find((entry) => entry.id === "s07");
    expect(state?.state).toBe("stopped");
    const items = (await source.fetchTimeline("s07")).items;
    expect(last(items)).toMatchObject({ kind: "turn-end", outcome: "stopped" });
    expect(items.some((item) => item.kind === "tool" && item.status === "running")).toBe(false);
  });
});

describe("answer", () => {
  test("closes the request item, clears the request, works, and the reply goes on", async () => {
    const context = await reply("approval");
    const request = context.entry()!;
    expect(request.state).toBe("needs-you");
    await context.source.answer("a", request.request!.id, { kind: "approval", choice: "once" });
    expect(context.entry()).toMatchObject({ state: "working" });
    expect(context.entry()).not.toHaveProperty("request");
    const item = (await context.timeline()).find((entry) => entry.kind === "request");
    expect(item).toMatchObject({
      outcome: "answered",
      choice: { label: "Allow once", allows: true },
    });
    await playOut();
    expect(context.entry()?.state).toBe("done");
  });

  test("fails for a request that is not the session's open request, and changes nothing", async () => {
    const context = await reply("approval");
    const before = context.entry();
    const items = await context.timeline();
    const answers = [
      await context.source.answer("a", "another", { kind: "approval", choice: "once" }),
      await context.source.answer("a", before!.request!.id, { kind: "trust", trusted: true }),
      await context.source.answer("a", before!.request!.id, { kind: "approval", choice: "nope" }),
    ];
    expect(answers.every((outcome) => !outcome.ok)).toBe(true);
    expect(context.entry()).toBe(before);
    expect(await context.timeline()).toEqual(items);
    const idle = setUp([session("a", { state: "idle" })]);
    expect(await idle.source.answer("a", "r1", { kind: "approval", choice: "once" })).toMatchObject(
      {
        ok: false,
        failure: { code: "request_closed" },
      },
    );
    expect(idle.entry()?.state).toBe("idle");
  });
});

describe("the scripted agent", () => {
  test("the samples include a notice and tools-message adds one on its own", async () => {
    expect(
      Object.values(sampleSet(T0).timelines!)
        .flat()
        .some((item) => item.kind === "notice"),
    ).toBe(true);
    const { timeline, entry } = await reply("tools-message");
    expect(kinds(await timeline())).toEqual(["user", "notice"]);
    expect(last(await timeline())).toMatchObject({ text: "The **build** passed." });
    expect(entry()?.state).toBe("done");
  });

  async function held() {
    const context = setUp();
    await context.source.send("a", "tools-hold", "start");
    await vi.advanceTimersByTimeAsync(replyDelay + 1);
    expect(context.entry()).toMatchObject({
      state: "working",
      hold: { reason: "pnpm build in the background", until: T0 + replyDelay + minute },
    });
    return context;
  }

  test("expiry during a request keeps the request open", async () => {
    const { source, entry } = await held();
    await source.send("a", "secret", "queue");
    await vi.advanceTimersByTimeAsync(minute / 2);
    expect(entry()).toMatchObject({
      state: "needs-you",
      hold: { reason: "pnpm build in the background" },
    });
    await playOut();
    expect(entry()).toMatchObject({ state: "needs-you", hold: null, request: { kind: "secret" } });
  });

  test("during a hold a message starts a turn, which ends before the hold expires", async () => {
    const { source, entry, timeline } = await held();
    expect((await source.send("a", "tools-message", "steer")).ok).toBe(true);
    await vi.advanceTimersByTimeAsync(minute - 2);
    expect(last(await timeline()).kind).toBe("notice");
    expect(entry()).toMatchObject({ state: "working", queue: { count: 0 } });
    await vi.advanceTimersByTimeAsync(1);
    expect(entry()).toMatchObject({ state: "done", hold: null });
  });

  test.each([true, false])(
    "Stop ends the hold and interrupts only a running turn, running = %s",
    async (running) => {
      const { source, entry, timeline } = await held();
      if (running) await source.send("a", "next", "steer");
      await source.stop("a");
      await playOut();
      expect(entry()).toMatchObject({ state: "stopped", hold: null });
      expect((await timeline()).filter((item) => item.kind === "turn-end")).toHaveLength(
        running ? 1 : 0,
      );
    },
  );

  test("tools-release ends a renewed hold early", async () => {
    const { source, entry } = await held();
    await vi.advanceTimersByTimeAsync(replyDelay);
    await source.send("a", "tools-hold", "queue");
    await vi.advanceTimersByTimeAsync(minute - replyDelay - 1);
    expect(entry()?.hold?.until).toBe(T0 + replyDelay * 3 + 1 + minute);
    await source.send("a", "tools-release", "queue");
    await vi.advanceTimersByTimeAsync(replyDelay + 1);
    expect(entry()).toMatchObject({ state: "done", hold: null });
  });

  test("picks a script by a whole word, ignoring case; the first word in its list wins", () => {
    expect(scriptWord("Ask for APPROVAL")).toBe("approval");
    expect(scriptWord("please edit it")).toBe("edit");
    expect(scriptWord("A question?")).toBe("question");
    expect(scriptWord("secret")).toBe("secret");
    expect(scriptWord("trust")).toBe("trust");
    expect(scriptWord("make it fail")).toBe("fail");
    expect(scriptWord("a long one")).toBe("long");
    expect(scriptWord("long trust approval")).toBe("approval");
    expect(scriptWord("I edited the secrets and failed")).toBeNull();
    expect(scriptWord("Hello")).toBeNull();
  });

  test("the reply's author is the last agent message's, or Mock agent", async () => {
    const fresh = await reply("Hello");
    expect((await fresh.timeline())[2]).toMatchObject({ kind: "agent", ...defaultAuthor });
    const { source, timeline } = setUp(undefined, [
      {
        id: "x",
        kind: "agent",
        author: "Codex",
        model: "gpt",
        text: "Hi",
        streaming: false,
        time: T0,
      },
    ]);
    await source.send("a", "Hello", "start");
    await playOut();
    expect(last(await timeline())).toMatchObject({ author: "Codex", model: "gpt" });
  });

  test("approval asks to run a command with three choices; allowing runs it, then done", async () => {
    const context = await reply("approval");
    expect(await openRequest(context)).toMatchObject({
      kind: "approval",
      title: "Run a command",
      subject: { kind: "command" },
      choices: [
        { label: "Allow once", allows: true },
        { label: "Allow for this session", allows: true },
        { label: "Deny", allows: false },
      ],
    });
    expect(last(await context.timeline())).toMatchObject({ kind: "request", outcome: "open" });
    await answerOpen(context, { kind: "approval", choice: "session" });
    const items = await context.timeline();
    const tool = items.find((item) => item.kind === "tool");
    expect(tool).toMatchObject({ status: "done", tool: { kind: "command", exitCode: 0 } });
    expect(tool?.kind === "tool" && tool.tool.kind === "command" && tool.tool.output).toBeTruthy();
    expect(last(items).kind).toBe("agent");
    expect(context.entry()?.state).toBe("done");
  });

  test("approval denied adds the command as declined, and the reply says it was not run", async () => {
    const context = await reply("approval");
    await answerOpen(context, { kind: "approval", choice: "deny" });
    const items = await context.timeline();
    expect(items.find((item) => item.kind === "tool")).toMatchObject({
      status: "declined",
      tool: { kind: "command" },
    });
    expect(last(items)).toMatchObject({ kind: "agent", text: expect.stringContaining("not run") });
    expect(context.entry()?.state).toBe("done");
  });

  test("question asks two questions, and the reply repeats the answers or says they were dismissed", async () => {
    const context = await reply("question");
    expect(await openRequest(context)).toMatchObject({
      kind: "question",
      questions: [{ multiple: false, written: true, options: [{}, {}, {}] }, { multiple: true }],
    });
    await answerOpen(context, {
      kind: "question",
      answers: [
        { chosen: [], written: "Start with the tests" },
        { chosen: ["Unit tests", "Lint"], written: null },
      ],
    });
    const text = (last(await context.timeline()) as { text: string }).text;
    expect(text).toContain("Start with the tests");
    expect(text).toContain("Unit tests, Lint");
    expect(context.entry()?.state).toBe("done");

    const dismissed = await reply("question");
    await answerOpen(dismissed, { kind: "question", answers: null });
    expect(last(await dismissed.timeline())).toMatchObject({
      text: expect.stringContaining("dismissed"),
    });
    expect(dismissed.entry()?.state).toBe("done");
  });

  test("secret asks for one; its value goes into neither the timeline nor the session", async () => {
    const context = await reply("secret");
    await answerOpen(context, { kind: "secret", value: "hunter2-value" });
    const items = await context.timeline();
    expect(JSON.stringify(items)).not.toContain("hunter2");
    expect(JSON.stringify(context.source.getState())).not.toContain("hunter2");
    expect(items.find((item) => item.kind === "request")).toMatchObject({ outcome: "answered" });
    expect(last(items)).toMatchObject({ text: expect.stringContaining("received") });
    expect(context.entry()?.state).toBe("done");

    const declined = await reply("secret");
    await answerOpen(declined, { kind: "secret", value: null });
    expect((await declined.timeline()).find((item) => item.kind === "request")).toMatchObject({
      outcome: "declined",
    });
    expect(last(await declined.timeline())).toMatchObject({
      text: expect.stringContaining("declined"),
    });
  });

  test("trust asks to trust the project's folder, and the reply says which answer was given", async () => {
    const trusted = await reply("trust");
    expect(await openRequest(trusted)).toMatchObject({
      kind: "trust",
      folder: "/code/p1",
    });
    await answerOpen(trusted, { kind: "trust", trusted: true });
    expect(last(await trusted.timeline())).toMatchObject({
      text: expect.stringContaining("You trusted"),
    });
    const refused = await reply("trust");
    await answerOpen(refused, { kind: "trust", trusted: false });
    expect(last(await refused.timeline())).toMatchObject({
      text: expect.stringContaining("not to trust"),
    });
    expect(refused.entry()?.state).toBe("done");
  });

  test("fail streams part of a reply, then a failed turn end with its error, in error", async () => {
    const { entry, timeline } = await reply("fail");
    const items = await timeline();
    expect(kinds(items)).toEqual(["user", "agent", "turn-end"]);
    expect(items[1]).toMatchObject({ streaming: false });
    expect(items[2]).toMatchObject({ outcome: "failed", error: expect.any(String) });
    expect(entry()?.state).toBe("error");
  });
});

describe("the sample set", () => {
  test("each session that needs you has a summary of its request, and an open request item at the end", async () => {
    const source = createMockSource(sampleSet(T0));
    const waiting = source.getState()!.sessions.filter((entry) => entry.state === "needs-you");
    expect(waiting.length).toBeGreaterThan(0);
    for (const entry of waiting) {
      if (entry.state !== "needs-you") continue;
      const items = (await source.fetchTimeline(entry.id)).items;
      expect(last(items)).toMatchObject({
        kind: "request",
        request: entry.request.id,
        outcome: "open",
        time: entry.request.at,
        seq: entry.request.seq,
      });
    }
  });

  test("answering one plays a short reply that follows the answer, and the session is done", async () => {
    const answers: Record<string, Answer> = {
      approval: { kind: "approval", choice: "once" },
      question: { kind: "question", answers: [{ chosen: ["Seconds"], written: null }] },
      secret: { kind: "secret", value: "s3cret" },
      trust: { kind: "trust", trusted: true },
    };
    const source = createMockSource(sampleSet(T0));
    const waiting = source.getState()!.sessions.filter((entry) => entry.state === "needs-you");
    for (const entry of waiting) {
      if (entry.state !== "needs-you") continue;
      await source.answer(entry.id, entry.request.id, answers[entry.request.kind]!);
    }
    await vi.advanceTimersByTimeAsync(20_000);
    for (const entry of waiting) {
      const now = source.getState()!.sessions.find((candidate) => candidate.id === entry.id);
      expect(now?.state).toBe("done");
      const items = (await source.fetchTimeline(entry.id)).items;
      expect(last(items).kind).toBe("agent");
      expect(JSON.stringify(items)).not.toContain("s3cret");
    }
  });
});
