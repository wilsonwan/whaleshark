import { sessionMoveItems, sessionMoveItemSchema, timelineItemSchema } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { SessionStore } from "./session-store.ts";
import { memoryDatabase } from "./test-connection.ts";
import { TestClock } from "./test-sessions.ts";
import { largeItemBytes, largeItemIntervalMs, Timeline, type CommittedBatch } from "./timeline.ts";

function setup() {
  const db = memoryDatabase();
  db.prepare("INSERT INTO projects (id, name, path) VALUES ('p', 'api', '/srv/api')").run();
  for (const id of ["a", "b"]) {
    db.prepare(
      "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq) VALUES (?, 'p', 'test', '', 'idle', 1, 1, 0)",
    ).run(id);
  }
  const store = new SessionStore(db);
  const clock = new TestClock();
  const failures: unknown[] = [];
  const published: { session: string; batch: CommittedBatch; stored: number }[] = [];
  const timeline = (sessionId: string) =>
    new Timeline({
      sessionId,
      store,
      clock,
      seq: 0,
      save: () => {},
      fail: (error) => failures.push(error),
      publish: (batch) =>
        published.push({
          session: sessionId,
          batch,
          stored: Number(db.prepare("SELECT count(*) AS n FROM timeline_items").get()?.n),
        }),
    });
  const stored = () =>
    db.prepare("SELECT session_id, id FROM timeline_items ORDER BY session_id").all();
  return { db, clock, failures, published, timeline, stored };
}

describe("a commit over several timelines", () => {
  test("what every timeline wrote is stored together, and published to each, after the commit", () => {
    const { timeline, published, stored, clock } = setup();
    const a = timeline("a");
    const b = timeline("b");
    Timeline.commitAll([a, b], () => {
      a.addUser("one", clock.now());
      b.addUser("two", clock.now());
    });
    expect(stored()).toHaveLength(2);
    expect(published.map((entry) => entry.session)).toEqual(["a", "b"]);
    expect(published.map((entry) => entry.batch.versions.length)).toEqual([1, 1]);
    expect(published.map((entry) => entry.stored)).toEqual([2, 2]);
  });

  test("a failure stores nothing, publishes nothing, and is escalated once and thrown", () => {
    const { timeline, published, stored, failures, clock } = setup();
    const a = timeline("a");
    const b = timeline("b");
    const error = new Error("refused");
    expect(() =>
      Timeline.commitAll([a, b], () => {
        a.addUser("one", clock.now());
        b.addUser("two", clock.now());
        throw error;
      }),
    ).toThrow(error);
    expect(stored()).toEqual([]);
    expect(published).toEqual([]);
    expect(failures).toEqual([error]);
  });

  test("a failure discards what each timeline wrote, so a later commit publishes only its own", () => {
    const { timeline, published, clock } = setup();
    const a = timeline("a");
    const b = timeline("b");
    expect(() =>
      Timeline.commitAll([a, b], () => {
        a.addUser("lost", clock.now());
        b.addUser("lost", clock.now());
        throw new Error("refused");
      }),
    ).toThrow();
    a.commit(() => a.addUser("kept", clock.now()));
    b.commit(() => b.addUser("kept", clock.now()));
    expect(published.map((entry) => entry.batch.versions.length)).toEqual([1, 1]);
    for (const entry of published) {
      expect(entry.batch.versions.map((version) => version.body)).toEqual([
        expect.stringContaining('"text":"kept"'),
      ]);
    }
  });

  test("no timeline is nothing to commit", () => {
    const { published, failures } = setup();
    Timeline.commitAll([], () => {
      throw new Error("It must not run");
    });
    expect(published).toEqual([]);
    expect(failures).toEqual([]);
  });
});

test("the timeline keeps at most 64 subagents and makes room with a finished one", () => {
  const { timeline, clock } = setup();
  const history = timeline("a");
  const content = {
    kind: "subagent",
    name: null,
    description: "Review",
    depth: null,
    progress: null,
    result: null,
    resultCut: false,
    status: "running",
    duration: null,
  } as const;
  for (let i = 0; i < 64; i++) expect(history.add(String(i), content, clock.now())).toBeUndefined();
  expect(history.add("extra", content, clock.now())).toBe("too many running subagents");
  expect(history.change("12", { ...content, status: "done" }, clock.now())).toBeUndefined();
  expect(history.add("extra", content, clock.now())).toBeUndefined();
  expect(history.change("12", content, clock.now())).toBeDefined();
  expect(history.change("0", content, clock.now())).toBeUndefined();
});

