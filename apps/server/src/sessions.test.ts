import type { DatabaseSync } from "node:sqlite";
import {
  maxItemBytes,
  maxPageBytes,
  type KnownItem,
  type TimelineItem,
} from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { AgentModes } from "./agent-modes.ts";
import { Directory } from "./directory.ts";
import { isStorageError } from "./database.ts";
import {
  conversationGoneText,
  idleCloseMs,
  maxQueued,
  maxSessions,
  Sessions,
  stopTimeoutMs,
} from "./sessions.ts";
import { noErrorGiven } from "./failure-words.ts";
import { signedOutError } from "./signed-out.ts";
import { batchMs, largeItemIntervalMs } from "./timeline.ts";
import { MemoryProcesses, testAttachments, testPages } from "./test-sessions.ts";
import {
  setup,
  projectId,
  tick,
  refusalOf,
  addOpenItems,
  runningCommand,
  commandTool,
  message,
} from "./sessions-test-support.ts";

function expectClosed(items: KnownItem[], ran: number | null): void {
  expect(items.find((item) => item.kind === "agent")).toMatchObject({
    text: "Partly",
    streaming: false,
  });
  expect(items.find((item) => item.kind === "thinking")).toMatchObject({ streaming: false });
  expect(items.find((item) => item.kind === "tool")).toMatchObject({
    status: "cancelled",
    duration: ran,
  });
}

