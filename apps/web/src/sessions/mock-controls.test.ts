import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { needing, project, session, T0 } from "../test/sessions";
import type { TimelineItem } from "../timeline/model";
import { noCapabilities, type Model } from "./data";
import {
  contextLimit,
  createMockSource,
  maxQueuedMessages,
  replyContextTokens,
  sampleAgents,
  sampleModels,
  type MockOptions,
} from "./mock";
import { compactionDuration, replyDelay } from "./mock-agent";
import type { Session } from "./model";
import { alreadySentText, leftQueueText, queueFullText, unsupportedText } from "./project-actions";
import { sampleSet } from "./sample";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: T0 });
});
afterEach(() => {
  vi.useRealTimers();
});

const twoSteps: MockOptions = {
  agent: {
    reply: (_text, context) => [
      {
        delay: 1000,
        add: {
          id: `${context.prefix}one`,
          kind: "agent",
          ...context.author,
          text: "One",
          streaming: false,
        },
      },
      {
        delay: 1000,
        add: {
          id: `${context.prefix}two`,
          kind: "agent",
          ...context.author,
          text: "Two",
          streaming: false,
        },
      },
      { delay: 0, state: "done" },
    ],
    followUp: () => [],
  },
};

const failing: MockOptions = {
  agent: {
    reply: () => [{ delay: 100, state: "error" }],
    followUp: () => [],
  },
};

function setUp(sessions: Session[] = [session("a")], options: MockOptions = {}) {
  const source = createMockSource({ projects: [project("p1")], sessions }, options);
  const entry = (id = "a") => source.getState()!.sessions.find((candidate) => candidate.id === id)!;
  const timeline = async (id = "a") => (await source.fetchTimeline(id)).items;
  const queued = async (id = "a") => {
    const outcome = await source.queue(id);
    if (!outcome.ok) throw new Error(outcome.failure.message);
    return outcome.value;
  };
  return { source, entry, timeline, queued };
}

const texts = (items: readonly TimelineItem[]) =>
  items.map((item) => (item.kind === "user" || item.kind === "agent" ? item.text : item.kind));

describe("send with a delivery", () => {
  test.each(["start", "steer", "queue"] as const)(
    "%s starts a turn when none runs, even with entries waiting",
    async (delivery) => {
      const { source, entry, timeline, queued } = setUp([session("a", { state: "done" })]);
      await source.send("a", "Hello", delivery);
      expect(entry().state).toBe("working");
      expect(texts(await timeline())).toEqual(["Hello"]);
      expect(await queued()).toEqual([]);
    },
  );

  test("a start fails as busy while a turn runs", async () => {
    const { source, entry, queued } = setUp([session("a", { state: "working" })]);
    const before = entry();
    expect(await source.send("a", "Hello", "start")).toMatchObject({
      ok: false,
      failure: { code: "session_busy" },
    });
    expect(entry()).toBe(before);
    expect(await queued()).toEqual([]);
  });

  test("a queued message waits as a follow-up, and the session reports the queue and a new version", async () => {
    const { source, entry, queued } = setUp([
      session("a", { state: "working", queue: { count: 0, version: 4 } }),
    ]);
    vi.setSystemTime(T0 + 9000);
    expect(await source.send("a", "Later", "queue")).toEqual({ ok: true, value: undefined });
    expect(await queued()).toEqual([
      { id: expect.any(String), kind: "follow-up", text: "Later", at: T0 + 9000 },
    ]);
    expect(entry()).toMatchObject({
      state: "working",
      queue: { count: 1, version: 5 },
      lastActivity: T0 + 9000,
    });
  });

  test("a steered message waits as a steer entry", async () => {
    const { source, queued } = setUp([session("a", { state: "working" })]);
    await source.send("a", "Left", "steer");
    expect(await queued()).toMatchObject([{ kind: "steer", text: "Left" }]);
  });

  test("steering an agent that cannot steer fails as unsupported with the app's text", async () => {
    const { source, entry, queued } = setUp([
      session("a", { state: "working", agent: "sample-careful" }),
    ]);
    const before = entry();
    expect(await source.send("a", "Left", "steer")).toEqual({
      ok: false,
      failure: { code: "unsupported", message: unsupportedText },
    });
    expect(entry()).toBe(before);
    expect(await queued()).toEqual([]);
  });

  test("a session that needs the user takes queued and steered messages too", async () => {
    const { source, queued } = setUp([needing("a")]);
    await source.send("a", "Left", "steer");
    await source.send("a", "Later", "queue");
    expect(await queued()).toMatchObject([{ kind: "steer" }, { kind: "follow-up" }]);
  });

  test("the twenty-first message fails as queue_full with the app's text, and changes nothing", async () => {
    const { source, entry, queued } = setUp([session("a", { state: "working" })]);
    expect(maxQueuedMessages).toBe(20);
    for (let count = 1; count <= maxQueuedMessages; count++) {
      await source.send("a", `Message ${count}`, count % 2 === 0 ? "steer" : "queue");
    }
    const before = entry();
    expect(before.queue.count).toBe(maxQueuedMessages);
    for (const delivery of ["queue", "steer"] as const) {
      expect(await source.send("a", "One too many", delivery)).toEqual({
        ok: false,
        failure: { code: "queue_full", message: queueFullText },
      });
    }
    expect(entry()).toBe(before);
    expect(await queued()).toHaveLength(maxQueuedMessages);
  });

  test("a session removed and put again starts with an empty queue", async () => {
    const { source, queued } = setUp([session("a", { state: "working" })]);
    await source.send("a", "Later", "queue");
    source.remove({ sessions: ["a"] });
    source.put({ sessions: [session("a", { state: "working" })] });
    expect(await queued()).toEqual([]);
  });

  test("the queue of a session the source does not have fails as not found", async () => {
    const { source } = setUp();
    expect(await source.queue("nope")).toMatchObject({ ok: false, failure: { code: "not_found" } });
    expect(await source.unqueue("nope", "q1")).toMatchObject({
      ok: false,
      failure: { code: "not_found" },
    });
  });
});