test.each(["added", "changed"])(
  "a completed command %s with pending output gets one output revision",
  (phase) => {
    const { db, timeline, published, stored } = setup();
    const a = timeline("a");
    const tool = {
      kind: "command",
      command: "two",
      output: "tw",
      outputTruncated: false,
      exitCode: 0,
    };
    const done = { kind: "tool", status: "done", duration: 5, tool };
    const running = {
      ...done,
      status: "running",
      duration: null,
      tool: { ...tool, exitCode: null, output: null },
    };
    if (phase === "added") expect(a.add("two", done, 1, undefined, true)).toBeUndefined();
    else {
      expect(a.add("two", running, 1)).toBeUndefined();
      expect(a.change("two", done, 6, false, true)).toBeUndefined();
    }
    a.flushAll();
    expect(a.change("two", running, 7)).toBeDefined();
    const revised = { ...done, duration: 90, tool: { ...tool, output: "two", exitCode: 1 } };
    expect(a.change("two", revised, 91)).toBeUndefined();
    a.flushAll();
    const versions = published.flatMap(({ batch }) => batch.versions);
    expect(versions).toHaveLength(2);
    expect(stored()).toHaveLength(1);
    expect(db.prepare("SELECT id, rev, open, body FROM timeline_items").get()).toEqual({
      id: versions[0]!.id,
      rev: versions[1]!.rev,
      open: 0,
      body: versions[1]!.body,
    });
    expect(JSON.parse(versions[0]!.body)).toMatchObject(done);
    expect(JSON.parse(versions[1]!.body)).toMatchObject({
      ...done,
      tool: { ...tool, output: "two" },
      id: versions[0]!.id,
      seq: versions[0]!.seq,
    });
    expect(versions[1]!.rev).toBeGreaterThan(versions[0]!.rev);
    expect(a.change("two", revised, 92)).toBeDefined();
  },
);

test("the user message retains the model and effort at the start of a turn", () => {
  const { timeline, clock, published } = setup();
  const a = timeline("a");
  const turn = { model: "opus", effort: "high" };
  a.commit(() => a.addUser("hello", clock.now(), [], turn));
  expect(JSON.parse(published[0]!.batch.versions[0]!.body)).toMatchObject({ kind: "user", turn });
});

test("a final suffix follows only the last page of a streamed message", () => {
  const { timeline, published, clock } = setup();
  const history = timeline("a");
  const text = "a".repeat(2 * 1024 * 1024);
  const content = { kind: "agent", author: "Test", model: null, text, streaming: true } as const;
  expect(history.add("message", content, clock.now())).toBeUndefined();
  history.flushAll();
  const pages = published.flatMap(({ batch }) => batch.versions);
  expect(pages.length).toBeGreaterThan(1);
  expect(
    history.change(
      "message",
      { ...content, text: "!", streaming: false },
      clock.now(),
      false,
      false,
      true,
    ),
  ).toBeUndefined();
  history.flushAll();
  const last = published.at(-1)!.batch.versions.at(-1)!;
  expect(last.id).toBe(pages.at(-1)!.id);
  expect(JSON.parse(last.body)).toMatchObject({
    streaming: false,
    text: JSON.parse(pages.at(-1)!.body).text + "!",
  });
});

test("only the server adds move lines and every field survives storage", () => {
  const { db, timeline, clock } = setup();
  const store = new SessionStore(db);
  const a = timeline("a");
  for (const raw of sessionMoveItems) {
    const content = sessionMoveItemSchema.parse(raw);
    expect(a.add(raw.id, content, clock.now())).toContain("only the server adds");
    a.commit(() => a.addNow(raw.id, content, clock.now()));
    const stored = store.item("a", raw.id)!;
    expect(timelineItemSchema.parse(JSON.parse(stored.body))).toMatchObject(content);
  }
});

test("only the server adds lines about threads", () => {
  const { timeline, clock } = setup();
  const thread = { id: "Qa2Ws3Ed4Rf5Tg6Yh7Uj8K", session: null, title: "Pair a phone" };
  const refused = timeline("a").add(
    "line",
    { kind: "threads", act: "started", threads: [thread] },
    clock.now(),
  );
  expect(refused).toContain("only the server adds");
});

test("a clock change between receiving text and setting its timer delays it by at most one interval", () => {
  const { timeline, clock, published } = setup();
  const history = timeline("a");
  const text = "a".repeat(largeItemBytes);
  history.add(
    "message",
    { kind: "agent", author: "Test", model: null, text, streaming: true },
    clock.now(),
  );
  history.flushAll();
  const received = clock.now();
  clock.jump(-3_600_000);
  history.append("message", "tail", received);
  clock.advance(largeItemIntervalMs);
  expect(published.at(-1)!.batch.versions[0]!.body).toContain("tail");
});
