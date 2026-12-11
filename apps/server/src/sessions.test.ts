import type { DatabaseSync } from "node:sqlite";
import {
  encodeMessage,
  maxFrameLength,
  maxItemBytes,
  maxPageBytes,
  type Entity,
  type KnownItem,
  type SessionState,
  type TimelineItem,
} from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { Directory } from "./directory.ts";
import { MethodError } from "./method-error.ts";
import { maxProjects } from "./projects.ts";
import { isStorageError } from "./database.ts";
import {
  conversationGoneText,
  idleCloseMs,
  maxSessions,
  noErrorGiven,
  Sessions,
  stopTimeoutMs,
} from "./sessions.ts";
import { manyChanges } from "./test-adapters.ts";
import { memoryDatabase } from "./test-connection.ts";
import { batchMs, largeItemIntervalMs } from "./timeline.ts";
import { MemoryProcesses, TestClock, testAdapter } from "./test-sessions.ts";

const projectId = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";

const agentEnvironment = { PATH: "/usr/bin", LANG: "en_GB.UTF-8" };

/** Lets queued work run: the turn starts after the reply to a send. */
const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup(options: { db?: DatabaseSync; clock?: TestClock; limit?: number } = {}) {
  const db = options.db ?? memoryDatabase();
  if (!options.db) {
    db.prepare("INSERT INTO projects (id, name, path) VALUES (?, ?, ?)").run(
      projectId,
      "api",
      "/srv/api",
    );
  }
  const clock = options.clock ?? new TestClock();
  const directory = new Directory();
  const logs: string[] = [];
  const raw: string[] = [];
  /** What the sessions escalated, which would end the server. */
  const failed: unknown[] = [];
  const test = testAdapter();
  const sessions = new Sessions({
    db,
    directory,
    adapters: [test.adapter],
    limit: options.limit ?? maxSessions,
    projectFolder: (id) => (id === projectId ? "/srv/api" : undefined),
    log: (line) => logs.push(line),
    rawLog: { write: (_, text) => raw.push(text) },
    environment: () => Promise.resolve(agentEnvironment),
    fail: (error) => failed.push(error),
    processes: new MemoryProcesses(),
    idleCloseMs,
    clock,
  });
  sessions.recover();
  sessions.load();
  const items = (id: string): KnownItem[] => sessions.fetch({ session: id }).items as KnownItem[];
  const state = (id: string): SessionState | undefined => directory.get("session", id)?.data.state;
  /** Starts a session and sends it a message, and waits until its turn has started. */
  const running = async (text = "go") => {
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    sessions.send({ session: id, text });
    await tick();
    return id;
  };
  const dropped = (id: string) =>
    logs.filter((line) => line.startsWith(`Dropped an event of session ${id}: `));
  return {
    db,
    clock,
    directory,
    logs,
    raw,
    failed,
    sessions,
    items,
    state,
    running,
    dropped,
    ...test,
  };
}

const message = (text: string, streaming = true) => ({
  kind: "agent",
  author: "Test agent",
  model: null,
  text,
  streaming,
});
const commandTool = {
  kind: "command",
  command: "make",
  output: null,
  outputTruncated: false,
  exitCode: null,
};
const runningCommand = { kind: "tool", tool: commandTool, status: "running", duration: null };

/** Reports a streaming message, streaming thinking and a running command. */
function addOpenItems(report: (event: AdapterEvent) => void): void {
  report({ type: "item-added", key: "m", content: message("Partly") });
  report({
    type: "item-added",
    key: "t",
    content: { kind: "thinking", text: "Hm", streaming: true },
  });
  report({ type: "item-added", key: "c", content: runningCommand });
}

/** The open items as a settled turn leaves them: finished, and a cancelled command. */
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