describe("unqueue", () => {
  async function withEntries() {
    const context = setUp([session("a", { state: "working" })]);
    await context.source.send("a", "First", "queue");
    await context.source.send("a", "Steer", "steer");
    await context.source.send("a", "Second", "queue");
    return { ...context, entries: await context.queued() };
  }

  test("removes a follow-up, keeps the others in order, and changes the version", async () => {
    const { source, entry, queued, entries } = await withEntries();
    const before = entry().queue;
    expect(await source.unqueue("a", entries[0]!.id)).toEqual({ ok: true, value: undefined });
    expect((await queued()).map((one) => one.text)).toEqual(["Steer", "Second"]);
    expect(entry().queue).toEqual({ count: 2, version: before.version + 1 });
  });

  test("a steer entry is already sent, with the app's text and code", async () => {
    const { source, entry, queued, entries } = await withEntries();
    const before = entry();
    expect(await source.unqueue("a", entries[1]!.id)).toEqual({
      ok: false,
      failure: { code: "already_sent", message: alreadySentText },
    });
    expect(entry()).toBe(before);
    expect(await queued()).toEqual(entries);
  });

  test("an entry that is not there is no longer waiting, with the code not_found", async () => {
    const { source, entries, queued } = await withEntries();
    expect(await source.unqueue("a", "gone")).toEqual({
      ok: false,
      failure: { code: "not_found", message: leftQueueText },
    });
    expect(await queued()).toEqual(entries);
  });
});