describe("starting and sending", () => {
  test("a first turn with a point can be copied before startTurn returns", async () => {
    const { sessions, failures, running, report } = setup({ copies: true });
    let release!: () => void;
    failures.holdTurn = new Promise<void>((resolve) => {
      release = resolve;
    });
    const session = await running("/review");
    report({ type: "reference", reference: "ses_a" });
    report({ type: "point", point: { before: "msg_review" } });
    report({ type: "turn-ended", outcome: "done" });
    release();
    expect(await sessions.sessionPoints({ session })).toMatchObject({ points: [{ copy: true }] });
  });

  test.each([
    "during",
    "after",
    "restart",
    "undo",
    "upgrade",
    "upgrade undo",
    "upgrade nested",
    "upgrade command",
  ])("a waiting copy stops before the original's next message (%s)", async (when) => {
    const source = setup({ copies: true });
    const session = await source.running("one");
    source.report({ type: "reference", reference: "ses_a" });
    source.report({ type: "point", point: { before: "msg_one" } });
    source.report({ type: "turn-ended", outcome: "done" });
    const copyFrom = (id: string) =>
      source.sessions.copySession({ session: id, item: source.items(id)[0]!.id }).session;
    const first = copyFrom(session);
    const copy = when === "upgrade nested" ? copyFrom(first) : first;
    if (when === "upgrade command") {
      source.sessions.send({ session, text: "/extension" });
      await tick();
      source.report({ type: "turn-ended", outcome: "done" });
    }
    if (when.endsWith("undo"))
      await source.sessions.goBack({ session: copy, item: source.items(copy)[0]!.id });
    source.sessions.send({ session, text: "two" });
    await tick();
    const ask = { session: copy, text: "remember" };
    if (when === "during") {
      source.sessions.send(ask);
      await tick();
    }
    source.report({ type: "point", point: { before: "msg_two" } });
    source.report({ type: "turn-ended", outcome: "done" });
    if (when !== "during") {
      source.sessions.send({ session, text: "three" });
      await tick();
      source.report({ type: "point", point: { before: "msg_three" } });
      source.report({ type: "turn-ended", outcome: "done" });
    }
    const upgrade = when.startsWith("upgrade");
    if (upgrade) {
      source.db.exec(`UPDATE sessions SET copy_of = json_remove(copy_of, '$.upTo'),
          went_back = json_remove(went_back, '$.session.copyOf.upTo')`);
    }
    const target = upgrade || when === "restart" ? setup({ copies: true, db: source.db }) : source;
    if (when.endsWith("undo")) await target.sessions.undoGoBack({ session: copy });
    if (when !== "during") target.sessions.send(ask);
    await tick();
    expect(target.last().options.copyOf).toEqual({
      reference: "ses_a",
      upTo: { before: "msg_two" },
    });
  });

  test("a completed message cannot be copied while its folder is being removed", async () => {
    const { sessions, running, report } = setup({ copies: true });
    const session = await running();
    report({ type: "reference", reference: "conversation" });
    report({ type: "turn-ended", outcome: "done" });
    const { points } = await sessions.sessionPoints({ session });
    expect(points[0]?.copy).toBe(true);
    const active = await running();
    const stopping = sessions.stopProject(projectId, [session, active]);
    try {
      expect(refusalOf(() => sessions.copySession({ session, item: points[0]!.item }))).toEqual({
        code: "session_busy",
        message: "The folder is being removed",
      });
    } finally {
      report({ type: "turn-ended", outcome: "done" });
      await stopping;
    }
  });

  test.each(["start", "queue", "steer"] as const)(
    "a quote keeps the answer with the sent message, outside the agent input (%s)",
    async (delivery) => {
      const { running, report, clock, sessions, items, last } = setup();
      const session = await running();
      report({ type: "item-added", key: "a", content: message("Answer", false) });
      clock.advance(batchMs);
      const { id: item, seq } = items(session).at(-1)!;
      const quotes = [{ item, seq, start: 0, end: 8 }];
      const text = "> Answer\n\nWhy?";
      if (delivery === "start") report({ type: "turn-ended", outcome: "done" });
      await tick();
      sessions.send({ session, text, quotes, delivery });
      if (delivery === "queue") {
        const entry = sessions.queue({ session }).entries[0]!.id;
        sessions.unqueue({ session, entry });
        sessions.restoreQueued({ session, entry });
        sessions.editQueued({ session, entry, text });
        report({ type: "turn-ended", outcome: "done" });
      }
      await tick();
      if (delivery === "steer") {
        const steer = last().steers.at(-1)!;
        expect(steer.text).toBe(text);
        report({ type: "message-taken", key: steer.key });
      } else expect(last().turns.at(-1)).toBe(text);
      expect(items(session).at(-1)).toMatchObject({ kind: "user", text, quotes });
    },
  );

  test("a quote added while editing the queue keeps its place until its words change", async () => {
    const { running, clock, report, sessions, items } = setup();
    const session = await running();
    report({ type: "item-added", key: "a", content: message("A", false) });
    clock.advance(batchMs);
    const { id: item, seq } = items(session).at(-1)!;
    const quotes = [{ item, seq, start: 0, end: 3 }];
    for (const changed of [false, true]) {
      sessions.send({ session, text: "Why?", delivery: "queue" });
      const entry = sessions.queue({ session }).entries.at(-1)!.id;
      sessions.editQueued({ session, entry, text: "> A\n\nWhy?", quotes });
      sessions.editQueued({
        session,
        entry,
        revision: sessions.queue({ session }).entries.at(-1)!.revision,
        text: changed ? "> B\n\nWhy?" : "> A\n\nWhen?",
      });
    }
    for (const changed of [false, true]) {
      report({ type: "turn-ended", outcome: "done" });
      await tick();
      const sent = items(session).at(-1);
      if (changed) expect(sent).not.toHaveProperty("quotes");
      else expect(sent).toMatchObject({ quotes });
    }
  });

  test("adding a quote above a queued quote moves the earlier link with its words", async () => {
    const { running, clock, report, sessions, items } = setup();
    const session = await running();
    report({ type: "item-added", key: "a", content: message("A", false) });
    report({ type: "item-added", key: "b", content: message("B", false) });
    clock.advance(batchMs);
    const [a, b] = items(session).filter((item) => item.kind === "agent");
    const old = { item: a!.id, seq: a!.seq, start: 0, end: 3 };
    const added = { item: b!.id, seq: b!.seq, start: 0, end: 3 };
    sessions.send({ session, delivery: "queue", text: "> A\n\nWhy?", quotes: [old] });
    const entry = sessions.queue({ session }).entries[0]!.id;
    sessions.editQueued({ session, entry, text: "> B\n\n> A\n\nWhen?", quotes: [added] });
    report({ type: "turn-ended", outcome: "done" });
    await tick();
    expect(items(session).at(-1)).toMatchObject({ quotes: [added, { ...old, start: 5, end: 8 }] });
  });

  test.each([true, false])(
    "removing the first queued quote moves only an unambiguous link (same words: %s)",
    async (same) => {
      const { running, clock, report, sessions, items } = setup();
      const session = await running();
      report({ type: "item-added", key: "a", content: message("A B", false) });
      clock.advance(batchMs);
      const { id: item, seq } = items(session).at(-1)!;
      const first = { item, seq, start: 0, end: 3 };
      sessions.send({
        session,
        delivery: "queue",
        text: same ? "> B\n\n> B\n\nWhy?" : "> A\n\n> B\n\nWhy?",
        quotes: same ? [first] : [first, { item, seq, start: 5, end: 8 }],
      });
      const entry = sessions.queue({ session }).entries[0]!.id;
      sessions.editQueued({ session, entry, text: "> B\n\nWhen?" });
      report({ type: "turn-ended", outcome: "done" });
      await tick();
      if (same) expect(items(session).at(-1)).not.toHaveProperty("quotes");
      else expect(items(session).at(-1)).toMatchObject({ quotes: [first] });
    },
  );

  test("a missing or mismatched answer leaves the text alone", async () => {
    const { running, report, sessions, items } = setup();
    const session = await running();
    report({ type: "item-added", key: "a", content: message("A", false) });
    report({ type: "turn-ended", outcome: "done" });
    await tick();
    const answer = items(session).find((item) => item.kind === "agent")!;
    const text = "> A\n\n> B\n\n> A\n\nWhy?";
    const valid = { item: answer.id, seq: answer.seq, start: 10, end: 13 };
    sessions.send({
      session,
      text,
      quotes: [
        { item: answer.id, seq: answer.seq + 1, start: 0, end: 3 },
        { item: "gone", seq: answer.seq, start: 5, end: 8 },
        valid,
      ],
    });
    expect(items(session).at(-1)).toMatchObject({ kind: "user", text, quotes: [valid] });
  });
  test("a start puts an idle session in the directory, and a send makes it working with the user's message", async () => {
    const { sessions, directory, clock, items, opened } = setup();
    const { session } = sessions.start({ project: projectId, agent: "test" });
    expect(session.data).toEqual({
      startedBy: null,
      parent: null,
      project: projectId,
      agent: "test",
      title: "",
      state: "idle",
      created: clock.time,
      lastActivity: clock.time,
      mode: "full-access",
      model: null,
      thinkingLevel: null,
      context: null,
      request: null,
      line: null,
      queue: { count: 0, version: 0 },
      hold: null,
      unread: false,
      pinnedAt: null,
      limitWait: null,
      snoozedUntil: null,
      archivedAt: null,
      pullRequest: null,
      worktree: null,
    });
    expect(directory.get("session", session.id)?.data).toEqual(session.data);
    expect(opened).toHaveLength(0);
    clock.advance(5000);
    sessions.send({ session: session.id, text: "Fix the build" });
    expect(directory.get("session", session.id)?.data).toMatchObject({
      state: "working",
      lastActivity: clock.time,
    });
    expect(items(session.id)).toEqual([
      expect.objectContaining({
        kind: "user",
        text: "Fix the build",
        seq: 1,
        rev: 1,
        time: clock.time,
      }),
    ]);
    expect(opened).toHaveLength(0);
    await tick();
    expect(opened[0]?.turns).toEqual(["Fix the build"]);
  });

  test("an agent starts with its variables over the inherited ones, and a secret value stays out of the logs", async () => {
    const value = "secret-value-123";
    const asked: string[] = [];
    const { running, opened, last, logs, raw } = setup({
      variables: (agent) => {
        asked.push(agent);
        return {
          env: { PATH: "/opt/bin", SERVICE_TOKEN: value, PLAIN: "shown" },
          secrets: [value],
        };
      },
    });
    await running();
    expect(asked).toEqual(["test"]);
    expect(opened[0]?.options.env).toEqual({
      PATH: "/opt/bin",
      LANG: "en_GB.UTF-8",
      SERVICE_TOKEN: value,
      PLAIN: "shown",
    });
    last().options.log(`printed ${value}`);
    last().options.rawLog(`raw ${value}`);
    expect(logs).toContain("printed [secret]");
    expect(raw).toContain("raw [secret]");
    expect([...logs, ...raw].some((line) => line.includes(value))).toBe(false);
  });

  test("an unknown project, an unknown agent and one session past the limit are refused", () => {
    const { sessions } = setup({ limit: 2 });
    expect(refusalOf(() => sessions.start({ project: "nope", agent: "test" }))).toEqual({
      code: "not_found",
      message: 'No folder has the id "nope"',
    });
    expect(refusalOf(() => sessions.start({ project: projectId, agent: "other" }))).toEqual({
      code: "unknown_agent",
      message: 'This server has no agent with the id "other"',
    });
    sessions.start({ project: projectId, agent: "test" });
    sessions.start({ project: projectId, agent: "test" });
    expect(refusalOf(() => sessions.start({ project: projectId, agent: "test" }))).toMatchObject({
      code: "too_many_sessions",
    });
    expect(sessions.size).toBe(2);
  });

  test("a stored session whose agent the server does not offer gets unknown_agent, and nothing is added", () => {
    const first = setup();
    const { id } = first.sessions.start({ project: projectId, agent: "test" }).session;
    const directory = new Directory();
    const other = new Sessions({
      db: first.db,
      directory,
      adapters: [],
      limit: maxSessions,
      projects: first.projects,
      modes: new AgentModes([], () => {}),
      defaultMode: () => "full-access",
      log: () => {},
      rawLog: { write: () => {} },
      environment: () => Promise.resolve({}),
      fail: (error) => {
        throw error;
      },
      processes: new MemoryProcesses(),
      idleCloseMs,
      maxQueued,
      models: { checkChoice: async () => undefined },
      clock: first.clock,
      pages: testPages,
      attachments: testAttachments(first.db, first.clock),
    });
    other.recover();
    other.load();
    expect(refusalOf(() => other.send({ session: id, text: "hi" }))).toMatchObject({
      code: "unknown_agent",
    });
    expect(other.fetch({ session: id }).items).toEqual([]);
    expect(directory.get("session", id)?.data.state).toBe("idle");
  });
});