function refusalOf(call: () => unknown): { code: string; message: string } {
  try {
    call();
  } catch (error) {
    if (error instanceof MethodError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("The call did not fail");
}

describe("starting and sending", () => {
  test("a start puts an idle session in the directory, and a send makes it working with the user's message", async () => {
    const { sessions, directory, clock, items, opened } = setup();
    const { session } = sessions.start({ project: projectId, agent: "test" });
    expect(session.data).toEqual({
      project: projectId,
      agent: "test",
      title: "",
      state: "idle",
      created: clock.time,
      lastActivity: clock.time,
      request: null,
    });
    expect(directory.get("session", session.id)?.data).toEqual(session.data);
    // No process starts with the session.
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
    // The turn starts after the reply.
    expect(opened).toHaveLength(0);
    await tick();
    expect(opened[0]?.turns).toEqual(["Fix the build"]);
  });

  test("an unknown project, an unknown agent and one session past the limit are refused", () => {
    const { sessions } = setup({ limit: 2 });
    expect(refusalOf(() => sessions.start({ project: "nope", agent: "test" }))).toEqual({
      code: "not_found",
      message: 'No project has the id "nope"',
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

  test("the adapter opens with the server's agent environment", async () => {
    const { running, last } = setup();
    await running();
    expect(last().options.env).toEqual(agentEnvironment);
  });

  test("a send while working is refused with session_busy, and adds nothing", async () => {
    const { sessions, running, items } = setup();
    const id = await running();
    expect(refusalOf(() => sessions.send({ session: id, text: "again" }))).toMatchObject({
      code: "session_busy",
    });
    expect(items(id)).toHaveLength(1);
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
      projectFolder: () => "/srv/api",
      log: () => {},
      rawLog: { write: () => {} },
      environment: () => Promise.resolve({}),
      fail: (error) => {
        throw error;
      },
      processes: new MemoryProcesses(),
      idleCloseMs,
      clock: first.clock,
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
    // What the closed agent reports later is ignored.
    report({ type: "exited", code: null, signal: "SIGTERM" });
    expect(items(id).at(-1)).toEqual(expect.objectContaining({ outcome: "stopped" }));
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
    [{ code: null, signal: "SIGKILL" }, "The agent stopped unexpectedly with signal SIGKILL"],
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
      // The next send opens the agent again.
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
    // The server stops: what waits is committed and the session stays working.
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
    // How long a cut command ran is not known.
    expectClosed(list, null);
    expect(list[4]).toMatchObject({ text: "Finished", rev: list[4]?.seq });
    expect(list.at(-1)).toEqual(expect.objectContaining({ outcome: "interrupted" }));
    const revs = list.map((item) => item.rev);
    expect(new Set(revs).size).toBe(revs.length);
    // A send plays a new turn, with numbers after the ones before.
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
    // Nothing is committed before the batch is due, so a reader sees the version before.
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
    // 3 seconds give at most 3 more versions, a second apart.
    const changes = revs.filter((rev, index) => index > 0 && rev !== revs[index - 1]).length;
    expect(changes).toBeGreaterThanOrEqual(2);
    expect(changes).toBeLessThanOrEqual(3);
    // The version that ends it is not held back.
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
    // The new item passed 256 KiB, so its next version waits out the second.
    clock.advance(largeItemIntervalMs);
    const [, first, second] = items(id) as (KnownItem & { kind: "agent" })[];
    expect(first?.streaming).toBe(false);
    expect(second?.streaming).toBe(true);
    expect((first?.text ?? "") + (second?.text ?? "")).toBe(`${piece.repeat(24)}tail`);
    // The adapter's whole text goes on in the second item.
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

  test("new items that pass 4 MiB together are committed at once", async () => {
    const { running, report, items } = setup();
    const id = await running();
    for (let index = 0; index < 6; index++) {
      report({
        type: "item-added",
        key: `m${index}`,
        content: message("x".repeat(900 * 1024), false),
      });
    }
    expect(items(id).length).toBeGreaterThan(1);
  });
});

describe("dropped events", () => {
  /** A turn with a running read, a finished message and a finished command, all written. */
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
    // A turn logs its first 10 drops one by one, so the cases are played in two turns.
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

  test("drops between two turns are counted apart from the turns, until the next send", async () => {
    const { running, report, logs, sessions } = setup();
    const id = await running();
    report({ type: "item-added", key: "x", content: { kind: "picture" } });
    report({ type: "turn-ended", outcome: "done" });
    const lines = () => logs.filter((line) => line.startsWith("Dropped "));
    expect(lines()).toHaveLength(1);
    for (let index = 0; index < 12; index++) report({ type: "turn-ended", outcome: "done" });
    expect(lines()).toHaveLength(11);
    sessions.send({ session: id, text: "again" });
    expect(lines()).toHaveLength(12);
    expect(lines().at(-1)).toBe(
      `Dropped 2 more events of session ${id}, past the first 10 it logged`,
    );
  });

  test("a line the adapter cannot read counts as a dropped event, within the same limit", async () => {
    const { running, last, logs } = setup();
    const id = await running();
    for (let index = 0; index < 20; index++) last().options.drop("a line that is not an event");
    expect(logs.filter((line) => line.startsWith("Dropped "))).toEqual(
      Array.from(
        { length: 10 },
        () => `Dropped an event of session ${id}: a line that is not an event`,
      ),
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

describe("the directory's snapshot", () => {
  /** The longest path of one character that the rules allow, as in the projects' test. */
  function longestPath(character: string): string {
    let path = "";
    while (Buffer.byteLength(path) < 4095) {
      const room = Math.min(4095 - Buffer.byteLength(path) - 1, 255);
      const part = character.repeat(Math.floor(room / Buffer.byteLength(character)));
      if (part === "") break;
      path += `/${part}`;
    }
    return path;
  }

  test("1,000 projects and 2,000 sessions at their largest, each waiting on a request, fit in one frame", () => {
    expect(maxSessions).toBe(2000);
    const max = Number.MAX_SAFE_INTEGER;
    const uuid = (index: number) => `3b9e1f4a-62c8-4d0e-a7b5-${String(index).padStart(12, "0")}`;
    for (const character of ["\\", '"', "🐋"]) {
      const path = longestPath(character);
      const entities: Entity[] = [
        { kind: "machine", id: uuid(0), seq: max, data: { name: "🐋".repeat(255) } },
      ];
      for (let index = 0; index < maxProjects; index++) {
        entities.push({
          kind: "project",
          id: uuid(index),
          seq: max,
          data: { name: "🐋".repeat(100), path },
        });
      }
      for (let index = 0; index < maxSessions; index++) {
        entities.push({
          kind: "session",
          id: uuid(index),
          seq: max,
          data: {
            project: uuid(index % maxProjects),
            // The longest agent id; a title is empty in this version.
            agent: "a".repeat(64),
            title: "",
            state: "needs-you",
            created: max,
            lastActivity: max,
            request: { id: "r".repeat(64), kind: "question", at: max, seq: max },
          },
        });
      }
      const frame = encodeMessage({
        type: "reply",
        id: max,
        result: { epoch: "e".repeat(100), seq: max, reset: true, entities },
      });
      expect(frame.length, character).toBeLessThan(maxFrameLength);
    }
  });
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

describe("sizes of every kind, through the path that stores them", () => {
  const long = "x".repeat(200_000);
  const cut = `${"x".repeat(65_535)}…`;
  const output = "o".repeat(3 * 1024 * 1024);

  /** Every stored item of a session, read from the table, and the size of each. */
  function stored(db: DatabaseSync): { item: KnownItem; bytes: number }[] {
    return db
      .prepare("SELECT body FROM timeline_items ORDER BY seq")
      .all()
      .map((row) => ({
        item: JSON.parse(String(row.body)) as KnownItem,
        bytes: Buffer.byteLength(String(row.body)),
      }));
  }

  test("each kind is fitted when it is stored, the turn end among them", async () => {
    const { running, report, db } = setup();
    // The longest message a send takes, of characters that JSON writes as six bytes each.
    const userText = "\u0001".repeat(100_000);
    await running(userText);
    const done = (tool: object) => ({ kind: "tool", tool, status: "done", duration: 1 });
    const events: AdapterEvent[] = [
      { type: "item-added", key: "a", content: { ...message("Hi", false), author: long } },
      {
        type: "item-added",
        key: "t",
        content: { kind: "thinking", text: "t".repeat(1_500_000), streaming: false },
      },
      {
        type: "item-added",
        key: "command",
        content: done({
          kind: "command",
          command: long,
          output,
          outputTruncated: false,
          exitCode: 0,
        }),
      },
      { type: "item-added", key: "read", content: done({ kind: "read", path: long, lines: null }) },
      {
        type: "item-added",
        key: "search",
        content: done({
          kind: "search",
          query: long,
          path: long,
          results: 1,
          output,
          outputTruncated: false,
        }),
      },
      {
        type: "item-added",
        key: "fetch",
        content: done({ kind: "fetch", url: long, output, outputTruncated: false }),
      },
      {
        type: "item-added",
        key: "other",
        content: done({
          kind: "other",
          name: long,
          summary: long,
          input: long,
          output,
          outputTruncated: false,
        }),
      },
      {
        type: "item-added",
        key: "edit",
        content: done({
          kind: "edit",
          changes: [{ ...manyChanges(1)[0], path: long }, ...manyChanges(10_000)],
          changesOmitted: 0,
        }),
      },
      { type: "turn-ended", outcome: "failed", error: "e".repeat(5_000_000) },
    ];
    for (const event of events) report(event);
    const items = stored(db);
    for (const { bytes } of items) expect(bytes).toBeLessThanOrEqual(maxItemBytes);
    const [user, agent, thinking, more, command, read, search, fetch, other, edit, turnEnd] =
      items.map(({ item }) => item);
    expect(items).toHaveLength(11);
    expect(user).toMatchObject({ kind: "user", text: userText });
    expect(agent).toMatchObject({ kind: "agent", author: cut, text: "Hi" });
    expect(thinking).toMatchObject({ kind: "thinking", streaming: false });
    expect(more).toMatchObject({ kind: "thinking", streaming: false });
    expect(
      [thinking, more].map((item) => (item as KnownItem & { kind: "thinking" }).text).join(""),
    ).toBe("t".repeat(1_500_000));
    const tail = (item: KnownItem | undefined) => {
      const tool = (item as KnownItem & { kind: "tool" }).tool as { output: string };
      expect(output.endsWith(tool.output)).toBe(true);
      // What the other strings leave of the item goes to the output.
      expect(tool.output.length).toBeGreaterThan(700_000);
      return tool;
    };
    expect(command).toMatchObject({ tool: { command: cut, outputTruncated: true } });
    tail(command);
    expect(read).toMatchObject({ tool: { path: cut } });
    expect(search).toMatchObject({ tool: { query: cut, path: cut, outputTruncated: true } });
    tail(search);
    expect(fetch).toMatchObject({ tool: { url: cut, outputTruncated: true } });
    tail(fetch);
    expect(other).toMatchObject({
      tool: { name: cut, summary: cut, input: cut, outputTruncated: true },
    });
    tail(other);
    const changes = (edit as KnownItem & { kind: "tool" }).tool as {
      changes: { path: string; linesOmitted: number }[];
    };
    expect(changes.changes[0]?.path).toBe(cut);
    expect(changes.changes.some((change) => change.linesOmitted > 0)).toBe(true);
    expect(turnEnd).toEqual(
      expect.objectContaining({
        kind: "turn-end",
        outcome: "failed",
        error: `${"e".repeat(65_535)}…`,
      }),
    );
  });

  test("a turn that cannot start, with a very long reason, gets a turn end within the limits", async () => {
    const { running, failures, items } = setup();
    failures.turn = new Error("r".repeat(5_000_000));
    const id = await running();
    expect(items(id).at(-1)).toEqual(
      expect.objectContaining({ outcome: "failed", error: `${"r".repeat(65_535)}…` }),
    );
  });
});

describe("a failed turn with no error text", () => {
  test.each([undefined, "", "   "])("the turn end says no reason was given: %j", async (error) => {
    const { running, report, items, state } = setup();
    const id = await running();
    // An adapter outside the type, such as one that reads an agent's output, can leave it out.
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
  /** Makes every later write fail with a SQLite error, as a read-only file system would. */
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
    // The session is left as it was, and takes no message.
    expect(state(id)).toBe("working");
    expect(directory.seq).toBe(seq);
    expect(refusalOf(() => sessions.send({ session: id, text: "again" }))).toMatchObject({
      code: "session_busy",
    });
    void stopping;
  });

  test("a batch the timer commits, to a database that cannot be written, is escalated", async () => {
    const { running, report, failed, db, clock } = setup();
    await running();
    report({ type: "item-added", key: "m", content: message("Hi") });
    readOnly(db);
    clock.advance(batchMs);
    expect(failed).toHaveLength(1);
    expect(isStorageError(failed[0])).toBe(true);
  });

  test("a turn end reported to a database that cannot be written is escalated, not thrown into the adapter", async () => {
    const { running, report, failed, db } = setup();
    await running();
    readOnly(db);
    expect(() => report({ type: "turn-ended", outcome: "done" })).not.toThrow();
    expect(failed).toHaveLength(1);
  });

  test("an agent closed late, with a database that cannot be written, is escalated", async () => {
    const { running, sessions, failed, db, clock } = setup();
    const id = await running();
    void sessions.stop({ session: id });
    readOnly(db);
    clock.advance(stopTimeoutMs);
    expect(failed).toHaveLength(1);
  });

  /** Makes every later new item fail with an error the server would not exit for by itself. */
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

  test("a turn end whose settling fails with any error is escalated once, not thrown into the adapter", async () => {
    const { running, report, failed, db } = setup();
    await running();
    refuseItems(db);
    report({ type: "item-added", key: "m", content: message("Hi") });
    expect(() => report({ type: "turn-ended", outcome: "done" })).not.toThrow();
    expect(failed).toHaveLength(1);
    expect(isStorageError(failed[0])).toBe(false);
  });

  test("a batch the timer commits that fails with any error is escalated once", async () => {
    const { running, report, failed, db, clock } = setup();
    await running();
    refuseItems(db);
    report({ type: "item-added", key: "m", content: message("Hi") });
    clock.advance(batchMs);
    expect(failed).toHaveLength(1);
    expect(isStorageError(failed[0])).toBe(false);
  });

  test("what waits at a server stop, to a database that cannot be written, is escalated", async () => {
    const { running, report, sessions, failed, db } = setup();
    await running();
    report({ type: "item-added", key: "m", content: message("Hi") });
    readOnly(db);
    await sessions.close();
    expect(failed).toHaveLength(1);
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

  test("the same reference reported by a later adapter session is ignored without a log line", async () => {
    const { id, sessions, report, logs, failed, db } = await withReference();
    report({ type: "exited", code: 0, signal: null });
    sessions.send({ session: id, text: "again" });
    await tick();
    report({ type: "reference", reference: "ref-one" });
    expect(logs.filter((line) => line.startsWith("Stored the agent's reference"))).toHaveLength(1);
    expect(logs.filter((line) => line.startsWith("Dropped an event"))).toHaveLength(0);
    expect(failed).toEqual([]);
    expect(stored(db, id)).toBe("ref-one");
  });

  test("a new reference from a later adapter session replaces the stored one", async () => {
    const { id, sessions, report, db } = await withReference();
    report({ type: "exited", code: 0, signal: null });
    sessions.send({ session: id, text: "again" });
    await tick();
    report({ type: "reference", reference: "ref-two" });
    expect(stored(db, id)).toBe("ref-two");
  });

  test.each([
    ["over 1,024 characters", "r".repeat(1025)],
    ["over 1,024 code points", "🐋".repeat(1025)],
    ["empty", ""],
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

  test("open gets no reference at first, and none when the agent reported none", async () => {
    const { last, running } = setup();
    await running();
    expect(last().options.reference).toBeUndefined();
  });

  test("open gets the stored reference after the process exited between turns", async () => {
    const { id, sessions, report, last, state } = await withReference();
    report({ type: "exited", code: 0, signal: null });
    expect(state(id)).toBe("done");
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(last().options.reference).toBe("ref-one");
  });

  test("open gets the stored reference after a stop past 5 seconds", async () => {
    const { running, report, sessions, clock, last, state } = setup();
    const id = await running();
    report({ type: "reference", reference: "ref-one" });
    const stopping = sessions.stop({ session: id });
    clock.advance(stopTimeoutMs);
    await stopping;
    expect(state(id)).toBe("stopped");
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(last().options.reference).toBe("ref-one");
  });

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

  test("a conversation that is gone while a stop is asked for ends the turn as stopped", async () => {
    const { running, report, sessions, state, items } = setup();
    const id = await running();
    report({ type: "reference", reference: "ref-one" });
    const stopping = sessions.stop({ session: id });
    report({ type: "conversation-gone" });
    await stopping;
    expect(state(id)).toBe("stopped");
    expect(items(id).at(-1)).toMatchObject({ kind: "turn-end", outcome: "stopped" });
  });

  test("a database error while storing a reference is escalated", async () => {
    const { running, report, failed, db } = setup();
    await running();
    db.exec(
      "CREATE TEMP TRIGGER refuse BEFORE UPDATE OF agent_reference ON sessions BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    report({ type: "reference", reference: "ref-one" });
    expect(failed).toHaveLength(1);
  });

  test("a database error while clearing a reference is escalated", async () => {
    const { running, report, failed, db } = setup();
    await running();
    report({ type: "reference", reference: "ref-one" });
    db.exec(
      "CREATE TEMP TRIGGER refuse BEFORE UPDATE OF agent_reference ON sessions BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    report({ type: "conversation-gone" });
    expect(failed).toHaveLength(1);
  });
});

describe("closing an idle agent", () => {
  const idleLines = (logs: string[]) => logs.filter((line) => line.startsWith("Closed the agent"));

  async function afterTurn() {
    const test = setup();
    const id = await test.running();
    test.report({ type: "reference", reference: "ref-one" });
    test.report({ type: "turn-ended", outcome: "done" });
    return { ...test, id };
  }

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

  test("a stopped server leaves no timer to close the agent again", async () => {
    const { sessions, clock, opened } = await afterTurn();
    await sessions.close();
    clock.advance(idleCloseMs);
    expect(opened[0]?.closes).toBe(1);
  });
});

describe("requests", () => {
  const approval = (fields: Record<string, unknown> = {}) => ({
    kind: "approval",
    title: "Run a command",
    reason: null,
    subject: { kind: "command", command: "make" },
    choices: [
      { id: "yes", label: "Allow", allows: true },
      { id: "no", label: "Deny", allows: false },
    ],
    ...fields,
  });
  const questions = {
    kind: "question",
    questions: [
      {
        text: "Which one?",
        header: null,
        options: [
          { label: "first-option", description: null },
          { label: "second-option", description: null },
        ],
        multiple: false,
        written: true,
      },
      {
        text: "Which ones?",
        header: "Checks",
        options: [
          { label: "lint", description: null },
          { label: "tests", description: "The fast ones" },
        ],
        multiple: true,
        written: false,
      },
    ],
  };
  const allow = { kind: "approval", choice: "yes" } as const;

  async function asking(requests: Record<string, unknown>, options: { db?: DatabaseSync } = {}) {
    const context = setup(options);
    const id = await context.running();
    for (const [key, details] of Object.entries(requests)) {
      context.report({ type: "request", key, details: details as Record<string, unknown> });
    }
    const requestItems = () =>
      context.items(id).filter((item) => item.kind === "request") as Extract<
        KnownItem,
        { kind: "request" }
      >[];
    const requestId = (index = 0) => requestItems()[index]?.request as string;
    const data = () => context.directory.get("session", id)?.data;
    const answer = (request: string, answer: unknown) =>
      context.sessions.answer({ session: id, request, answer } as Parameters<
        Sessions["answer"]
      >[0]);
    return { ...context, id, requestItems, requestId, data, answer };
  }

  test("a request is added open, and makes the session needs-you with its summary", async () => {
    const { id, requestItems, data, sessions, clock, logs, state } = await asking({
      r: approval(),
    });
    const [item] = requestItems();
    expect(item).toMatchObject({ kind: "request", details: approval(), outcome: "open" });
    expect(item?.request).toMatch(/^[A-Za-z0-9-]{1,64}$/);
    expect(state(id)).toBe("needs-you");
    expect(data()?.request).toEqual({
      id: item?.request,
      kind: "approval",
      at: clock.time,
      seq: item?.seq,
    });
    const page = sessions.fetch({ session: id, before: (item?.seq ?? 0) + 1 });
    expect(page.items.at(-1)).toMatchObject({ kind: "request", request: item?.request });
    expect(logs).toContain(`Opened the approval ${item?.request} in session ${id}`);
  });

  test("an answer closes the request with the choice, sets working, and reaches the adapter after the reply", async () => {
    const { id, requestId, requestItems, answer, last, data, state, logs } = await asking({
      r: approval(),
    });
    const request = requestId();
    expect(answer(request, allow)).toEqual({});
    expect(last().answers).toEqual([]);
    expect(requestItems()[0]).toMatchObject({
      outcome: "answered",
      choice: { label: "Allow", allows: true },
    });
    expect(state(id)).toBe("working");
    expect(data()?.request).toBeNull();
    await tick();
    expect(last().answers).toEqual([{ key: "r", answer: allow }]);
    expect(logs).toContain(`Closed the approval ${request} in session ${id} as answered`);
    expect(logs.join("\n")).not.toMatch(/Allow|make|yes/);
  });

  test("a question is answered with its answers, or dismissed", async () => {
    const answered = await asking({ q: questions });
    const answers = [
      { chosen: ["first-option"], written: "and more" },
      { chosen: ["lint", "tests"], written: null },
    ];
    answered.answer(answered.requestId(), { kind: "question", answers });
    expect(answered.requestItems()[0]).toMatchObject({ outcome: "answered", answers });

    const dismissed = await asking({ q: questions });
    dismissed.answer(dismissed.requestId(), { kind: "question", answers: null });
    const [item] = dismissed.requestItems();
    expect(item).toMatchObject({ outcome: "dismissed" });
    expect(item).not.toHaveProperty("answers");
    expect(dismissed.state(dismissed.id)).toBe("working");
    await tick();
    expect(dismissed.last().answers).toEqual([
      { key: "q", answer: { kind: "question", answers: null } },
    ]);
  });

  test("a withdrawn request is cancelled, the adapter gets no answer, and the session works on", async () => {
    const { id, report, requestItems, requestId, answer, last, state, dropped } = await asking({
      r: approval(),
    });
    report({ type: "request-withdrawn", key: "r" });
    expect(requestItems()[0]).toMatchObject({ outcome: "cancelled" });
    expect(state(id)).toBe("working");
    expect(refusalOf(() => answer(requestId(), allow))).toMatchObject({
      code: "request_closed",
    });
    await tick();
    expect(last().answers).toEqual([]);
    expect(dropped(id)).toEqual([]);
  });

  test("requests answered in any order: the session's request names the oldest still open", async () => {
    const { id, requestId, answer, data, state } = await asking({ a: approval(), b: approval() });
    const [first, second] = [requestId(0), requestId(1)];
    expect(data()?.request?.id).toBe(first);
    answer(second, allow);
    expect(state(id)).toBe("needs-you");
    expect(data()?.request?.id).toBe(first);
    answer(first, allow);
    expect(state(id)).toBe("working");
    expect(data()?.request).toBeNull();
  });

  test.each([
    ["done", { type: "turn-ended", outcome: "done" }, "done"],
    ["failed", { type: "turn-ended", outcome: "failed", error: "Broke" }, "error"],
    ["interrupted", { type: "turn-ended", outcome: "interrupted" }, "stopped"],
    ["exited", { type: "exited", code: 1, signal: null }, "error"],
  ] as const)(
    "a turn that ends %s cancels every open request in the settling's one commit",
    async (_, end, endState) => {
      const { id, report, requestItems, sessions, state, data } = await asking({
        a: approval(),
        b: questions,
      });
      const changes: TimelineItem[][] = [];
      sessions.subscribe({ session: id }, (change) => changes.push(change.items));
      report(end as AdapterEvent);
      expect(requestItems().map((item) => item.outcome)).toEqual(["cancelled", "cancelled"]);
      expect(state(id)).toBe(endState);
      expect(data()?.request).toBeNull();
      expect(changes).toHaveLength(1);
      expect(changes[0]?.filter((item) => item.kind === "request")).toHaveLength(2);
    },
  );

  test("a stop cancels the open requests at once, then interrupts, and a later answer is refused", async () => {
    const { id, sessions, report, requestItems, requestId, answer, last, state, directory } =
      await asking({ r: approval() });
    const states: string[] = [];
    directory.subscribe(undefined, (change) => {
      for (const entity of change.entities) {
        if (entity.kind === "session" && entity.id === id) states.push(entity.data.state);
      }
    });
    const stopping = sessions.stop({ session: id });
    expect(requestItems()[0]).toMatchObject({ outcome: "cancelled" });
    expect(states).toEqual(["working"]);
    expect(last().interrupts).toBe(1);
    report({ type: "turn-ended", outcome: "interrupted" });
    await stopping;
    expect(state(id)).toBe("stopped");
    expect(refusalOf(() => answer(requestId(), allow))).toMatchObject({
      code: "request_closed",
    });
    await tick();
    expect(last().answers).toEqual([]);
  });

  test("a request open when the server stops is cancelled at the next start, with an interrupted turn", async () => {
    const first = await asking({ r: approval() });
    const request = first.requestId();
    await first.sessions.close();
    expect(first.state(first.id)).toBe("needs-you");

    const next = setup({ db: first.db, clock: first.clock });
    expect(next.state(first.id)).toBe("stopped");
    expect(next.directory.get("session", first.id)?.data.request).toBeNull();
    const list = next.items(first.id);
    expect(list.find((item) => item.kind === "request")).toMatchObject({ outcome: "cancelled" });
    expect(list.at(-1)).toMatchObject({ kind: "turn-end", outcome: "interrupted" });
    expect(next.logs).toContain(
      `Closed the approval ${request} in session ${first.id} as cancelled`,
    );
  });

  test("a session waiting on a request counts as running: a send is busy, and the idle close waits", async () => {
    const { id, sessions, clock, last } = await asking({ r: approval() });
    expect(refusalOf(() => sessions.send({ session: id, text: "again" }))).toMatchObject({
      code: "session_busy",
    });
    clock.advance(idleCloseMs * 2);
    expect(last().closes).toBe(0);
  });

  describe("checking an answer", () => {
    test.each([
      ["an answer of the other kind", allow],
      ["a choice the approval does not offer", { kind: "approval", choice: "maybe" }],
    ])("an approval refuses %s, and stays open", async (_, given) => {
      const { requestId, requestItems, answer, last } = await asking({ r: approval() });
      const refused = refusalOf(() =>
        answer(requestId(), given === allow ? { kind: "question", answers: null } : given),
      );
      expect(refused.code).toBe("invalid_params");
      expect(refused.message).not.toContain("maybe");
      expect(requestItems()[0]).toMatchObject({ outcome: "open" });
      await tick();
      expect(last().answers).toEqual([]);
    });

    const fitting = [
      { chosen: ["first-option"], written: null },
      { chosen: ["lint"], written: null },
    ];
    test.each([
      ["an approval's answer", allow],
      ["too few entries", [fitting[0]]],
      ["too many entries", [...fitting, fitting[1]]],
      ["a label not among its options", [{ chosen: ["secret-label"], written: null }, fitting[1]]],
      ["a label twice", [fitting[0], { chosen: ["lint", "lint"], written: null }]],
      [
        "two labels where one is allowed",
        [{ chosen: ["first-option", "second-option"], written: null }, fitting[1]],
      ],
      [
        "a written answer where none is allowed",
        [fitting[0], { chosen: [], written: "secret text" }],
      ],
      ["an empty entry", [{ chosen: [], written: null }, fitting[1]]],
    ])("a question refuses %s, without quoting it, and stays open", async (_, given) => {
      const { requestId, requestItems, answer, last } = await asking({ q: questions });
      const refused = refusalOf(() =>
        answer(requestId(), Array.isArray(given) ? { kind: "question", answers: given } : given),
      );
      expect(refused.code).toBe("invalid_params");
      expect(refused.message).not.toMatch(/secret|first-option|second-option|lint/);
      expect(requestItems()[0]).toMatchObject({ outcome: "open" });
      await tick();
      expect(last().answers).toEqual([]);
    });

    test.each([
      [
        "one option and a written answer",
        [{ chosen: ["first-option"], written: "also" }, fitting[1]],
      ],
      ["only a written answer", [{ chosen: [], written: "my own" }, fitting[1]]],
      [
        "several options where several are allowed",
        [fitting[0], { chosen: ["lint", "tests"], written: null }],
      ],
    ])("a question takes %s", async (_, given) => {
      const { requestId, requestItems, answer } = await asking({ q: questions });
      answer(requestId(), { kind: "question", answers: given });
      expect(requestItems()[0]).toMatchObject({ outcome: "answered", answers: given });
    });

    test("an unknown request, or one of another session, is not found; a closed one is request_closed", async () => {
      const first = await asking({ r: approval() });
      const other = first.sessions.start({ project: projectId, agent: "test" }).session.id;
      expect(
        refusalOf(() =>
          first.sessions.answer({ session: other, request: first.requestId(), answer: allow }),
        ),
      ).toMatchObject({ code: "not_found" });
      expect(refusalOf(() => first.answer("no-such-request", allow))).toMatchObject({
        code: "not_found",
      });
      const userItem = first.items(first.id)[0]?.id as string;
      expect(refusalOf(() => first.answer(userItem, allow))).toMatchObject({ code: "not_found" });
      first.answer(first.requestId(), allow);
      expect(refusalOf(() => first.answer(first.requestId(), allow))).toEqual({
        code: "request_closed",
        message: "The request is no longer open: it was answered, dismissed or cancelled",
      });
    });

    test("two answers in the same tick: one commits, the other is request_closed, and the adapter is called once", async () => {
      const { requestId, requestItems, answer, last } = await asking({ r: approval() });
      const request = requestId();
      const results = [
        () => answer(request, allow),
        () => answer(request, { kind: "approval", choice: "no" }),
      ].map((call) => {
        try {
          return call();
        } catch (error) {
          return (error as MethodError).code;
        }
      });
      expect(results).toEqual([{}, "request_closed"]);
      expect(requestItems()[0]).toMatchObject({ choice: { label: "Allow", allows: true } });
      await tick();
      expect(last().answers).toEqual([{ key: "r", answer: allow }]);
    });

    test("an answer is not handed to the agent when its process ended before the hand-off, nor to the next one", async () => {
      const { id, requestId, answer, report, opened, sessions } = await asking({ r: approval() });
      const asked = opened[0];
      answer(requestId(), allow);
      report({ type: "exited", code: 1, signal: null });
      await tick();
      expect(asked?.answers).toEqual([]);
      sessions.send({ session: id, text: "again" });
      await tick();
      expect(opened).toHaveLength(2);
      expect(opened.map((session) => session.answers)).toEqual([[], []]);
    });
  });

  describe("requests the server drops", () => {
    test.each([
      [
        "details that fail the schema",
        [{ type: "request", key: "r", details: { kind: "secret" } }],
      ],
      [
        "nine choices",
        [
          {
            type: "request",
            key: "r",
            details: approval({
              choices: Array.from({ length: 9 }, (_, index) => ({
                id: `c${index}`,
                label: `Choice ${index}`,
                allows: index === 0,
              })),
            }),
          },
        ],
      ],
      ["no key", [{ type: "request", details: approval() }]],
      [
        "a key of 1,025 characters",
        [{ type: "request", key: "k".repeat(1025), details: approval() }],
      ],
      [
        "a key already used",
        [
          { type: "request", key: "r", details: approval() },
          { type: "request", key: "r", details: approval() },
        ],
      ],
    ])("a request with %s is dropped, logged, and fails the turn", async (_, events) => {
      const { running, report, items, state, last, dropped, logs } = setup();
      const id = await running();
      for (const event of events) report(event as AdapterEvent);
      const requests = items(id).filter((item) => item.kind === "request");
      expect(
        requests.every((item) => item.kind === "request" && item.outcome === "cancelled"),
      ).toBe(true);
      expect(requests.length).toBe(events.length - 1);
      expect(dropped(id)).toHaveLength(1);
      expect(last().interrupts).toBe(1);
      expect(last().closes).toBe(1);
      expect(state(id)).toBe("error");
      expect(items(id).at(-1)).toMatchObject({
        kind: "turn-end",
        outcome: "failed",
        error: "The agent asked something the server could not show",
      });
      expect(logs.join("\n")).not.toContain("Choice");
    });

    test("a key of 1,024 characters is taken", async () => {
      const { requestItems } = await asking({ ["k".repeat(1024)]: approval() });
      expect(requestItems()).toHaveLength(1);
    });

    test("the agent of a failed turn is closed, so what it reports late never reaches the next turn", async () => {
      const { running, report, opened, sessions, state, items } = setup();
      const id = await running();
      report({ type: "request", key: "r", details: { kind: "secret" } });
      expect(state(id)).toBe("error");
      const failed = opened[0];
      sessions.send({ session: id, text: "again" });
      await tick();
      expect(opened).toHaveLength(2);
      failed?.options.report({ type: "turn-ended", outcome: "interrupted" });
      expect(state(id)).toBe("working");
      expect(items(id).at(-1)).toMatchObject({ kind: "user", text: "again" });
    });

    test("a request while the turn stops is dropped, and the turn ends stopped", async () => {
      const { running, report, sessions, items, state, dropped, last } = setup();
      const id = await running();
      const stopping = sessions.stop({ session: id });
      report({ type: "request", key: "r", details: approval() });
      report({ type: "request", key: "r2", details: { kind: "secret" } });
      expect(items(id).some((item) => item.kind === "request")).toBe(false);
      expect(state(id)).toBe("working");
      expect(dropped(id)).toEqual([
        `Dropped an event of session ${id}: a request while the turn stops`,
        `Dropped an event of session ${id}: a request while the turn stops`,
      ]);
      report({ type: "turn-ended", outcome: "interrupted" });
      await stopping;
      expect(state(id)).toBe("stopped");
      expect(last().closes).toBe(0);
    });

    test("a request while no turn runs is dropped and logged", async () => {
      const { running, report, items, state, dropped } = setup();
      const id = await running();
      report({ type: "turn-ended", outcome: "done" });
      report({ type: "request", key: "r", details: approval() });
      expect(items(id).some((item) => item.kind === "request")).toBe(false);
      expect(state(id)).toBe("done");
      expect(dropped(id)).toEqual([
        `Dropped an event of session ${id}: a request while no turn runs`,
      ]);
    });

    test("a withdrawal of an unknown key or of a closed request is dropped and logged, and changes nothing else", async () => {
      const { id, report, answer, requestId, state, dropped, last } = await asking({
        a: approval(),
        b: approval(),
      });
      answer(requestId(0), allow);
      report({ type: "request-withdrawn", key: "a" });
      report({ type: "request-withdrawn", key: "never" });
      expect(dropped(id)).toEqual([
        `Dropped an event of session ${id}: a withdrawal of a request no longer open`,
        `Dropped an event of session ${id}: a withdrawal of a key it does not know`,
      ]);
      expect(state(id)).toBe("needs-you");
      expect(last().interrupts).toBe(0);
    });

    test("dropped withdrawals are logged within the limit of 10 a turn", async () => {
      const { id, report, logs, dropped } = await asking({ r: approval() });
      for (let index = 0; index < 15; index++) {
        report({ type: "request-withdrawn", key: `never-${index}` });
      }
      expect(dropped(id)).toHaveLength(10);
      report({ type: "turn-ended", outcome: "done" });
      expect(logs).toContain(`Dropped 5 more events of session ${id}, past the first 10 it logged`);
    });

    test("a 17th open request is not shown: the turn fails and its 16 requests are cancelled", async () => {
      const { running, report, items, state, last } = setup();
      const id = await running();
      for (let index = 1; index <= 17; index++) {
        report({ type: "request", key: `r${index}`, details: approval() });
        if (index === 16) expect(state(id)).toBe("needs-you");
      }
      const requests = items(id).filter((item) => item.kind === "request");
      expect(requests).toHaveLength(16);
      expect(
        requests.every((item) => item.kind === "request" && item.outcome === "cancelled"),
      ).toBe(true);
      expect(last().interrupts).toBe(1);
      expect(state(id)).toBe("error");
      expect(items(id).at(-1)).toMatchObject({
        kind: "turn-end",
        outcome: "failed",
        error: "The agent asked for more than 16 answers at once",
      });
    });
  });

  describe("database errors", () => {
    test("a request whose commit fails is escalated, and the turn fails as for a request nobody can see", async () => {
      const { running, report, items, state, last, failed, db } = setup();
      const id = await running();
      db.exec(
        `CREATE TEMP TRIGGER refuse BEFORE INSERT ON timeline_items WHEN NEW.body LIKE '%"kind":"request"%' BEGIN SELECT RAISE(ABORT, 'refused'); END`,
      );
      report({ type: "request", key: "r", details: approval() });
      expect(failed).toHaveLength(1);
      expect(last().interrupts).toBe(1);
      expect(state(id)).toBe("error");
      expect(items(id).some((item) => item.kind === "request")).toBe(false);
      expect(items(id).at(-1)).toMatchObject({
        outcome: "failed",
        error: "The agent asked something the server could not show",
      });
    });

    test("an answer whose commit fails is escalated and thrown, the request stays open, and the adapter gets nothing", async () => {
      const { id, requestId, requestItems, answer, failed, db, state, last } = await asking({
        r: approval(),
      });
      db.exec(
        "CREATE TEMP TRIGGER refuse BEFORE UPDATE ON timeline_items BEGIN SELECT RAISE(ABORT, 'refused'); END",
      );
      expect(() => answer(requestId(), allow)).toThrow("refused");
      expect(failed).toHaveLength(1);
      expect(state(id)).toBe("needs-you");
      db.exec("DROP TRIGGER refuse");
      expect(requestItems()[0]).toMatchObject({ outcome: "open" });
      await tick();
      expect(last().answers).toEqual([]);
    });
  });
});