describe("a steered message", () => {
  test("is taken at the agent's next step: its entry goes, its text joins the timeline, and the agent replies", async () => {
    const { source, entry, timeline, queued } = setUp([session("a", { state: "done" })], twoSteps);
    await source.send("a", "Go", "start");
    await source.send("a", "left", "steer");
    expect(entry().queue.count).toBe(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(texts(await timeline())).toEqual(["Go"]);
    expect(await queued()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(texts(await timeline())).toEqual(["Go", "left"]);
    expect(await queued()).toEqual([]);
    expect(entry().queue.count).toBe(0);

    await vi.runAllTimersAsync();
    expect(texts(await timeline())).toEqual(["Go", "left", "Steered: left", "One", "Two"]);
    expect(entry().state).toBe("done");
  });

  test("two steered messages are taken in the order they were sent", async () => {
    const { source, timeline } = setUp([session("a", { state: "done" })], twoSteps);
    await source.send("a", "Go", "start");
    await source.send("a", "first", "steer");
    await source.send("a", "second", "steer");
    await vi.runAllTimersAsync();
    expect(texts(await timeline())).toEqual([
      "Go",
      "first",
      "second",
      "Steered: first",
      "Steered: second",
      "One",
      "Two",
    ]);
  });

  test("not taken when the turn is stopped, it becomes a follow-up at the front of the queue", async () => {
    const { source, entry, queued } = setUp([session("a", { state: "done" })], twoSteps);
    await source.send("a", "Go", "start");
    await source.send("a", "later", "queue");
    await source.send("a", "left", "steer");
    const version = entry().queue.version;
    await source.stop("a");
    expect(entry().state).toBe("stopped");
    expect(await queued()).toMatchObject([
      { kind: "follow-up", text: "left" },
      { kind: "follow-up", text: "later" },
    ]);
    expect(entry().queue).toEqual({ count: 2, version: version + 1 });
  });

  test("waits while the session needs the user, and is taken after the answer", async () => {
    const { source, entry, queued } = setUp([session("a", { state: "done" })]);
    await source.send("a", "approval", "start");
    await vi.runAllTimersAsync();
    expect(entry().state).toBe("needs-you");
    await source.send("a", "left", "steer");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await queued()).toHaveLength(1);
    const current = entry();
    if (current.state !== "needs-you") throw new Error("expected needs-you");
    await source.answer("a", current.request.id, { kind: "approval", choice: "once" });
    await vi.runAllTimersAsync();
    expect(await queued()).toEqual([]);
  });
});

describe("the queue drains", () => {
  test("the oldest follow-up runs as the next turn after a reply that ends normally, one per turn", async () => {
    const { source, entry, timeline, queued } = setUp([session("a", { state: "done" })], twoSteps);
    await source.send("a", "Go", "start");
    await source.send("a", "next", "queue");
    await source.send("a", "last", "queue");
    const { lastActivity } = entry();
    await vi.advanceTimersByTimeAsync(2001);
    expect(texts(await timeline())).toEqual(["Go", "One", "Two", "next"]);
    expect(entry()).toMatchObject({ state: "working", lastActivity });
    expect((await queued()).map((one) => one.text)).toEqual(["last"]);

    await vi.runAllTimersAsync();
    expect(texts(await timeline())).toEqual([
      "Go",
      "One",
      "Two",
      "next",
      "One",
      "Two",
      "last",
      "One",
      "Two",
    ]);
    expect(entry()).toMatchObject({ state: "done", queue: { count: 0 } });
  });

  test("the session never shows done while a follow-up starts", async () => {
    const { source, entry } = setUp([session("a", { state: "done" })], twoSteps);
    const states: string[] = [];
    source.subscribe((change) => states.push(...change.sessions.map((one) => one.state)));
    await source.send("a", "Go", "start");
    await source.send("a", "next", "queue");
    await vi.advanceTimersByTimeAsync(2001);
    expect(states).not.toContain("done");
    expect(entry().state).toBe("working");
  });

  test("after a stop the queue waits and nothing runs", async () => {
    const { source, entry, timeline, queued } = setUp([session("a", { state: "done" })], twoSteps);
    await source.send("a", "Go", "start");
    await source.send("a", "next", "queue");
    await source.stop("a");
    await vi.runAllTimersAsync();
    expect(entry().state).toBe("stopped");
    expect(texts(await timeline())).toEqual(["Go", "turn-end"]);
    expect(await queued()).toHaveLength(1);
  });

  test("after a turn that fails the queue waits", async () => {
    const { source, entry, queued } = setUp([session("a", { state: "done" })], failing);
    await source.send("a", "Go", "start");
    await source.send("a", "next", "queue");
    await vi.runAllTimersAsync();
    expect(entry().state).toBe("error");
    expect(await queued()).toHaveLength(1);
  });

  test("the next turn that ends normally drains a queue that waited", async () => {
    const { source, entry, timeline, queued } = setUp([session("a", { state: "done" })], twoSteps);
    await source.send("a", "Go", "start");
    await source.send("a", "next", "queue");
    await source.stop("a");
    await source.send("a", "Again", "start");
    await vi.runAllTimersAsync();
    expect(texts(await timeline())).toEqual([
      "Go",
      "turn-end",
      "Again",
      "One",
      "Two",
      "next",
      "One",
      "Two",
    ]);
    expect(await queued()).toEqual([]);
    expect(entry().state).toBe("done");
  });
});

describe("the context figure", () => {
  async function replyTo(sessions: Session[]) {
    const context = setUp(sessions);
    await context.source.send("a", "Hello", "start");
    await vi.runAllTimersAsync();
    return context;
  }

  test("is given by the first reply, and grows with each", async () => {
    const { source, entry } = await replyTo([session("a", { state: "done" })]);
    expect(entry().context).toEqual({ used: replyContextTokens, limit: contextLimit });
    await source.send("a", "Again", "start");
    await vi.runAllTimersAsync();
    expect(entry().context).toEqual({ used: 2 * replyContextTokens, limit: contextLimit });
  });

  test("grows from the figure the session holds", async () => {
    const { entry } = await replyTo([
      session("a", { state: "done", context: { used: 90_000, limit: 100_000 } }),
    ]);
    expect(entry().context).toEqual({ used: 90_000 + replyContextTokens, limit: 100_000 });
  });

  test("stays none for an agent that does not report it", async () => {
    const { entry } = await replyTo([session("a", { state: "done", agent: "sample-careful" })]);
    expect(entry().context).toBeNull();
  });
});

describe("models", () => {
  const ready = "sample-ready";

  test("the ready agent lists three models, one the default and with three levels, and one that hears recordings", async () => {
    const { source } = setUp();
    const listed = await source.listModels(ready);
    expect(listed).toEqual({ ok: true, value: sampleModels[ready] });
    const models = listed.ok ? listed.value : [];
    expect(models).toHaveLength(3);
    expect(models.filter((model) => model.isDefault)).toHaveLength(1);
    expect(models.map((model) => model.levels.length).toSorted((a, b) => a - b)).toEqual([0, 0, 3]);
    expect(models.filter((model) => model.audio).map((model) => model.id)).toEqual(["sample-ear"]);
  });

  test("an agent without models fails as unsupported, and an unknown agent as unknown", async () => {
    const { source } = setUp();
    expect(await source.listModels("sample-careful")).toEqual({
      ok: false,
      failure: { code: "unsupported", message: unsupportedText },
    });
    expect(await source.listModels("nope")).toMatchObject({
      ok: false,
      failure: { code: "unknown_agent" },
    });
  });

  test("a test can give its own models", async () => {
    const own: Model[] = [{ id: "m", name: "M", description: null, isDefault: false, levels: [] }];
    const { source } = setUp([session("a")], { models: { [ready]: own } });
    expect(await source.listModels(ready)).toEqual({ ok: true, value: own });
  });

  test("set model switches the model and the level together, in any state", async () => {
    for (const state of ["working", "done"] as const) {
      const { source, entry } = setUp([session("a", { state })]);
      expect(await source.setModel("a", "sample-large", "high")).toEqual({
        ok: true,
        value: undefined,
      });
      expect(entry()).toMatchObject({ model: "sample-large", thinkingLevel: "high" });
      await source.setModel("a", "sample-small", null);
      expect(entry()).toMatchObject({ model: "sample-small", thinkingLevel: null });
      await source.setModel("a", null, null);
      expect(entry()).toMatchObject({ model: null, thinkingLevel: null });
    }
  });

  test.each([
    ["a model the agent does not list", "nope", null, "model_unavailable"],
    ["a level the model does not offer", "sample-large", "extreme", "model_unavailable"],
    ["a level of a model with none", "sample-small", "high", "model_unavailable"],
    ["a level with no model", null, "high", "invalid_params"],
  ])("set model refuses %s and changes nothing", async (_, model, level, code) => {
    const { source, entry } = setUp([session("a", { model: "sample-small" })]);
    const before = entry();
    expect(await source.setModel("a", model, level)).toMatchObject({
      ok: false,
      failure: { code },
    });
    expect(entry()).toBe(before);
  });

  test("a model whose id starts with refuse- is refused, as the fake agent does", async () => {
    const refusing: Model = {
      id: "refuse-me",
      name: "Refuse me",
      description: null,
      isDefault: false,
      levels: [],
    };
    const { source, entry } = setUp([session("a")], { models: { [ready]: [refusing] } });
    const before = entry();
    expect(await source.setModel("a", "refuse-me", null)).toEqual({
      ok: false,
      failure: { code: "model_unavailable", message: "The agent refused the model refuse-me" },
    });
    expect(entry()).toBe(before);
    expect(
      await source.startSession({
        project: "p1",
        agent: ready,
        text: "Hi",
        mode: null,
        model: "refuse-me",
        thinkingLevel: null,
      }),
    ).toMatchObject({ outcome: "not-started", failure: { code: "model_unavailable" } });
  });

  test("set model fails as unsupported for an agent without models, and as not found for no session", async () => {
    const { source } = setUp([session("a", { agent: "sample-careful" })]);
    expect(await source.setModel("a", "sample-large", null)).toEqual({
      ok: false,
      failure: { code: "unsupported", message: unsupportedText },
    });
    expect(await source.setModel("nope", null, null)).toMatchObject({
      ok: false,
      failure: { code: "not_found" },
    });
  });

  describe("starting a session", () => {
    const request = {
      project: "p1",
      agent: ready,
      text: "Hello",
      mode: null,
      model: null,
      thinkingLevel: null,
    };

    test("takes the model and the level, and the new session holds them", async () => {
      const { source } = setUp();
      const outcome = await source.startSession({
        ...request,
        model: "sample-large",
        thinkingLevel: "low",
      });
      if (outcome.outcome !== "started") throw new Error("not started");
      const started = source.getState()!.sessions.find((one) => one.id === outcome.session);
      expect(started).toMatchObject({ model: "sample-large", thinkingLevel: "low" });
    });

    test("takes none, and the session holds none", async () => {
      const { source } = setUp();
      const outcome = await source.startSession(request);
      if (outcome.outcome !== "started") throw new Error("not started");
      expect(source.getState()!.sessions.find((one) => one.id === outcome.session)).toMatchObject({
        model: null,
        thinkingLevel: null,
      });
    });

    test.each([
      ["a model the agent does not list", { model: "nope" }, ready, "model_unavailable"],
      [
        "a level the model does not offer",
        { model: "sample-small", thinkingLevel: "low" },
        ready,
        "model_unavailable",
      ],
      [
        "a model of an agent without models",
        { model: "sample-large" },
        "sample-careful",
        "unsupported",
      ],
    ])("refuses %s and starts nothing", async (_, fields, agent, code) => {
      const { source } = setUp();
      const count = source.getState()!.sessions.length;
      expect(await source.startSession({ ...request, agent, ...fields })).toMatchObject({
        outcome: "not-started",
        failure: { code },
      });
      expect(source.getState()!.sessions).toHaveLength(count);
    });
  });
});

describe("compact", () => {
  const withFigure = (state: "done" | "stopped" | "error" = "done") =>
    session("a", { state, context: { used: 100_000, limit: contextLimit } });

  test("plays a compaction turn: a running item, then a done one with the tokens before and after, and the context drops", async () => {
    const { source, entry, timeline } = setUp([withFigure()]);
    const before = entry();
    vi.setSystemTime(T0 + 1000);
    expect(await source.compact("a")).toEqual({ ok: true, value: undefined });
    expect(entry()).toMatchObject({ state: "working", lastActivity: T0 + 1000 });
    expect(entry().context).toEqual(before.context);

    await vi.advanceTimersByTimeAsync(300);
    expect(await timeline()).toMatchObject([
      {
        kind: "compaction",
        status: "running",
        automatic: false,
        tokensBefore: 100_000,
        tokensAfter: null,
      },
    ]);
    await vi.advanceTimersByTimeAsync(compactionDuration + 1);
    const items = await timeline();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "compaction",
      status: "done",
      tokensBefore: 100_000,
      tokensAfter: 15_000,
    });
    expect(entry()).toMatchObject({
      state: "done",
      context: { used: 15_000, limit: contextLimit },
    });
  });

  test("queued follow-ups run after it", async () => {
    const { source, entry, timeline, queued } = setUp([withFigure("done")]);
    await source.compact("a");
    await source.send("a", "next", "queue");
    await vi.runAllTimersAsync();
    expect(texts(await timeline()).slice(0, 2)).toEqual(["compaction", "next"]);
    expect(await queued()).toEqual([]);
    expect(entry().state).toBe("done");
  });

  test("works from stopped and error, with no figure to drop", async () => {
    for (const state of ["stopped", "error"] as const) {
      const { source, entry, timeline } = setUp([session("a", { state })]);
      expect(await source.compact("a")).toEqual({ ok: true, value: undefined });
      await vi.runAllTimersAsync();
      expect(await timeline()).toMatchObject([
        { status: "done", tokensBefore: null, tokensAfter: null },
      ]);
      expect(entry()).toMatchObject({ state: "done", context: null });
    }
  });

  test("stopped, the running item is cancelled, the figure stays, and the queue waits", async () => {
    const { source, entry, timeline, queued } = setUp([withFigure()]);
    await source.compact("a");
    await source.send("a", "next", "queue");
    await vi.advanceTimersByTimeAsync(replyDelay);
    await source.stop("a");
    await vi.runAllTimersAsync();
    expect(await timeline()).toMatchObject([
      { kind: "compaction", status: "cancelled" },
      { kind: "turn-end" },
    ]);
    expect(entry()).toMatchObject({ state: "stopped", context: { used: 100_000 } });
    expect(await queued()).toHaveLength(1);
  });

  test("fails while a turn runs, on an idle session, for an agent without it, and for no session", async () => {
    for (const busy of [session("a", { state: "working" }), needing("a")]) {
      expect(await setUp([busy]).source.compact("a")).toMatchObject({
        ok: false,
        failure: { code: "session_busy" },
      });
    }
    expect(await setUp([session("a", { state: "idle" })]).source.compact("a")).toMatchObject({
      ok: false,
      failure: { code: "invalid_params" },
    });
    const careful = setUp([session("a", { state: "done", agent: "sample-careful" })]);
    expect(await careful.source.compact("a")).toEqual({
      ok: false,
      failure: { code: "unsupported", message: unsupportedText },
    });
    expect(careful.entry().state).toBe("done");
    expect(await setUp().source.compact("nope")).toMatchObject({
      ok: false,
      failure: { code: "not_found" },
    });
  });
});