describe("settling", () => {
  test("a turn that ends normally adds no turn end, closes its open items and is done", async () => {
    const { running, report, clock, items, state } = setup();
    const id = await running();
    addOpenItems(report);
    clock.advance(300);
    report({ type: "turn-ended", outcome: "done" });
    expect(state(id)).toBe("done");
    const list = items(id);
    expect(list.map((item) => item.kind)).toEqual(["user", "agent", "thinking", "tool"]);
    expectClosed(list, 300);
  });

  test("a turn the adapter reports failed gets a failed turn end with its error, and the state error", async () => {
    const { running, report, items, state } = setup();
    const id = await running();
    addOpenItems(report);
    report({ type: "turn-ended", outcome: "failed", error: "The model refused" });
    expect(state(id)).toBe("error");
    const list = items(id);
    expectClosed(list, 0);
    expect(list.at(-1)).toEqual(
      expect.objectContaining({ kind: "turn-end", outcome: "failed", error: "The model refused" }),
    );
  });

  test("a turn that fails because no one is signed in says so in our words and keeps the agent's", async () => {
    const seen: string[] = [];
    const { running, report, items } = setup({ signInSeen: (...now) => seen.push(now.join(" ")) });
    const id = await running();
    const words = "No API key found for the selected model.";
    report({ type: "turn-ended", outcome: "failed", error: words });
    expect(items(id).at(-1)).toMatchObject({
      outcome: "failed",
      error: signedOutError("Test agent"),
      signedOut: { words },
    });
    expect(seen).toEqual(["test signed-out"]);
  });

  test("a failed turn says why in plain words beside the agent's own, and names the computer", async () => {
    const { running, report, items } = setup({
      capabilities: { limitStop: true },
      computerName: () => "office",
    });
    const id = await running();
    report({ type: "turn-ended", outcome: "failed", error: "ENOSPC: no space left on device" });
    expect(items(id).at(-1)).toMatchObject({
      error: "ENOSPC: no space left on device",
      why: "The agent stopped: the disk of office is full.",
    });
    for (const end of [
      { error: "Something odd happened" },
      { error: "429 Too Many Requests", limit: { resetsAt: null } },
      { error: "Not logged in" },
    ]) {
      const next = await running();
      report({ type: "turn-ended", outcome: "failed", ...end });
      expect(items(next).at(-1)).not.toHaveProperty("why");
    }
  });

  test("a plan limit, another failure and a stop show nothing about the sign-in, and a worked turn does", async () => {
    const seen: string[] = [];
    const { running, report, items } = setup({
      capabilities: { limitStop: true },
      signInSeen: (...now) => seen.push(now.join(" ")),
    });
    const limit = { resetsAt: null };
    const id = await running();
    report({ type: "turn-ended", outcome: "failed", error: "Not logged in", limit });
    expect(items(id).at(-1)).not.toHaveProperty("signedOut");
    await running();
    report({ type: "turn-ended", outcome: "failed", error: "The model refused" });
    expect(seen).toEqual([]);
    await running();
    report({ type: "turn-ended", outcome: "done" });
    expect(seen).toEqual(["test signed-in"]);
  });

  test("a stop asks the adapter to interrupt, and the end it reports settles the turn as stopped", async () => {
    const { running, report, items, state, sessions, last } = setup();
    const id = await running();
    addOpenItems(report);
    let replied = false;
    const stopping = sessions.stop({ session: id }).then(() => (replied = true));
    expect(last().interrupts).toBe(1);
    await tick();
    expect(replied).toBe(false);
    expect(state(id)).toBe("working");
    report({ type: "turn-ended", outcome: "interrupted" });
    expect(state(id)).toBe("stopped");
    await stopping;
    const list = items(id);
    expectClosed(list, 0);
    expect(list.at(-1)).toEqual(expect.objectContaining({ kind: "turn-end", outcome: "stopped" }));
    expect(list.at(-1)).not.toHaveProperty("error");
  });

  test("what a stop cuts off is stopped, whatever the agent makes of its end", async () => {
    const { running, report, items, sessions } = setup();
    const id = await running();
    const failed = { ...runningCommand, status: "failed" };
    report({ type: "item-added", key: "before", content: runningCommand });
    report({ type: "item-changed", key: "before", content: failed });
    report({ type: "item-added", key: "killed", content: runningCommand });
    report({ type: "item-added", key: "aborted", content: runningCommand });
    report({ type: "item-added", key: "finished", content: runningCommand });
    const stopping = sessions.stop({ session: id });
    report({
      type: "item-changed",
      key: "killed",
      content: { ...runningCommand, status: "done", tool: { ...commandTool, exitCode: 143 } },
    });
    report({ type: "item-changed", key: "aborted", content: failed });
    report({
      type: "item-changed",
      key: "finished",
      content: { ...runningCommand, status: "done", tool: { ...commandTool, exitCode: 0 } },
    });
    report({ type: "turn-ended", outcome: "interrupted" });
    await stopping;
    expect(items(id).flatMap((item) => (item.kind === "tool" ? [item.status] : []))).toEqual([
      "failed",
      "cancelled",
      "cancelled",
      "done",
    ]);
  });

  test("the end of a turn is activity of its session", async () => {
    const { running, report, directory, clock } = setup();
    const id = await running();
    const sent = clock.time;
    const activity = () => directory.get("session", id)?.data.lastActivity;
    clock.advance(5000);
    report({ type: "item-added", key: "c", content: runningCommand });
    expect(activity()).toBe(sent);
    report({ type: "turn-ended", outcome: "done" });
    expect(activity()).toBe(sent + 5000);
  });

  test("an agent that does not end its turn within 5 seconds of a stop is closed, and the turn is stopped", async () => {
    const { running, report, items, state, sessions, last, clock, logs } = setup();
    const id = await running();
    addOpenItems(report);
    const stopping = sessions.stop({ session: id });
    clock.advance(stopTimeoutMs - 1);
    expect(state(id)).toBe("working");
    clock.advance(1);
    expect(state(id)).toBe("stopped");
    expect(last().closes).toBe(1);
    await stopping;
    expectClosed(items(id), stopTimeoutMs);
    expect(items(id).at(-1)).toEqual(expect.objectContaining({ outcome: "stopped" }));
    expect(logs).toContain(
      `Closed the agent of session ${id}: it did not end its turn within 5 seconds of the stop`,
    );
    report({ type: "exited", code: null, signal: "SIGTERM" });
    expect(items(id).at(-1)).toEqual(expect.objectContaining({ outcome: "stopped" }));
  });

  describe("what an agent reports while its close begins", () => {
    const reportOnClose: AdapterEvent[] = [
      { type: "item-added", key: "c", content: runningCommand },
      { type: "exited", code: 1, signal: null },
    ];

    test("after an ignored stop: its items are kept, and the turn ends once, as stopped", async () => {
      const { running, items, state, sessions, failures, opened, clock } = setup();
      const id = await running();
      sessions.send({ session: id, text: "next", delivery: "queue" });
      const stopping = sessions.stop({ session: id });
      failures.reportOnClose = reportOnClose;
      clock.advance(stopTimeoutMs);
      await stopping;
      const list = items(id);
      expect(list.map((item) => item.kind).slice(0, 3)).toEqual(["user", "tool", "turn-end"]);
      expect(list[1]).toMatchObject({ status: "cancelled" });
      expect(list[2]).toMatchObject({ outcome: "stopped" });
      expect(list.filter((item) => item.kind === "turn-end")).toHaveLength(1);
      expect(opened[0]?.closes).toBe(1);
      expect(state(id)).not.toBe("error");
    });

    test("when the server stops: its items are kept, and its exit does not end the turn", async () => {
      const { running, items, state, sessions, failures } = setup();
      const id = await running();
      failures.reportOnClose = reportOnClose;
      await sessions.close();
      expect(items(id).map((item) => item.kind)).toEqual(["user", "tool"]);
      expect(state(id)).toBe("working");
    });
  });

  test("an agent that cannot be opened gives a failed turn end with the reason", async () => {
    const { running, failures, items, state } = setup();
    failures.open = new Error("Cannot start the agent test: no such file or directory (ENOENT)");
    const id = await running();
    expect(state(id)).toBe("error");
    expect(items(id).at(-1)).toEqual(
      expect.objectContaining({
        outcome: "failed",
        error: "Cannot start the agent test: no such file or directory (ENOENT)",
      }),
    );
  });

  test("a turn that cannot start gives a failed turn end with the reason", async () => {
    const { running, failures, items, state } = setup();
    failures.turn = new Error("The agent refused the message");
    const id = await running();
    expect(state(id)).toBe("error");
    expect(items(id).at(-1)).toEqual(
      expect.objectContaining({ outcome: "failed", error: "The agent refused the message" }),
    );
  });

  test.each([
    [{ code: 1, signal: null }, "The agent stopped unexpectedly with exit code 1"],
    [{ code: null, signal: "SIGSEGV" }, "The agent stopped unexpectedly with signal SIGSEGV"],
    [
      { code: null, signal: "SIGKILL" },
      "The agent was stopped from outside, most likely because the computer ran out of memory (signal SIGKILL)",
    ],
    [
      { code: 137, signal: null },
      "The agent was stopped from outside, most likely because the computer ran out of memory (exit code 137)",
    ],
  ])(
    "an agent whose process ends during the turn gives a failed turn end: %j",
    async (exit, error) => {
      const { running, report, items, state, sessions, opened } = setup();
      const id = await running();
      addOpenItems(report);
      report({ type: "exited", ...exit });
      expect(state(id)).toBe("error");
      expectClosed(items(id), 0);
      expect(items(id).at(-1)).toEqual(expect.objectContaining({ outcome: "failed", error }));
      sessions.send({ session: id, text: "again" });
      await tick();
      expect(opened).toHaveLength(2);
    },
  );

  test("an agent whose process ends between turns is opened again by the next send, and nothing is recorded", async () => {
    const { running, report, items, sessions, opened } = setup();
    const id = await running();
    report({ type: "turn-ended", outcome: "done" });
    report({ type: "exited", code: 0, signal: null });
    expect(items(id)).toHaveLength(1);
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(opened).toHaveLength(2);
    expect(opened[1]?.turns).toEqual(["again"]);
  });

  describe("a message sent to an agent whose process has ended", () => {
    const exited = { type: "exited", code: 1, signal: null } as const;

    const noUsage = {
      type: "usage",
      model: null,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: null,
      cost: null,
    } as const;

    async function sentAgain() {
      const run = setup();
      const id = await run.running();
      run.report({ type: "turn-ended", outcome: "done" });
      run.sessions.send({ session: id, text: "again" });
      await tick();
      expect(run.opened).toHaveLength(1);
      return { ...run, id };
    }

    test.each<[string, AdapterEvent[]]>([
      ["the exit alone", [exited]],
      [
        "a failure it says the agent did not take, and the exit",
        [{ type: "turn-ended", outcome: "failed", error: "Lost", untaken: true }, exited],
      ],
      ["its context and the exit", [{ type: "context", used: 1, limit: 2 }, exited]],
      ["totals of earlier turns and the exit", [{ ...noUsage, totalsOnly: true }, exited]],
    ])("goes to a new agent once, after %s", async (_, events) => {
      const { id, report, items, state, opened } = await sentAgain();
      for (const event of events) report(event);
      await tick();
      expect(opened).toHaveLength(2);
      expect(opened[1]?.turns).toEqual(["again"]);
      expect(state(id)).toBe("working");
      expect(items(id).map((item) => item.kind)).toEqual(["user", "user"]);

      report(exited);
      await tick();
      expect(opened).toHaveLength(2);
      expect(state(id)).toBe("error");
      expect(items(id).at(-1)).toMatchObject({ kind: "turn-end", outcome: "failed" });
    });

    test("is not sent again once the agent reacted to it", async () => {
      const { id, report, state, opened } = await sentAgain();
      report({ type: "item-added", key: "m", content: message("Partly") });
      report(exited);
      await tick();
      expect(opened).toHaveLength(1);
      expect(state(id)).toBe("error");
    });

    test("is not sent again after a stop", async () => {
      const { id, report, state, sessions, opened } = await sentAgain();
      const stopping = sessions.stop({ session: id });
      report(exited);
      await stopping;
      await tick();
      expect(opened).toHaveLength(1);
      expect(state(id)).toBe("stopped");
    });

    test("a steered message goes along to the new agent", async () => {
      const { id, report, sessions, opened } = await sentAgain();
      sessions.send({ session: id, text: "and this", delivery: "steer" });
      report(exited);
      await tick();
      expect(opened[1]?.turns).toEqual(["again"]);
      expect(opened[1]?.steers.map((steer) => steer.text)).toEqual(["and this"]);
    });
  });

  test("a turn cut by a server stop or crash is recorded as interrupted at the next start", async () => {
    const first = setup();
    const id = await first.running();
    first.report({ type: "item-added", key: "m", content: message("Partly") });
    first.report({
      type: "item-added",
      key: "t",
      content: { kind: "thinking", text: "Hm", streaming: true },
    });
    first.report({ type: "item-added", key: "c", content: runningCommand });
    first.report({ type: "item-added", key: "d", content: message("Finished", false) });
    first.clock.advance(batchMs);
    await first.sessions.close();
    expect(first.last().closes).toBe(1);
    expect(first.state(id)).toBe("working");

    const next = setup({ db: first.db, clock: first.clock });
    expect(next.logs).toContain(`Recorded the turn of session ${id} as interrupted`);
    expect(next.state(id)).toBe("stopped");
    const list = next.items(id);
    expect(list.map((item) => item.kind)).toEqual([
      "user",
      "agent",
      "thinking",
      "tool",
      "agent",
      "turn-end",
    ]);
    expectClosed(list, null);
    expect(list[4]).toMatchObject({ text: "Finished", rev: list[4]?.seq });
    expect(list.at(-1)).toEqual(expect.objectContaining({ outcome: "interrupted" }));
    const revs = list.map((item) => item.rev);
    expect(new Set(revs).size).toBe(revs.length);
    next.sessions.send({ session: id, text: "again" });
    expect(next.items(id).at(-1)).toMatchObject({ kind: "user", seq: Math.max(...revs) + 1 });
  });
});

