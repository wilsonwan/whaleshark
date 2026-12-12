import { describe, expect, test } from "vite-plus/test";
import { SessionStore } from "./session-store.ts";
import { memoryDatabase } from "./test-connection.ts";
import { TestClock } from "./test-sessions.ts";
import { Timeline, type CommittedBatch } from "./timeline.ts";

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

  test("a single timeline commits as it did", () => {
    const { timeline, published, clock } = setup();
    const a = timeline("a");
    a.commit(() => a.addUser("one", clock.now()));
    expect(published).toHaveLength(1);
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