describe("the sample set", () => {
  const sample = sampleSet(T0);
  const ready = sampleAgents.find((agent) => agent.id === "sample-ready")!;

  test("the ready agent offers all capabilities but recordings, which only one of its models hears, and the other samples offer at most limits", () => {
    expect(ready.capabilities).toEqual({
      steer: true,
      models: true,
      compact: true,
      contextUsage: true,
      commands: true,
      images: true,
      files: true,
      limits: true,
      limitStop: true,
      spendReset: true,
      subagents: true,
      stopSubagent: true,
      sideChat: true,
      relayedServers: true,
      audio: false,
    });
    for (const agent of sampleAgents.filter((candidate) => candidate.id !== ready.id)) {
      expect(agent.capabilities).toEqual({
        ...noCapabilities,
        limits: ["sample-careful", "sample-missing", "sample-signed-out"].includes(agent.id),
      });
    }
  });

  test("the sample models are three, one the default with three levels and two with none", () => {
    const models = sampleModels[ready.id]!;
    expect(models.map((model) => model.levels.length).toSorted((a, b) => a - b)).toEqual([0, 0, 3]);
    expect(models.filter((model) => model.isDefault)).toHaveLength(1);
  });

  test("each session's queue summary matches what the source holds, and entries are oldest first", async () => {
    const source = createMockSource(sample);
    let withEntries = 0;
    for (const entry of sample.sessions) {
      const outcome = await source.queue(entry.id);
      if (!outcome.ok) throw new Error(outcome.failure.message);
      expect(entry.queue.count).toBe(outcome.value.length);
      expect(outcome.value.map((one) => one.at)).toEqual(
        outcome.value.map((one) => one.at).toSorted((a, b) => a - b),
      );
      if (outcome.value.length > 0) withEntries++;
    }
    expect(withEntries).toBeGreaterThanOrEqual(2);
  });

  test("a session that needs the user holds a steer entry and a follow-up, and a stopped one a follow-up that waits", async () => {
    const source = createMockSource(sample);
    const kinds = async (id: string) => {
      const outcome = await source.queue(id);
      return outcome.ok ? outcome.value.map((one) => one.kind) : [];
    };
    expect(sample.sessions.find((entry) => entry.id === "s01")!.state).toBe("needs-you");
    expect(await kinds("s01")).toEqual(["steer", "follow-up"]);
    expect(sample.sessions.find((entry) => entry.id === "s12")!.state).toBe("stopped");
    expect(await kinds("s12")).toEqual(["follow-up"]);
  });

  test("only a session whose agent offers steering holds a steer entry, and models and figures belong to agents that offer them", async () => {
    const source = createMockSource(sample);
    for (const entry of sample.sessions) {
      const capabilities = sampleAgents.find((agent) => agent.id === entry.agent)!.capabilities;
      const outcome = await source.queue(entry.id);
      if (outcome.ok && outcome.value.some((one) => one.kind === "steer"))
        expect(capabilities.steer).toBe(true);
      if (entry.model !== null) expect(capabilities.models).toBe(true);
      if (entry.context !== null) expect(capabilities.contextUsage).toBe(true);
    }
  });

  test("sessions hold models and levels the list offers, and one holds a model it does not list", () => {
    const listed = sampleModels[ready.id]!;
    const held = sample.sessions.filter((entry) => entry.model !== null);
    expect(held.length).toBeGreaterThanOrEqual(3);
    const unlisted = held.filter((entry) => !listed.some((model) => model.id === entry.model));
    expect(unlisted.length).toBeGreaterThanOrEqual(1);
    for (const entry of held.filter((one) => one.thinkingLevel !== null)) {
      const model = listed.find((candidate) => candidate.id === entry.model);
      expect(model?.levels.map((level) => level.id)).toContain(entry.thinkingLevel);
    }
    expect(sample.sessions.some((entry) => entry.model === null)).toBe(true);
  });

  test("sessions hold context figures under 75%, from 75%, from 90%, and over the limit", () => {
    const shares = sample.sessions.flatMap((entry) =>
      entry.context ? [entry.context.used / entry.context.limit] : [],
    );
    expect(shares.some((share) => share < 0.75)).toBe(true);
    expect(shares.some((share) => share >= 0.75 && share < 0.9)).toBe(true);
    expect(shares.some((share) => share >= 0.9 && share <= 1)).toBe(true);
    expect(shares.some((share) => share > 1)).toBe(true);
    expect(sample.sessions.some((entry) => entry.context === null)).toBe(true);
  });

  test("the timelines hold a compaction of each status, an automatic one, and a failed one with an error", () => {
    const compactions = Object.values(sample.timelines ?? {})
      .flat()
      .flatMap((item) => (item.kind === "compaction" ? [item] : []));
    expect(new Set(compactions.map((item) => item.status))).toEqual(
      new Set(["running", "done", "failed", "cancelled"]),
    );
    expect(compactions.some((item) => item.automatic)).toBe(true);
    expect(compactions.some((item) => !item.automatic)).toBe(true);
    for (const item of compactions) {
      expect(item.status === "failed" ? item.error : undefined).toEqual(
        item.status === "failed" ? expect.any(String) : undefined,
      );
    }
    expect(
      compactions.some((item) => item.tokensBefore !== null && item.tokensAfter !== null),
    ).toBe(true);
  });

  test("the sample includes an archived launcher and both question outcomes", () => {
    const launcher = sample.sessions.find((entry) => entry.id === "s01")!.startedBy;
    expect(sample.sessions.find((entry) => entry.id === launcher)?.archivedAt).toEqual(
      expect.any(Number),
    );
    const outcomes = sample.timelines!.s06!.flatMap((item) =>
      item.kind === "request" && "answeredBy" in item && item.answeredBy?.session === "s02"
        ? [item.outcome]
        : [],
    );
    expect(outcomes).toEqual(["answered", "dismissed"]);
  });

  test("answering the open request lets the agent take the steer, and then run the follow-up", async () => {
    const source = createMockSource(sampleSet(T0));
    const entry = source.getState()!.sessions.find((one) => one.id === "s01")!;
    if (entry.state !== "needs-you") throw new Error("expected needs-you");
    await source.answer("s01", entry.request.id, { kind: "approval", choice: "once" });
    await vi.runAllTimersAsync();
    const queue = await source.queue("s01");
    expect(queue.ok && queue.value).toEqual([]);
    expect(source.getState()!.sessions.find((one) => one.id === "s01")!.state).toBe("done");
    const items = (await source.fetchTimeline("s01")).items;
    expect(items.flatMap((item) => (item.kind === "user" ? [item.from?.session] : []))).toEqual([
      "s05",
      "s09",
      "s05",
    ]);
    const users = items.flatMap((item) => (item.kind === "user" ? [item.text] : []));
    expect(users.slice(-2)).toEqual([
      "Release the stale forwarded ports before the tunnel rebinds.",
      "Then run the whole ssh package suite again.",
    ]);
  });
});