describe("batching", () => {
  test("many appends within 100 milliseconds give one version", async () => {
    const { running, report, clock, items } = setup();
    const id = await running();
    report({ type: "item-added", key: "m", content: message("") });
    clock.advance(batchMs);
    const first = items(id)[1];
    expect(first).toMatchObject({ text: "", seq: 2, rev: 2 });
    for (let index = 0; index < 50; index++) {
      report({ type: "text-appended", key: "m", text: `${index} ` });
      clock.advance(1);
    }
    expect(items(id)[1]).toEqual(first);
    clock.advance(batchMs);
    const second = items(id)[1];
    expect(second).toMatchObject({ seq: 2, rev: 3 });
    expect((second as KnownItem & { kind: "agent" }).text).toBe(
      Array.from({ length: 50 }, (_, index) => `${index} `).join(""),
    );
  });

  test("an item over 256 KiB gets at most one version a second, except the version that ends it", async () => {
    const { running, report, clock, items } = setup();
    const id = await running();
    report({ type: "item-added", key: "c", content: runningCommand });
    report({ type: "text-appended", key: "c", text: "o".repeat(300 * 1024) });
    clock.advance(batchMs);
    const revs = [items(id)[1]?.rev];
    for (let step = 0; step < 30; step++) {
      report({ type: "text-appended", key: "c", text: "o".repeat(1024) });
      clock.advance(100);
      revs.push(items(id)[1]?.rev);
    }
    const changes = revs.filter((rev, index) => index > 0 && rev !== revs[index - 1]).length;
    expect(changes).toBeGreaterThanOrEqual(2);
    expect(changes).toBeLessThanOrEqual(3);
    report({ type: "text-appended", key: "c", text: "end" });
    clock.advance(10);
    report({
      type: "item-changed",
      key: "c",
      content: {
        ...runningCommand,
        status: "done",
        tool: { ...commandTool, output: "all of it", exitCode: 0 },
      },
    });
    clock.advance(batchMs);
    expect(items(id)[1]).toMatchObject({ status: "done", tool: { output: "all of it" } });
  });

  test("revs follow the order of the reported changes", async () => {
    const { running, report, clock, items } = setup();
    const id = await running();
    report({ type: "item-added", key: "a", content: message("A") });
    report({ type: "item-added", key: "b", content: message("B") });
    report({ type: "text-appended", key: "b", text: "b" });
    report({ type: "text-appended", key: "a", text: "a" });
    clock.advance(batchMs);
    let [, a, b] = items(id);
    expect([a?.seq, a?.rev, b?.seq, b?.rev]).toEqual([2, 2, 3, 3]);
    report({ type: "text-appended", key: "b", text: "b" });
    report({ type: "text-appended", key: "a", text: "a" });
    clock.advance(batchMs);
    [, a, b] = items(id);
    expect([b?.rev, a?.rev]).toEqual([4, 5]);
    expect(a).toMatchObject({ text: "Aaa", seq: 2 });
  });

  test("a message that passes 1 MiB goes on in a new item, and later text goes to it", async () => {
    const { running, report, clock, items, db } = setup();
    const id = await running();
    report({ type: "item-added", key: "m", content: message("") });
    const piece = "x".repeat(64 * 1024);
    for (let index = 0; index < 24; index++)
      report({ type: "text-appended", key: "m", text: piece });
    report({ type: "text-appended", key: "m", text: "tail" });
    clock.advance(largeItemIntervalMs);
    const [, first, second] = items(id) as (KnownItem & { kind: "agent" })[];
    expect(first?.streaming).toBe(false);
    expect(second?.streaming).toBe(true);
    expect((first?.text ?? "") + (second?.text ?? "")).toBe(`${piece.repeat(24)}tail`);
    report({
      type: "item-changed",
      key: "m",
      content: message(`${piece.repeat(24)}tail and the end`, false),
    });
    clock.advance(batchMs);
    const [, , last] = items(id) as (KnownItem & { kind: "agent" })[];
    expect(last).toMatchObject({ streaming: false, seq: second?.seq });
    expect((first?.text ?? "") + (last?.text ?? "")).toBe(`${piece.repeat(24)}tail and the end`);
    for (const row of db.prepare("SELECT body FROM timeline_items").all()) {
      expect(Buffer.byteLength(String(row.body))).toBeLessThanOrEqual(maxItemBytes);
    }
  });
});

describe("dropped events", () => {
  async function prepared() {
    const context = setup();
    const { running, report, clock } = context;
    const id = await running();
    report({
      type: "item-added",
      key: "read",
      content: {
        kind: "tool",
        tool: { kind: "read", path: "a", lines: null },
        status: "running",
        duration: null,
      },
    });
    report({ type: "item-added", key: "done", content: message("Finished", false) });
    report({ type: "item-added", key: "command", content: runningCommand });
    report({
      type: "item-changed",
      key: "command",
      content: { ...runningCommand, status: "done" },
    });
    clock.advance(batchMs);
    return { ...context, id };
  }

  test("each event the server cannot apply is dropped and logged, and nothing is stored", async () => {
    const cases: [AdapterEvent, string][] = [
      [
        { type: "item-added", key: "x", content: { kind: "agent", text: 42 } },
        "an item that fails its schema",
      ],
      [
        { type: "item-added", key: "x", content: { kind: "picture" } },
        "an item that fails its schema",
      ],
      [
        { type: "item-added", key: "x", content: { kind: "user", text: "hi" } },
        "an item of the kind user, which only the server adds",
      ],
      [
        { type: "item-added", key: "x", content: { kind: "turn-end", outcome: "stopped" } },
        "an item of the kind turn-end, which only the server adds",
      ],
      [
        {
          type: "item-added",
          key: "x",
          content: {
            kind: "request",
            request: "r1",
            details: {
              kind: "question",
              questions: [
                { text: "Go?", header: null, options: [], multiple: false, written: true },
              ],
            },
            outcome: "open",
          },
        },
        "an item of the kind request, which only the server adds",
      ],
      [
        { type: "item-added", key: "done", content: message("Again") },
        "an item added with a key already in use",
      ],
      [
        { type: "item-changed", key: "nobody", content: message("Hi") },
        "a change for a key it does not know",
      ],
      [
        { type: "text-appended", key: "nobody", text: "Hi" },
        "text appended for a key it does not know",
      ],
      [
        { type: "item-changed", key: "done", content: message("Rewritten") },
        "a change to an item that is no longer running or streaming",
      ],
      [
        { type: "item-changed", key: "command", content: runningCommand },
        "a change to an item that is no longer running or streaming",
      ],
      [
        { type: "text-appended", key: "done", text: "more" },
        "text appended to an item that is no longer running or streaming",
      ],
      [
        { type: "text-appended", key: "read", text: "more" },
        "text appended to an item with no growing text",
      ],
      [
        { type: "item-changed", key: "read", content: message("Hi") },
        "a change to another kind of item",
      ],
      [
        { type: "item-changed", key: "read", content: { ...runningCommand } },
        "a change to another kind of item",
      ],
    ];
    for (const part of [cases.slice(0, 7), cases.slice(7)]) {
      const { id, report, dropped, clock, items } = await prepared();
      const before = items(id);
      for (const [event, reason] of part) {
        const count = dropped(id).length;
        report(event);
        expect(dropped(id).slice(count), JSON.stringify(event)).toEqual([
          `Dropped an event of session ${id}: ${reason}`,
        ]);
      }
      clock.advance(batchMs);
      expect(items(id)).toEqual(before);
    }
  });

  test("each event while no turn runs is dropped and logged, and nothing is stored", async () => {
    const { id, report, dropped, clock, items } = await prepared();

    report({ type: "turn-ended", outcome: "done" });
    const settled = items(id);
    for (const [event, reason] of [
      [
        { type: "item-added", key: "late", content: message("Late") },
        "an item event while no turn runs",
      ],
      [{ type: "text-appended", key: "read", text: "late" }, "an item event while no turn runs"],
      [{ type: "turn-ended", outcome: "done" }, "a turn end while no turn runs"],
    ] as [AdapterEvent, string][]) {
      const count = dropped(id).length;
      report(event);
      expect(dropped(id).slice(count)).toEqual([`Dropped an event of session ${id}: ${reason}`]);
    }
    clock.advance(batchMs);
    expect(items(id)).toEqual(settled);
  });

  test("1,000 drops in one turn give 10 log lines and one with the count of the other 990", async () => {
    const { running, report, logs } = setup();
    const id = await running();
    for (let index = 0; index < 1000; index++) {
      report({ type: "text-appended", key: "nobody", text: "Hi" });
    }
    const lines = () => logs.filter((line) => line.startsWith("Dropped "));
    expect(lines()).toHaveLength(10);
    report({ type: "turn-ended", outcome: "done" });
    expect(lines()).toHaveLength(11);
    expect(lines().at(-1)).toBe(
      `Dropped 990 more events of session ${id}, past the first 10 it logged`,
    );
  });

  test("no item content and no message text reach the log", async () => {
    const { running, report, logs, clock } = setup();
    await running("A secret message");
    report({ type: "item-added", key: "m", content: message("Secret content") });
    report({
      type: "item-added",
      key: "x",
      content: { kind: "agent", text: "Secret bad content" },
    });
    report({ type: "turn-ended", outcome: "failed", error: "Secret error" });
    clock.advance(batchMs);
    expect(logs.join("\n")).not.toMatch(/Secret/);
  });
});