describe("switching the sample agent", () => {
  test("publishes one stored record before each change, preserves history and archive and starts fresh on the next turn", async () => {
    const { source, entry, timeline } = setUp(
      [
        session("a", {
          agent: "sample-careful",
          mode: "auto",
          state: "done",
          model: "previous",
          thinkingLevel: "high",
          context: { used: 1, limit: 10 },
          archivedAt: T0,
          limitWait: { action: "continue", resetsAt: T0 },
        }),
      ],
      twoSteps,
    );
    source.loadArchived();
    await vi.runAllTimersAsync();
    source.write("a", {
      kind: "agent",
      id: "old",
      text: "Finished",
      author: "Former",
      model: "previous",
      time: T0,
      streaming: false,
    });
    const history = await timeline();
    const order: string[] = [];
    source.subscribeTimeline("a", { item: (item) => order.push(item.kind), reload: vi.fn() });
    source.subscribe(() => order.push(entry().agent));
    await source.switchAgent("a", "sample-ready");
    expect(order).toEqual(["agent-switch", "sample-ready"]);
    expect(entry()).toMatchObject({
      agent: "sample-ready",
      agentName: "Sample agent",
      archivedAt: T0,
      mode: "auto",
      state: "done",
      model: null,
      thinkingLevel: null,
      context: null,
      limitWait: null,
    });
    expect(await source.listCommands("a")).toEqual({
      ok: true,
      value: { known: false, commands: [] },
    });
    await source.switchAgent("a", "sample-careful");
    expect(entry().mode).toBe("accept-edits");
    await source.switchAgent("a", "sample-ready");
    const items = await timeline();
    expect(items.slice(0, history.length)).toEqual(history);
    expect(items.slice(history.length).map((item) => item.kind)).toEqual([
      "agent-switch",
      "agent-switch",
      "agent-switch",
    ]);
    expect(items.at(-1)).toMatchObject({
      from: { id: "sample-careful", name: "Sample agent, no auto mode" },
      to: { id: "sample-ready", name: "Sample agent" },
      handover: "Former: Finished",
      leftOut: 0,
    });
    await source.send("a", "Next", "start");
    await vi.runAllTimersAsync();
    expect((await timeline()).at(-1)).toMatchObject({
      kind: "agent",
      author: "Sample agent",
      model: null,
    });
    expect(await source.listCommands("a")).toMatchObject({ ok: true, value: { known: true } });
  });

  test("refuses busy, unavailable and unsafe switches without changing history", async () => {
    const high = {
      ...sampleAgents[0]!,
      id: "high",
      modes: [{ mode: "auto", enforcedBy: "agent" }] as const,
    };
    const { source, timeline, entry } = setUp([session("a")], { agents: [...sampleAgents, high] });
    for (const [row, agent, code] of [
      [session("a", { state: "working" }), "high", "session_busy"],
      [needing("a"), "high", "session_busy"],
      [session("a", { hold: { reason: "running", until: T0 + 10 } }), "high", "session_busy"],
      [session("a", { queue: { count: 1, version: 1 } }), "high", "session_busy"],
      [
        session("a", { worktree: { branch: "topic", state: "missing" } }),
        "high",
        "worktree_missing",
      ],
      [
        session("a", { worktree: { branch: "topic", state: "removed" } }),
        "high",
        "worktree_removed",
      ],
      [session("a"), "sample-missing", "agent_unavailable"],
      [session("a"), "absent", "agent_unavailable"],
      [session("a", { mode: "ask" }), "high", "mode_unavailable"],
    ] as const) {
      source.put({ sessions: [row] });
      const before = entry();
      expect(await source.switchAgent("a", agent)).toMatchObject({ ok: false, failure: { code } });
      expect(entry()).toBe(before);
    }
    await source.switchAgent("a", entry().agent);
    expect(await source.switchAgent("absent", "high")).toMatchObject({
      failure: { code: "not_found" },
    });
    expect(await timeline()).toEqual([]);
  });

  test("stores the newest messages up to the handover limit in code points", async () => {
    const { source, timeline } = setUp();
    const text = "🐋".repeat(59995);
    source.write("a", { kind: "user", id: "one", time: T0, text: "Earlier" });
    source.write("a", { kind: "user", id: "two", time: T0, text });
    await source.switchAgent("a", "sample-careful");
    expect((await timeline()).at(-1)).toMatchObject({ handover: "You: " + text, leftOut: 1 });
  });
});

test("a sample switch respects the lowest mode across all eight ancestors", async () => {
  const high = {
    ...sampleAgents[0]!,
    id: "high",
    modes: [{ mode: "accept-edits", enforcedBy: "agent" }] as const,
  };
  const parents = Array.from({ length: 8 }, (_, i) =>
    session("p" + i, {
      mode: i === 7 ? "ask" : "auto",
      parent: "p" + (i + 1),
    }),
  );
  const { source, entry } = setUp([session("a", { mode: "auto", parent: "p0" }), ...parents], {
    agents: [...sampleAgents, high],
  });
  expect(await source.switchAgent("a", "high")).toMatchObject({
    failure: { code: "mode_unavailable" },
  });
  expect(await source.switchAgent("a", "sample-careful")).toMatchObject({ ok: true });
  expect(entry().mode).toBe("ask");
});