describe("paging", () => {
  test("a page whose items would pass 8 MiB holds fewer than 50 items, and older is true", async () => {
    const { running, report, clock, sessions } = setup();
    const id = await running();
    for (let index = 0; index < 12; index++) {
      report({
        type: "item-added",
        key: `m${index}`,
        content: message("x".repeat(1000 * 1024), false),
      });
    }
    report({ type: "turn-ended", outcome: "done" });
    clock.advance(batchMs);
    const page = sessions.fetch({ session: id });
    expect(page.items.length).toBeLessThan(50);
    expect(page.items.length).toBeGreaterThan(1);
    expect(page.older).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(page.items))).toBeLessThanOrEqual(maxPageBytes);
    expect(page.items.at(-1)?.seq).toBe(13);
    const rest = sessions.fetch({ session: id, before: page.items[0]?.seq });
    expect(rest.items.length + page.items.length).toBe(13);
    expect(rest.older).toBe(false);
  });

  test("before 1, or a session with no items, gives an empty page", () => {
    const { sessions } = setup();
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    expect(sessions.fetch({ session: id })).toEqual({ items: [], older: false });
    sessions.send({ session: id, text: "hi" });
    expect(sessions.fetch({ session: id, before: 1 })).toEqual({ items: [], older: false });
    expect(
      (sessions.fetch({ session: id }).items as TimelineItem[]).map((item) => item.seq),
    ).toEqual([1]);
  });
});

test("a session starts also when its tools could not be prepared", async () => {
  const { running, opened, logs, state } = setup({
    capabilities: { relayedServers: true },
    prepareTools: () => Promise.reject(new Error("spawn EAGAIN")),
  });
  const id = await running();
  expect(opened).toHaveLength(1);
  expect(state(id)).toBe("working");
  expect(logs).toContain("Could not prepare the tools of a session: spawn EAGAIN");
});

test("only the end of a committed turn triggers the pull request refresh", async () => {
  const ends: string[] = [];
  const { running, report, sessions, clock, state, db } = setup({
    turnEnded: (id) => {
      expect(db.isTransaction).toBe(false);
      expect(db.prepare("SELECT state FROM sessions WHERE id=?").get(id)?.state).toBe("done");
      ends.push(id + " " + state(id));
    },
  });
  const id = await running();
  sessions.setHold(id, { reason: "Waiting", until: clock.now() + 100 });
  report({ type: "turn-ended", outcome: "done" });
  expect(ends).toEqual([id + " working"]);
  clock.advance(100);
  expect(state(id)).toBe("done");
  expect(ends).toHaveLength(1);
});

describe("stopping the server", () => {
  test("close commits what waits, closes every adapter, and ignores what they report after", async () => {
    const { running, report, sessions, last, items, state, clock } = setup();
    const id = await running();
    report({ type: "item-added", key: "m", content: message("Waiting") });
    await sessions.close();
    expect(last().closes).toBe(1);
    expect(items(id)[1]).toMatchObject({ text: "Waiting", streaming: true });
    report({ type: "turn-ended", outcome: "done" });
    clock.advance(largeItemIntervalMs);
    expect(state(id)).toBe("working");
  });
});

describe("a failed turn with no error text", () => {
  test.each([undefined, "   "])("the turn end says no reason was given: %j", async (error) => {
    const { running, report, items, state } = setup();
    const id = await running();
    report({
      type: "turn-ended",
      outcome: "failed",
      ...(error === undefined ? {} : { error }),
    } as AdapterEvent);
    expect(state(id)).toBe("error");
    expect(items(id).at(-1)).toEqual(
      expect.objectContaining({ kind: "turn-end", outcome: "failed", error: noErrorGiven }),
    );
  });
});

describe("database errors", () => {
  const readOnly = (db: DatabaseSync) => db.exec("PRAGMA query_only = ON");

  test("a stop while the agent opens, with a database that cannot be written, is escalated", async () => {
    const { sessions, failures, failed, db, state, directory } = setup();
    let release = () => {};
    failures.hold = new Promise<void>((resolve) => (release = resolve));
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    sessions.send({ session: id, text: "go" });
    await tick();
    const stopping = sessions.stop({ session: id });
    readOnly(db);
    const seq = directory.seq;
    release();
    await tick();
    await tick();
    expect(failed).toHaveLength(1);
    expect(isStorageError(failed[0])).toBe(true);
    expect(state(id)).toBe("working");
    expect(directory.seq).toBe(seq);
    expect(refusalOf(() => sessions.send({ session: id, text: "again" }))).toMatchObject({
      code: "session_busy",
    });
    void stopping;
  });

  test("a turn end reported to a database that cannot be written is escalated, not thrown into the adapter", async () => {
    const { running, report, failed, db } = setup();
    await running();
    readOnly(db);
    expect(() => report({ type: "turn-ended", outcome: "done" })).not.toThrow();
    expect(failed).toHaveLength(1);
  });

  const refuseItems = (db: DatabaseSync) =>
    db.exec(
      "CREATE TEMP TRIGGER refuse BEFORE INSERT ON timeline_items BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );

  test("a message whose transaction fails with any error is escalated as well as thrown, since the timeline's seq went past what was published", () => {
    const { sessions, failed, db } = setup();
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    refuseItems(db);
    let thrown: unknown;
    try {
      sessions.send({ session: id, text: "go" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(isStorageError(thrown)).toBe(false);
    expect(failed).toEqual([thrown]);
  });
});

describe("the agent's reference", () => {
  const stored = (db: DatabaseSync, id: string) =>
    (
      db.prepare("SELECT agent_reference AS reference FROM sessions WHERE id = ?").get(id) as {
        reference: string | null;
      }
    ).reference;

  async function withReference(reference = "ref-one") {
    const test = setup();
    const id = await test.running();
    test.report({ type: "reference", reference });
    test.report({ type: "turn-ended", outcome: "done" });
    return { ...test, id };
  }

  test("a reference is stored once, in the database, and logged without its value", async () => {
    const { id, db, logs, report } = await withReference("secret-value");
    expect(stored(db, id)).toBe("secret-value");
    expect(logs).toContain(`Stored the agent's reference for session ${id}`);
    expect(logs.some((line) => line.includes("secret-value"))).toBe(false);
    report({ type: "reference", reference: "another" });
    expect(stored(db, id)).toBe("secret-value");
    expect(logs.filter((line) => line.startsWith("Dropped an event of session"))).toHaveLength(1);
  });

  test("a new reference from a later adapter session replaces the stored one", async () => {
    const { id, sessions, report, db } = await withReference();
    report({ type: "exited", code: 0, signal: null });
    sessions.send({ session: id, text: "again" });
    await tick();
    report({ type: "reference", reference: "ref-two" });
    expect(stored(db, id)).toBe("ref-two");
  });

  test("a reset replaces only the active conversation and survives a restart", async () => {
    const first = await withReference();
    first.report({ type: "reference", replaces: "ref-one", reference: "ref-two" });
    first.report({ type: "reference", replaces: "ref-one", reference: "stale" });
    expect(stored(first.db, first.id)).toBe("ref-two");
    await first.sessions.close();
    const second = setup({ db: first.db, clock: first.clock });
    second.sessions.send({ session: first.id, text: "again" });
    await tick();
    expect(second.last().options.reference).toBe("ref-two");
  });

  test.each([
    ["over 1,024 code points", "🐋".repeat(1025)],
    ["not a string", 42],
  ])(
    "a reference that is %s is dropped and logged, and a valid one is still taken",
    async (_, bad) => {
      const { running, report, db, dropped, logs } = setup();
      const id = await running();
      report({ type: "reference", reference: bad as string });
      expect(stored(db, id)).toBeNull();
      expect(dropped(id)).toHaveLength(1);
      report({ type: "reference", reference: "🐋".repeat(1024) });
      expect(stored(db, id)).toBe("🐋".repeat(1024));
      expect(logs).toContain(`Stored the agent's reference for session ${id}`);
    },
  );

  test("open gets the stored reference after the process crashed during a turn", async () => {
    const { running, report, sessions, last, state } = setup();
    const id = await running();
    report({ type: "reference", reference: "ref-one" });
    report({ type: "exited", code: 1, signal: null });
    expect(state(id)).toBe("error");
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(last().options.reference).toBe("ref-one");
  });

  test("open gets the stored reference after the server stopped and a new one started on the database", async () => {
    const first = await withReference();
    await first.sessions.close();
    const second = setup({ db: first.db, clock: first.clock });
    second.sessions.send({ session: first.id, text: "again" });
    await tick();
    expect(second.last().options.reference).toBe("ref-one");
  });

  test("a conversation that is gone clears the reference, fails the turn, and closes the agent", async () => {
    const { running, report, sessions, db, logs, items, state, last, opened } = setup();
    const id = await running();
    report({ type: "reference", reference: "ref-one" });
    const [adapter] = opened;
    report({ type: "conversation-gone" });
    expect(stored(db, id)).toBeNull();
    expect(logs).toContain(
      `Cleared the agent's reference for session ${id}: the agent could not find its conversation`,
    );
    expect(state(id)).toBe("error");
    expect(items(id).at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "failed",
      error: conversationGoneText,
    });
    expect(adapter?.closes).toBe(1);
    adapter?.options.report({ type: "exited", code: 0, signal: null });
    adapter?.options.report({ type: "turn-ended", outcome: "done" });
    expect(opened).toHaveLength(1);
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(opened).toHaveLength(2);
    expect(last().options.reference).toBeUndefined();
  });
});

describe("closing an idle agent", () => {
  const idleLines = (logs: string[]) => logs.filter((line) => line.startsWith("Closed the agent"));

  test("a conversation that cannot reopen survives an idle break", async () => {
    const { manual, running, report, clock, opened, sessions } = setup();
    manual.canResume = false;
    const session = await running();
    report({ type: "turn-ended", outcome: "done" });
    clock.advance(idleCloseMs * 2);
    expect(opened[0]?.closes).toBe(0);
    sessions.send({ session, text: "again" });
    await tick();
    expect(opened[0]?.turns).toEqual(["go", "again"]);
  });

  async function afterTurn() {
    const test = setup();
    const id = await test.running();
    test.report({ type: "reference", reference: "ref-one" });
    test.report({ type: "turn-ended", outcome: "done" });
    return { ...test, id };
  }

  test("an idle close can report a save warning without ending a new turn", async () => {
    const { id, clock, failures, sessions, last, state, items } = await afterTurn();
    const { report } = last().options;
    let finish!: () => void;
    failures.holdClose = new Promise<void>((resolve) => {
      finish = resolve;
    });
    clock.advance(idleCloseMs);
    sessions.send({ session: id, text: "again" });
    await tick();
    const notice = "Could not save the conversation.";
    report({ type: "exited", code: 0, signal: null, notice });
    finish();
    await tick();
    expect(items(id).at(-1)).toMatchObject({ kind: "notice", text: notice });
    expect(state(id)).toBe("working");
    expect(last().turns).toEqual(["again"]);
    report({ type: "exited", code: 0, signal: null, notice: "Too late" });
    expect(items(id).at(-1)).toMatchObject({ text: notice });
  });

  test("the agent is closed once the time has passed after a turn, with no change to the session", async () => {
    const { id, clock, opened, logs, items, state, sessions, last } = await afterTurn();
    const before = items(id);
    clock.advance(idleCloseMs - 1);
    expect(opened[0]?.closes).toBe(0);
    clock.advance(1);
    expect(opened[0]?.closes).toBe(1);
    expect(idleLines(logs)).toEqual([
      `Closed the agent of session ${id}: it was idle after its turn ended`,
    ]);
    expect(items(id)).toEqual(before);
    expect(state(id)).toBe("done");
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(opened).toHaveLength(2);
    expect(last().options.reference).toBe("ref-one");
  });

  test("a new turn cancels the timer, and the turn's end starts it again", async () => {
    const { id, clock, opened, sessions, report, logs } = await afterTurn();
    clock.advance(idleCloseMs - 1);
    sessions.send({ session: id, text: "again" });
    await tick();
    clock.advance(idleCloseMs * 2);
    expect(opened[0]?.closes).toBe(0);
    report({ type: "turn-ended", outcome: "done" });
    clock.advance(idleCloseMs - 1);
    expect(opened[0]?.closes).toBe(0);
    clock.advance(1);
    expect(opened[0]?.closes).toBe(1);
    expect(idleLines(logs)).toHaveLength(1);
  });

  test("nothing from the closed agent counts, and a process that exited earlier is not closed again", async () => {
    const { clock, opened, report, logs } = await afterTurn();
    report({ type: "exited", code: 0, signal: null });
    clock.advance(idleCloseMs);
    expect(idleLines(logs)).toEqual([]);
    expect(opened[0]?.closes).toBe(0);
  });
});

test("a setup update is blocked only by a running turn of the same agent", async () => {
  const { sessions, running, report } = setup();
  expect(sessions.hasRunningTurn("test")).toBe(false);
  await running();
  expect(sessions.hasRunningTurn("test")).toBe(true);
  expect(sessions.hasRunningTurn("other")).toBe(false);
  report({ type: "turn-ended", outcome: "done" });
  expect(sessions.hasRunningTurn("test")).toBe(false);
});

test("a large answer keeps growing when the clock goes back", async () => {
  const { running, report, clock, items } = setup();
  const id = await running();
  const text = "x".repeat(300 * 1024);
  report({ type: "item-added", key: "m", content: message(text) });
  clock.advance(batchMs);
  clock.jump(-3_600_000);
  report({ type: "text-appended", key: "m", text: "tail" });
  clock.advance(largeItemIntervalMs);
  expect(items(id)[1]).toMatchObject({ text: expect.stringMatching(/tail$/), streaming: true });
});
