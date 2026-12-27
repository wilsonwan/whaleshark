import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { maxArchivedPageSessions, type Entity, type SessionEntity } from "@whaleshark/protocol";
import {
  agent,
  archivedEntity,
  connectedState,
  fakeServer,
  flush,
  liveSource,
  machine,
  restart,
  result,
  sessionEntity,
  type FakeServer,
} from "../test/server";
import { maxEmptyPages, maxHeldArchived } from "./archived";
import { noArchived, type SourceChange } from "./data";
import { appFailures, titleRule } from "./project-actions";
import {
  archivedChangedText,
  createServerSource,
  maxAwaitedStarts,
  unknownAgentRetryMs,
} from "./server-source";

afterEach(() => {
  vi.useRealTimers();
});

const machineWith = (seq: number, archivedSessions?: number): Entity => ({
  kind: "machine",
  id: "machine-1",
  seq,
  data: archivedSessions === undefined ? { name: "forge" } : { name: "forge", archivedSessions },
});

async function live({
  entities = [] as Entity[],
  agents = [agent("fake", "Fake agent")],
  seq = 1,
} = {}) {
  const { fake, source } = await liveSource({ entities, agents, seq });
  const changes: SourceChange[] = [];
  source.subscribe((change) => changes.push(change));
  return { fake, source, changes };
}

const held = (source: { getState: () => { sessions: readonly { id: string }[] } | undefined }) =>
  source.getState()!.sessions.map((session) => session.id);

const page = (
  fake: FakeServer,
  sessions: SessionEntity[],
  next: { at: number; id: string } | null,
  epoch = "e1",
) => fake.replyTo("sessions.archived", result({ epoch, sessions, next }));

describe("sessions", () => {
  test("sessions belong to an automation while it exists, and count in no archive", async () => {
    const a = "a".repeat(22);
    const automation = (seq: number, data: object): Entity =>
      ({ kind: "schedule", id: a, seq, data }) as Entity;
    const { fake, source } = await live({
      entities: [
        machineWith(1, 2),
        automation(1, { enabled: true, updatedAt: 1, nextDueAt: null, lastRun: null }),
        sessionEntity("run", 1, { schedule: a }),
      ],
    });
    const run = () => source.getState()!.sessions.find(({ id }) => id === "run");
    expect(run()).toMatchObject({ schedule: a, automation: a });
    expect(source.getState()!.archivedCount).toBeNull();
    source.loadArchived();
    const archived = [archivedEntity("old run", 1, 6, { schedule: a }), archivedEntity("x", 1, 5)];
    page(fake, archived, null);
    await flush();
    expect(source.getState()!.archivedCount).toBe(1);
    fake.changed(1, "e1", 1, 2, [automation(2, { removed: true })]);
    expect(run()?.automation).toBeUndefined();
    expect(source.getState()!.archivedCount).toBe(2);
  });

  test("a directory hold follows changes and resets, even past its end time", async () => {
    const held = { reason: "Run tasks", until: 10 };
    const { fake, source } = await live({
      entities: [sessionEntity("a", 1, { state: "working", hold: held })],
    });
    const current = () => source.getState()?.sessions[0];
    expect(current()).toMatchObject({ state: "working", hold: held });
    const replacement = { reason: "Next", until: 20 };
    fake.changed(1, "e1", 1, 2, [
      sessionEntity("a", 2, {
        state: "needs-you",
        request: { id: "r1", at: 1, seq: 1, kind: "secret" },
        hold: replacement,
      }),
    ]);
    expect(current()).toMatchObject({
      state: "needs-you",
      hold: replacement,
      request: { kind: "secret" },
    });
    fake.changed(1, "e1", 2, 3, [sessionEntity("a", 3, { state: "working", hold: null })]);
    expect(current()).toMatchObject({ state: "working", hold: null });
    await restart(fake, [sessionEntity("a", 1, { state: "working", hold: held })]);
    expect(current()?.hold).toEqual(held);
    await restart(fake, [sessionEntity("a", 1, { state: "done" })], "e3", 3);
    expect(current()).toMatchObject({ state: "done", hold: null });
  });

  test("a session entity with each new field becomes a session with them, and its agent's name", async () => {
    const { source } = await live({
      entities: [
        sessionEntity("s1", 1, {
          title: "Fix the build",
          unread: true,
          pinnedAt: 10,
          snoozedUntil: 20,
          archivedAt: 30,
        }),
      ],
    });
    expect(source.getState()!.sessions[0]).toMatchObject({
      title: "Fix the build",
      agent: "fake",
      agentName: "Fake agent",
      unread: true,
      pinnedAt: 10,
      snoozedUntil: 20,
      archivedAt: 30,
    });
  });

  test("a session entity without the new fields, as from an older server, is read, unpinned, awake and not archived", async () => {
    const { source } = await live({ entities: [sessionEntity("s1", 1)] });
    expect(source.getState()!.sessions[0]).toMatchObject({
      unread: false,
      pinnedAt: null,
      snoozedUntil: null,
      archivedAt: null,
    });
  });

  test("a change that archives a session holds it as archived, and one that unarchives it moves it back", async () => {
    const { fake, source } = await live({ entities: [sessionEntity("s1", 1)] });
    fake.changed(1, "e1", 1, 2, [archivedEntity("s1", 2, 500)]);
    expect(source.getState()!.sessions).toEqual([expect.objectContaining({ archivedAt: 500 })]);
    fake.changed(1, "e1", 2, 3, [sessionEntity("s1", 3)]);
    expect(source.getState()!.sessions).toEqual([expect.objectContaining({ archivedAt: null })]);
  });

  test("the machine's count of archived sessions is the archived count, and a missing one is unknown", async () => {
    const { fake, source, changes } = await live({ entities: [machineWith(1, 3)] });
    expect(source.getState()!.archivedCount).toBe(3);
    fake.changed(1, "e1", 1, 2, [machineWith(2, 4)]);
    expect(changes.at(-1)).toMatchObject({ archivedCount: 4 });
    fake.changed(1, "e1", 2, 3, [machineWith(3)]);
    expect(changes.at(-1)).toMatchObject({ archivedCount: null });
    expect(source.getState()!.archivedCount).toBeNull();
  });

  test("a version that differs only in its seq reports nothing", async () => {
    const same = { lastActivity: 1 };
    const { fake, changes } = await live({ entities: [sessionEntity("s1", 1, same)] });
    fake.changed(1, "e1", 1, 2, [sessionEntity("s1", 2, same)]);
    expect(changes).toEqual([]);
  });
});

describe("actions", () => {
  test.each([
    ["pin", (s) => s.pin("s1"), "sessions.pin", { session: "s1", pinned: true }, {}],
    [
      "unpin",
      (s) => s.unpin("s1"),
      "sessions.pin",
      { session: "s1", pinned: false },
      { pinnedAt: 10 },
    ],
    [
      "rename",
      (s) => s.rename("s1", "  New \n"),
      "sessions.rename",
      { session: "s1", title: "New" },
      {},
    ],
    [
      "rename a session whose old title is too long for the expected field",
      (s) => s.rename("s1", "New", "x".repeat(101)),
      "sessions.rename",
      { session: "s1", title: "New" },
      { title: "x".repeat(101) },
    ],
    ["snooze", (s) => s.snooze("s1", 99), "sessions.snooze", { session: "s1", until: 99 }, {}],
    [
      "wake",
      (s) => s.wake("s1"),
      "sessions.snooze",
      { session: "s1", until: null },
      { snoozedUntil: 20 },
    ],
    ["archive", (s) => s.archive("s1"), "sessions.archive", { session: "s1", archived: true }, {}],
    [
      "unarchive",
      (s) => s.unarchive("s1"),
      "sessions.archive",
      { session: "s1", archived: false },
      { archivedAt: 30 },
    ],
    [
      "mark read",
      (s) => s.markRead("s1"),
      "sessions.markRead",
      { session: "s1" },
      { unread: true },
    ],
    ["mark unread", (s) => s.markUnread("s1"), "sessions.markUnread", { session: "s1" }, {}],
  ] as const satisfies readonly (readonly [
    string,
    (source: ReturnType<typeof createServerSource>) => Promise<unknown>,
    string,
    object,
    object,
  ])[])(
    "%s calls its method with its params, succeeds with its reply, and changes no session itself",
    async (_, act, method, params, data) => {
      const { fake, source, changes } = await live({ entities: [sessionEntity("s1", 1, data)] });
      const outcome = act(source);
      expect(fake.requests).toEqual([expect.objectContaining({ method, params })]);
      expect(changes).toEqual([]);
      fake.reply(result({}));
      expect(await outcome).toEqual({ ok: true, value: undefined });
      expect(changes).toEqual([]);
    },
  );

  test.each([true, false])("reads check the selected mark if supported (%s)", async (supported) => {
    const fake = fakeServer(connectedState(1, "0.0.0", supported ? ["checked-reads"] : []));
    const source = createServerSource(fake.server);
    await flush();
    fake.subscribed(1, {
      epoch: "e1",
      seq: 1,
      reset: true,
      entities: [sessionEntity("s1", 1, { unread: true, unreadRevision: 0 })],
    });
    await flush();
    const row = source.getState()!.sessions[0]!;
    expect(row.unreadRevision).toBe(0);
    const read = source.markRead(row.id, row.unreadRevision);
    expect(fake.requests.find((request) => request.method === "sessions.markRead")?.params).toEqual(
      {
        session: "s1",
        ...(supported && { expected: 0 }),
      },
    );
    fake.replyTo("sessions.markRead", result({}));
    expect((await read).ok).toBe(true);
    source.close();
  });

  test.each([true, false])("Undo sends the pin time if supported (%s)", async (supported) => {
    const fake = fakeServer(connectedState(1, "0.0.0", supported ? ["restore-pin"] : []));
    const source = createServerSource(fake.server);
    await flush();
    fake.subscribed(1, { epoch: "e1", seq: 1, reset: true, entities: [sessionEntity("s1", 1)] });
    await flush();
    const restored = source.pin("s1", 42);
    expect(fake.requests.find((request) => request.method === "sessions.pin")?.params).toEqual({
      session: "s1",
      pinned: true,
      ...(supported && { restore: 42 }),
    });
    fake.replyTo("sessions.pin", result({}));
    expect((await restored).ok).toBe(true);
    source.close();
  });

  test.each([true, false])("wake checks the deadline if supported (%s)", async (supported) => {
    const fake = fakeServer(
      connectedState(1, "0.0.0", supported ? ["checked-session-actions"] : []),
    );
    const source = createServerSource(fake.server);
    await flush();
    fake.subscribed(1, {
      epoch: "e1",
      seq: 1,
      reset: true,
      entities: [sessionEntity("s1", 1, { snoozedUntil: 42 })],
    });
    await flush();
    const restored = source.snooze("s1", 55, null);
    expect(fake.requests.find((request) => request.method === "sessions.snooze")?.params).toEqual({
      session: "s1",
      until: 55,
      ...(supported && { expected: null }),
    });
    fake.replyTo("sessions.snooze", result({}));
    await restored;
    const waking = source.wake("s1", 42);
    expect(fake.requests.find((request) => request.method === "sessions.snooze")?.params).toEqual({
      session: "s1",
      until: null,
      ...(supported && { expected: 42 }),
    });
    fake.replyTo("sessions.snooze", result({}));
    expect((await waking).ok).toBe(true);
    source.close();
  });

  test.each([true, false])(
    "renaming an untitled session checks its empty original title when supported (%s)",
    async (supported) => {
      const fake = fakeServer(
        connectedState(1, "0.0.0", supported ? ["checked-session-actions"] : []),
      );
      const source = createServerSource(fake.server);
      await flush();
      fake.subscribed(1, {
        epoch: "e1",
        seq: 1,
        reset: true,
        entities: [sessionEntity("s1", 1, { title: "" })],
      });
      await flush();
      const saving = source.rename("s1", "Mine", "");
      expect(fake.requests.find((req) => req.method === "sessions.rename")?.params).toEqual({
        session: "s1",
        title: "Mine",
        ...(supported && { expected: "" }),
      });
      fake.replyTo("sessions.rename", result({}));
      await saving;
      source.close();
    },
  );

  test("a rename from an empty title cannot replace a newly assigned title", async () => {
    const { fake, source } = await live({ entities: [sessionEntity("s1", 1, { title: "New" })] });
    const saving = source.rename("s1", "Mine", "");
    expect(fake.requests).toEqual([]);
    expect(await saving).toMatchObject({ ok: false, failure: { code: "session_busy" } });
  });

  test("a title the server would refuse fails with the rule, and asks nothing", async () => {
    const { fake, source } = await live();
    expect(await source.rename("s1", "   ")).toEqual({
      ok: false,
      failure: { code: "invalid_params", message: titleRule },
    });
    expect(fake.requests).toEqual([]);
  });

  test("mark seen sends the timeline cursor held for the session", async () => {
    const { fake, source } = await live({ entities: [sessionEntity("s1", 1)] });
    source.subscribeTimeline("s1", { item: () => {}, reload: () => {} });
    fake.replyTo(
      "timeline.subscribe",
      result({ epoch: "t1", seq: 42, reset: true, older: false, items: [] }),
    );
    await flush();
    const outcome = source.markSeen("s1");
    expect(fake.requests).toEqual([
      expect.objectContaining({ method: "sessions.markRead", params: { session: "s1", seq: 42 } }),
    ]);
    fake.reply(result({}));
    expect(await outcome).toEqual({ ok: true, value: undefined });
  });

  test("mark seen sends nothing and succeeds while no cursor is held for the session", async () => {
    const { fake, source } = await live({ entities: [sessionEntity("s1", 1)] });
    expect(await source.markSeen("s1")).toEqual({ ok: true, value: undefined });
    source.subscribeTimeline("s1", { item: () => {}, reload: () => {} });
    expect(await source.markSeen("s1")).toEqual({ ok: true, value: undefined });
    expect(fake.waiting()).toEqual(["timeline.subscribe"]);
  });

  describe("mark seen on a session that is followed", () => {
    const marks = (fake: FakeServer) =>
      fake.requests.flatMap((r) => (r.method === "sessions.markRead" ? [r.params] : []));

    async function followed(item?: (source: ReturnType<typeof createServerSource>) => void) {
      const context = await live({ entities: [sessionEntity("s1", 1)] });
      const { fake, source } = context;
      const stop = source.subscribeTimeline("s1", {
        item: () => item?.(source),
        reload: () => {},
      });
      fake.replyTo(
        "timeline.subscribe",
        result({ epoch: "t1", seq: 10, reset: true, older: false, items: [] }),
      );
      await flush();
      const advance = (seq: number) =>
        fake.emit({
          kind: "event",
          connection: 1,
          name: "timeline.changed",
          data: {
            session: "s1",
            epoch: "t1",
            previous: seq - 1,
            seq,
            items: [{ id: `i${seq}`, seq, rev: seq, time: 1, kind: "user", text: "Hello" }],
          },
        });
      return { ...context, stop, advance };
    }

    test("200 items marked seen send two calls: the first cursor, then the newest", async () => {
      const { fake, advance } = await followed((source) => void source.markSeen("s1"));
      for (let seq = 11; seq <= 210; seq++) advance(seq);
      expect(marks(fake)).toEqual([{ session: "s1", seq: 11 }]);
      fake.replyTo("sessions.markRead", result({}));
      await flush();
      expect(marks(fake)).toEqual([{ session: "s1", seq: 210 }]);
      fake.replyTo("sessions.markRead", result({}));
      await flush();
      expect(marks(fake)).toEqual([]);
    });

    test("a cursor already sent is not sent again", async () => {
      const { fake, source } = await followed();
      void source.markSeen("s1");
      fake.replyTo("sessions.markRead", result({}));
      await flush();
      expect(await source.markSeen("s1")).toEqual({ ok: true, value: undefined });
      expect(marks(fake)).toEqual([]);
    });

    test("what arrives while a call is out is not marked until it is seen", async () => {
      const { fake, source, advance } = await followed();
      void source.markSeen("s1");
      advance(11);
      void source.markSeen("s1");
      advance(12);
      fake.replyTo("sessions.markRead", result({}));
      await flush();
      expect(marks(fake)).toEqual([{ session: "s1", seq: 11 }]);
      fake.replyTo("sessions.markRead", result({}));
      await flush();
      expect(marks(fake)).toEqual([]);
    });

    test("a cursor whose call failed is sent again when next seen", async () => {
      const { fake, source } = await followed();
      const first = source.markSeen("s1");
      fake.replyTo("sessions.markRead", { outcome: "failure", reason: "timeout" });
      expect(await first).toMatchObject({ ok: false });
      await flush();
      expect(marks(fake)).toEqual([]);
      void source.markSeen("s1");
      expect(marks(fake)).toEqual([{ session: "s1", seq: 10 }]);
    });

    test("a mark lost with the connection is sent again once the timeline is followed again", async () => {
      const { fake, source } = await followed();
      void source.markSeen("s1");
      fake.replyTo("sessions.markRead", { outcome: "failure", reason: "connection_lost" });
      await flush();
      fake.setState(connectedState(2));
      expect(marks(fake)).toEqual([]);
      fake.replyTo(
        "timeline.subscribe",
        result({ epoch: "t1", seq: 10, reset: false, older: false, items: [] }, 2),
      );
      await flush();
      expect(marks(fake)).toEqual([{ session: "s1", seq: 10 }]);
    });

    test("a mark lost with the connection is dropped when the timeline starts over", async () => {
      const { fake, source } = await followed();
      void source.markSeen("s1");
      fake.replyTo("sessions.markRead", { outcome: "failure", reason: "connection_lost" });
      await flush();
      fake.setState(connectedState(2));
      fake.replyTo(
        "timeline.subscribe",
        result({ epoch: "t2", seq: 12, reset: true, older: false, items: [] }, 2),
      );
      await flush();
      expect(marks(fake)).toEqual([]);
    });
  });
});

describe("archived pages", () => {
  test("pages load in order, each from where the last ended, newest archived first", async () => {
    const { fake, source, changes } = await live();
    source.loadArchived();
    expect(source.getState()!.archived).toMatchObject({ loading: true, loaded: false });
    expect(fake.requests).toEqual([
      expect.objectContaining({ method: "sessions.archived", params: {} }),
    ]);
    page(fake, [archivedEntity("a3", 5, 300), archivedEntity("a2", 5, 200)], { at: 200, id: "a2" });
    await flush();
    expect(source.getState()!.archived).toMatchObject({
      loaded: true,
      more: true,
      loading: false,
      failure: null,
    });
    expect(source.getState()!.archived.sessions.map((s) => s.id)).toEqual(["a3", "a2"]);
    source.loadArchived();
    expect(fake.requests[0]!.params).toEqual({ before: { at: 200, id: "a2" } });
    page(fake, [archivedEntity("a1", 6, 100)], null);
    await flush();
    expect(source.getState()!.archived).toMatchObject({ more: false, loading: false });
    expect(source.getState()!.archived.sessions.map((s) => s.id)).toEqual(["a3", "a2", "a1"]);
    expect(changes.at(-1)!.archived).toBe(source.getState()!.archived);
    source.loadArchived();
    expect(fake.requests).toEqual([]);
  });

  test("a load while one is on its way asks nothing more", async () => {
    const { fake, source } = await live();
    source.loadArchived();
    source.loadArchived();
    expect(fake.waiting()).toEqual(["sessions.archived"]);
    page(fake, [archivedEntity("a1", 1, 100)], { at: 100, id: "a1" });
    await flush();
    expect(fake.requests).toEqual([]);
  });

  test(`empty pages with more to follow are followed ${maxEmptyPages} times in a row, then loading stops with more`, async () => {
    const { fake, source } = await live();
    source.loadArchived();
    for (let index = 0; index <= maxEmptyPages; index++) {
      expect(fake.waiting()).toEqual(["sessions.archived"]);
      page(fake, [], { at: 1000 - index, id: `x${index}` });
      await flush();
    }
    expect(fake.requests).toEqual([]);
    expect(source.getState()!.archived).toMatchObject({ loading: false, more: true, loaded: true });
    source.loadArchived();
    expect(fake.requests[0]!.params).toEqual({
      before: { at: 1000 - maxEmptyPages, id: `x${maxEmptyPages}` },
    });
  });

  test("a failed load says why and stops loading, and the next load clears it", async () => {
    const { fake, source } = await live();
    source.loadArchived();
    fake.reply({ outcome: "failure", reason: "timeout" });
    await flush();
    expect(source.getState()!.archived).toMatchObject({
      loading: false,
      failure: { message: appFailures.timeout },
    });
    source.loadArchived();
    expect(source.getState()!.archived).toMatchObject({ loading: true, failure: null });
  });

  test("a session archived elsewhere appears at the top of the loaded drawer", async () => {
    const { fake, source } = await live({ entities: [sessionEntity("s1", 1)] });
    source.loadArchived();
    page(fake, [archivedEntity("a1", 1, 100)], { at: 100, id: "a1" });
    await flush();
    fake.changed(1, "e1", 1, 2, [archivedEntity("s1", 2, 900)]);
    expect(source.getState()!.archived.sessions.map((s) => s.id)).toEqual(["s1", "a1"]);
  });

  test("the list keeps its identity while nothing in it changes", async () => {
    const { fake, source } = await live({ entities: [sessionEntity("s1", 1)] });
    source.loadArchived();
    page(fake, [archivedEntity("a1", 1, 100)], null);
    await flush();
    const list = source.getState()!.archived;
    fake.changed(1, "e1", 1, 2, [sessionEntity("s1", 2, { title: "Renamed" })]);
    expect(source.getState()!.archived).toBe(list);
  });

  test("a version with a lower seq never replaces one with a higher seq, whichever arrives first", async () => {
    const { fake, source } = await live({ entities: [sessionEntity("s1", 3)], seq: 3 });
    fake.changed(1, "e1", 3, 4, [archivedEntity("s1", 4, 100, { title: "Event" })]);
    source.loadArchived();
    page(fake, [archivedEntity("s1", 3, 100, { title: "Older page" })], null);
    await flush();
    expect(source.getState()!.sessions[0]!.title).toBe("Event");

    const later = await live({ seq: 3 });
    later.source.loadArchived();
    page(later.fake, [archivedEntity("s2", 9, 100, { title: "Newer page" })], null);
    await flush();
    later.fake.changed(1, "e1", 3, 4, [archivedEntity("s2", 4, 100, { title: "Older event" })]);
    expect(later.source.getState()!.sessions[0]!.title).toBe("Newer page");
  });

  test("a page from another epoch is dropped, and the source subscribes again, once", async () => {
    const { fake, source } = await live();
    source.loadArchived();
    page(fake, [archivedEntity("a1", 1, 100)], null, "e9");
    await flush();
    expect(source.getState()!.archived).toMatchObject({
      loading: false,
      loaded: false,
      failure: { message: archivedChangedText },
    });
    expect(held(source)).toEqual([]);
    expect(fake.waiting()).toEqual(["directory.subscribe"]);
    fake.subscribed(1, { epoch: "e1", seq: 1, reset: false, entities: [] });
    await flush();
    source.loadArchived();
    page(fake, [], null, "e9");
    await flush();
    expect(fake.requests).toEqual([]);
  });

  async function resetAgain(fake: FakeServer) {
    fake.emit({ kind: "invalid" });
    fake.subscribed(1, { epoch: "e1", seq: 5, reset: true, entities: [machine("forge", 1)] });
    await flush();
  }

  test("a page asked for before a reset in the same epoch is dropped", async () => {
    const { fake, source } = await live();
    source.loadArchived();
    await resetAgain(fake);
    page(fake, [archivedEntity("a1", 1, 100)], null);
    await flush();
    expect(source.getState()!.archived).toEqual(noArchived);
    expect(held(source)).toEqual([]);
  });

  test("a reply to a sessions.get sent before a reset in the same epoch is dropped", async () => {
    const { fake, source } = await live({ entities: [archivedEntity("r1", 1, 100)] });
    source.retain(["r1"]);
    await resetAgain(fake);
    await resetAgain(fake);
    expect(fake.waiting()).toEqual(["sessions.get"]);
    const missing = result({ epoch: "e1", sessions: [], missing: ["r1"] });
    fake.replyTo("sessions.get", missing);
    await flush();
    expect(held(source)).toEqual(["r1"]);
    expect(fake.waiting()).toEqual(["sessions.get"]);
    fake.replyTo("sessions.get", missing);
    await flush();
    expect(held(source)).toEqual([]);
  });

  test.each(["connection_lost", "not_connected"] as const)(
    "a sessions.get batch that ends as %s is asked for again after a reconnect with no reset",
    async (reason) => {
      const { fake, source } = await live({ entities: [sessionEntity("r1", 1)] });
      source.retain(["r1"]);
      await restart(fake);
      fake.replyTo("sessions.get", { outcome: "failure", reason });
      await flush();
      expect(fake.waiting()).not.toContain("sessions.get");
      fake.setState(connectedState(3));
      fake.subscribed(3, { epoch: "e2", seq: 1, reset: false, entities: [] });
      await flush();
      expect(fake.requests.find((r) => r.method === "sessions.get")!.params).toEqual({
        sessions: ["r1"],
      });
      fake.replyTo(
        "sessions.get",
        result({ epoch: "e2", sessions: [archivedEntity("r1", 1, 100)], missing: [] }, 3),
      );
      await flush();
      expect(source.getState()!.sessions).toEqual([expect.objectContaining({ archivedAt: 100 })]);
    },
  );

  test("a lost batch is asked for again even when the next subscription replied first", async () => {
    const { fake, source } = await live({ entities: [sessionEntity("r1", 1)] });
    source.retain(["r1"]);
    await restart(fake);
    fake.setState(connectedState(3));
    fake.subscribed(3, { epoch: "e2", seq: 1, reset: false, entities: [] });
    await flush();
    fake.replyTo("sessions.get", { outcome: "failure", reason: "connection_lost" });
    await flush();
    expect(fake.waiting().filter((method) => method === "sessions.get")).toEqual(["sessions.get"]);
  });

  test("a reset drops the pages, and asks for the retained sessions in calls of at most 100, one at a time", async () => {
    const ids = Array.from({ length: 150 }, (_, index) => `r${String(index).padStart(3, "0")}`);
    const { fake, source, changes } = await live();
    source.loadArchived();
    page(
      fake,
      [...ids, "gone"].map((id) => archivedEntity(id, 1, 100)),
      { at: 100, id: "gone" },
    );
    await flush();
    source.retain(ids);
    await restart(fake);
    expect(source.getState()!.archived).toEqual(noArchived);
    expect(changes.at(-1)!.removedSessions).toEqual(["gone"]);
    expect(held(source)).toHaveLength(150);
    expect(fake.waiting().filter((method) => method === "sessions.get")).toEqual(["sessions.get"]);
    const first = fake.requests.find((request) => request.method === "sessions.get")!;
    expect(first.params).toEqual({ sessions: ids.slice(0, 100) });
    fake.emit({ kind: "invalid" });
    fake.subscribed(2, { epoch: "e2", seq: 1, reset: false, entities: [] });
    await flush();
    expect(fake.waiting().filter((method) => method === "sessions.get")).toEqual(["sessions.get"]);
    fake.replyTo(
      "sessions.get",
      result(
        {
          epoch: "e2",
          sessions: ids.slice(0, 99).map((id) => archivedEntity(id, 1, 100, { title: "Again" })),
          missing: [ids[99]],
        },
        2,
      ),
    );
    await flush();
    expect(changes.at(-1)!.removedSessions).toEqual([ids[99]]);
    expect(source.getState()!.sessions.find((s) => s.id === ids[0])!.title).toBe("Again");
    const second = fake.requests.find((request) => request.method === "sessions.get")!;
    expect(second.params).toEqual({ sessions: ids.slice(100) });
  });

  test("retained sessions stay as they were when asking for them fails", async () => {
    const { fake, source } = await live();
    source.loadArchived();
    page(fake, [archivedEntity("r1", 1, 100)], null);
    await flush();
    source.retain(["r1"]);
    await restart(fake);
    fake.replyTo("sessions.get", { outcome: "failure", reason: "timeout" });
    await flush();
    expect(held(source)).toEqual(["r1"]);
  });

  test("a reply to sessions.get from another epoch is dropped", async () => {
    const { fake, source } = await live();
    source.loadArchived();
    page(fake, [archivedEntity("r1", 1, 100, { title: "Before" })], null);
    await flush();
    source.retain(["r1"]);
    await restart(fake);
    fake.replyTo(
      "sessions.get",
      result(
        { epoch: "e1", sessions: [archivedEntity("r1", 9, 100, { title: "After" })], missing: [] },
        2,
      ),
    );
    await flush();
    expect(source.getState()!.sessions[0]!.title).toBe("Before");
  });

  test(`the source holds at most ${maxHeldArchived} archived sessions, letting go of the longest unused that are not retained`, async () => {
    const { fake, source, changes } = await live();
    fake.changed(1, "e1", 1, 2, [archivedEntity("keep", 2, 50), archivedEntity("old", 2, 50)]);
    source.retain(["keep"]);
    source.retain([]);
    source.retain(["keep"]);
    const many = Array.from({ length: maxHeldArchived }, (_, index) =>
      archivedEntity(`a${index}`, 3, 10),
    );
    fake.changed(1, "e1", 2, 3, many);
    expect(changes.at(-1)!.removedSessions).toEqual(["old", "a0"]);
    expect(held(source)).toContain("keep");
    expect(held(source)).toHaveLength(maxHeldArchived);
  });

  test("the bound keeps the drawer's sessions while others can go", async () => {
    const { fake, source, changes } = await live();
    source.loadArchived();
    page(fake, [archivedEntity("d1", 1, 500), archivedEntity("d2", 1, 400)], { at: 400, id: "d2" });
    await flush();
    const many = Array.from({ length: maxHeldArchived }, (_, index) =>
      archivedEntity(`a${index}`, 3, 10),
    );
    fake.changed(1, "e1", 1, 2, many);
    expect(changes.at(-1)!.removedSessions).toEqual(["a0", "a1"]);
    expect(source.getState()!.archived.sessions.map((s) => s.id)).toEqual(["d1", "d2"]);
  });
});

test("the drawer leaves room for retained results outside its pages", async () => {
  const { fake, source } = await live();
  const search = source.searchArchived("old");
  page(fake, [archivedEntity("old", 1, 1)], null);
  await search;
  const shown = maxHeldArchived - maxArchivedPageSessions;
  source.loadArchived();
  page(
    fake,
    Array.from({ length: shown }, (_, i) => archivedEntity(`d${i}`, 1, 10_000 - i)),
    { at: 10_001 - shown, id: `d${shown - 1}` },
  );
  await flush();
  expect(source.getState()!.archived.full).toBe(true);
  source.loadArchived();
  expect(fake.requests).toEqual([]);
});

test("the drawer loads no more once it shows nearly as many sessions as the source may hold", async () => {
  const { fake, source } = await live();
  const shown = maxHeldArchived - maxArchivedPageSessions + 1;
  source.loadArchived();
  page(
    fake,
    Array.from({ length: shown }, (_, index) => archivedEntity(`d${index}`, 1, 10_000 - index)),
    { at: 10_000 - shown + 1, id: `d${shown - 1}` },
  );
  await flush();
  expect(source.getState()!.archived.sessions).toHaveLength(shown);
  expect(source.getState()!.archived).toMatchObject({ more: true, full: true });
  source.loadArchived();
  expect(fake.requests).toEqual([]);
  fake.changed(1, "e1", 1, 2, [sessionEntity("d0", 2)]);
  expect(source.getState()!.archived).toMatchObject({ more: true, full: false });
});

test("a drawer that shows every archived session is not full, however many there are", async () => {
  const { fake, source } = await live();
  source.loadArchived();
  page(
    fake,
    Array.from({ length: maxHeldArchived }, (_, index) => archivedEntity(`d${index}`, 1, 1)),
    null,
  );
  await flush();
  expect(source.getState()!.archived).toMatchObject({ more: false, full: false });
});

describe("after close", () => {
  const many = Array.from({ length: 250 }, (_, index) => `r${index}`);

  async function closing() {
    const context = await live({ entities: many.map((id) => archivedEntity(id, 1, 100)) });
    const { fake, source, changes } = context;
    const statuses = vi.fn();
    source.subscribeConnection(statuses);
    return {
      ...context,
      quietAfter: async (reply: () => void) => {
        const before = source.getState();
        changes.length = 0;
        statuses.mockClear();
        source.close();
        reply();
        await flush();
        expect(fake.waiting()).toEqual([]);
        expect(changes).toEqual([]);
        expect(statuses).not.toHaveBeenCalled();
        expect(source.getState()).toBe(before);
      },
    };
  }

  test("a sessions.get reply changes nothing, and the next batch is not sent", async () => {
    const { fake, source, quietAfter } = await closing();
    source.retain(many);
    await restart(fake);
    fake.replyTo("agents.list", result({ agents: [agent("fake", "Fake agent")] }));
    await flush();
    await quietAfter(() =>
      fake.replyTo("sessions.get", result({ epoch: "e2", sessions: [], missing: ["r0"] }, 2)),
    );
  });

  test("a page changes nothing, and the one after an empty page is not asked for", async () => {
    const { fake, source, quietAfter } = await closing();
    source.loadArchived();
    await quietAfter(() => page(fake, [], { at: 5, id: "x" }));
  });

  test("a search's reply changes nothing, and the waiting search fails unsent", async () => {
    const { fake, source, quietAfter } = await closing();
    void source.searchArchived("a");
    const waiting = source.searchArchived("b");
    await quietAfter(() => page(fake, [archivedEntity("x", 1, 1)], null));
    expect(await waiting).toEqual({ ok: false, failure: { message: appFailures.not_connected } });
  });

  test("a listing of the agents renames nothing", async () => {
    const { fake, source, quietAfter } = await closing();
    void source.listAgents();
    await quietAfter(() =>
      fake.replyTo("agents.list", result({ agents: [agent("fake", "Renamed")] })),
    );
  });

  test("no action is sent, and each fails as not connected", async () => {
    const { fake, source, quietAfter } = await closing();
    await quietAfter(() => {});
    expect(await source.pin("r1")).toEqual({
      ok: false,
      failure: { message: appFailures.not_connected },
    });
    source.retryConnection();
    expect(fake.retry).not.toHaveBeenCalled();
    expect(fake.requests).toEqual([]);
  });

  test("a state read that answers late starts nothing", async () => {
    const fake = fakeServer(connectedState(1));
    const source = createServerSource(fake.server);
    const statuses = vi.fn();
    source.subscribeConnection(statuses);
    source.close();
    await flush();
    expect(fake.requests).toEqual([]);
    expect(statuses).not.toHaveBeenCalled();
  });
});

describe("a start that is waiting", () => {
  async function start(
    source: ReturnType<typeof createServerSource>,
    fake: FakeServer,
    id: string,
  ) {
    const outcome = source.startSession({
      project: "p1",
      agent: "fake",
      text: "Hello",
      mode: null,
      model: null,
      thinkingLevel: null,
    });
    fake.replyTo("sessions.start", result({ session: sessionEntity(id, 2) }));
    await flush();
    fake.replyTo("sessions.send", result({}));
    await outcome;
  }

  test(`at most ${maxAwaitedStarts} starts are awaited, the newest`, async () => {
    const { fake, source } = await live();
    const ids = Array.from({ length: maxAwaitedStarts + 1 }, (_, index) => `n${index}`);
    for (const id of ids) await start(source, fake, id);
    await restart(fake);
    expect(fake.requests.find((r) => r.method === "sessions.get")!.params).toEqual({
      sessions: ids.slice(1),
    });
  });

  async function started() {
    const context = await live();
    const outcome = context.source.startSession({
      project: "p1",
      agent: "fake",
      text: "Hello",
      mode: null,
      model: null,
      thinkingLevel: null,
    });
    context.fake.replyTo("sessions.start", result({ session: sessionEntity("s9", 2) }));
    await flush();
    context.fake.replyTo("sessions.send", result({}));
    await outcome;
    await restart(context.fake);
    expect(context.fake.requests.find((r) => r.method === "sessions.get")!.params).toEqual({
      sessions: ["s9"],
    });
    return context;
  }

  test("is held when sessions.get returns it, archived", async () => {
    const { fake, changes } = await started();
    fake.replyTo(
      "sessions.get",
      result({ epoch: "e2", sessions: [archivedEntity("s9", 1, 100)], missing: [] }, 2),
    );
    await flush();
    expect(changes.at(-1)!.sessions.map((s) => s.id)).toEqual(["s9"]);
  });

  test.each([
    ["reported missing", result({ epoch: "e2", sessions: [], missing: ["s9"] }, 2)],
    ["the call fails", { outcome: "failure", reason: "timeout" } as const],
  ])("ends as removed when %s", async (_, outcome) => {
    const { fake, changes } = await started();
    fake.replyTo("sessions.get", outcome as never);
    await flush();
    expect(changes.at(-1)!.removedSessions).toEqual(["s9"]);
  });
});

describe("search", () => {
  test("a superseded search stops at the current scan", async () => {
    const { fake, source } = await live();
    const first = source.searchArchived("old");
    page(fake, [], { at: 100, id: "next" });
    await flush();
    const second = source.searchArchived("new");
    page(fake, [], { at: 90, id: "older" });
    expect(await first).toBeNull();
    expect(fake.requests[0]?.params).toEqual({ query: "new" });
    page(fake, [], null);
    expect(await second).toEqual({ ok: true, value: [] });
  });

  test("search follows an empty scan to an older match", async () => {
    const { fake, source } = await live();
    const found = source.searchArchived("branch");
    const before = { at: 100, id: "old" };
    page(fake, [], before);
    await flush();
    expect(fake.requests[0]?.params).toEqual({ query: "branch", before });
    page(fake, [archivedEntity("match", 1, 90)], null);
    const result = await found;
    expect(result?.ok && result.value.map((row) => row.id)).toEqual(["match"]);
  });

  test("asks with the query, takes at most 10, holds them, newest archived first", async () => {
    const { fake, source } = await live();
    const found = source.searchArchived("  build api ");
    expect(fake.requests).toEqual([
      expect.objectContaining({ method: "sessions.archived", params: { query: "build api" } }),
    ]);
    page(
      fake,
      Array.from({ length: 12 }, (_, index) => archivedEntity(`m${index}`, 1, 1000 - index)),
      { at: 1, id: "m11" },
    );
    const outcome = await found;
    expect(outcome?.ok && outcome.value.map((s) => s.id)).toEqual(
      Array.from({ length: 10 }, (_, index) => `m${index}`),
    );
    expect(held(source)).toHaveLength(10);
    expect(fake.requests).toEqual([]);
  });

  test("a text longer than the server takes is cut to 200 characters, never inside a pair", async () => {
    const { fake, source } = await live();
    void source.searchArchived("🦈".repeat(201));
    expect(fake.requests).toEqual([
      expect.objectContaining({ params: { query: "🦈".repeat(200) } }),
    ]);
  });

  test("at most one is out; only the newest waiting text is sent after it, and stale ones resolve null", async () => {
    const { fake, source } = await live();
    const first = source.searchArchived("a");
    const second = source.searchArchived("ab");
    const third = source.searchArchived("abc");
    expect(fake.requests).toHaveLength(1);
    expect(await second).toBeNull();
    page(fake, [archivedEntity("x", 1, 1)], null);
    expect(await first).toBeNull();
    await flush();
    expect(fake.requests).toEqual([
      expect.objectContaining({ method: "sessions.archived", params: { query: "abc" } }),
    ]);
    page(fake, [archivedEntity("y", 1, 1)], null);
    const outcome = await third;
    expect(outcome?.ok && outcome.value.map((s) => s.id)).toEqual(["y"]);
    expect(held(source)).toEqual(["y"]);
  });

  test("pages and searches take turns: one sessions.archived call at a time", async () => {
    const { fake, source } = await live();
    source.loadArchived();
    const found = source.searchArchived("a");
    expect(fake.waiting()).toEqual(["sessions.archived"]);
    page(fake, [], null);
    await flush();
    expect(fake.requests).toEqual([expect.objectContaining({ params: { query: "a" } })]);
    page(fake, [], null);
    expect(await found).toEqual({ ok: true, value: [] });
  });

  test("what it found is kept through a reset and read again, until the next search answers", async () => {
    const { fake, source, changes } = await live();
    const first = source.searchArchived("x");
    page(fake, [archivedEntity("x1", 1, 2), archivedEntity("x2", 1, 1)], null);
    await first;
    await restart(fake);
    expect(held(source)).toEqual(["x1", "x2"]);
    expect(fake.requests.find((r) => r.method === "sessions.get")!.params).toEqual({
      sessions: ["x1", "x2"],
    });
    fake.replyTo(
      "sessions.get",
      result({ epoch: "e2", sessions: [archivedEntity("x1", 1, 2)], missing: ["x2"] }, 2),
    );
    await flush();
    expect(changes.at(-1)!.removedSessions).toEqual(["x2"]);
    const second = source.searchArchived("y");
    page(fake, [archivedEntity("y1", 1, 2)], null, "e2");
    await second;
    await restart(fake, [], "e3", 3);
    expect(held(source)).toEqual(["y1"]);
  });

  test("it finds sessions past a drawer that fills the bound, and the drawer gives up its last", async () => {
    const { fake, source } = await live();
    source.loadArchived();
    page(
      fake,
      Array.from({ length: maxHeldArchived }, (_, index) =>
        archivedEntity(`d${index}`, 1, 10_000 - index),
      ),
      { at: 10_000 - maxHeldArchived + 1, id: `d${maxHeldArchived - 1}` },
    );
    await flush();
    const search = source.searchArchived("x");
    page(fake, [archivedEntity("x1", 1, 2), archivedEntity("x2", 1, 1)], null);
    const outcome = await search;
    expect(outcome?.ok && outcome.value.map((s) => s.id)).toEqual(["x1", "x2"]);
    expect(held(source)).toHaveLength(maxHeldArchived);
    const { sessions, full } = source.getState()!.archived;
    expect(sessions.at(-1)!.id).toBe(`d${maxHeldArchived - 3}`);
    expect(full).toBe(true);
  });

  test("a failed search gives the failure, and one from another epoch is dropped", async () => {
    const { fake, source } = await live();
    const failing = source.searchArchived("a");
    fake.reply({ outcome: "error", code: "internal", message: "It broke." });
    expect(await failing).toEqual({
      ok: false,
      failure: { code: "internal", message: "It broke." },
    });
    const stale = source.searchArchived("a");
    page(fake, [archivedEntity("x", 1, 1)], null, "e9");
    expect(await stale).toEqual({ ok: false, failure: { message: archivedChangedText } });
    expect(held(source)).toEqual([]);
  });
});

describe("agents' names", () => {
  test("sessions that arrive before the names are renamed when they arrive", async () => {
    const fake = fakeServer(connectedState(1));
    const source = createServerSource(fake.server);
    await flush();
    fake.subscribed(1, { epoch: "e1", seq: 1, reset: true, entities: [sessionEntity("s1", 1)] });
    await flush();
    expect(source.getState()!.sessions[0]!.agentName).toBe("fake");
    fake.replyTo("agents.list", result({ agents: [agent("fake", "Fake agent")] }));
    await flush();
    expect(source.getState()!.sessions[0]!.agentName).toBe("Fake agent");
    expect(fake.waiting()).toEqual([]);
  });

  test("a later listing renames the agents of the sessions held", async () => {
    const { fake, source, changes } = await live({
      entities: [sessionEntity("s1", 1), sessionEntity("s2", 1, { agent: "other" })],
      agents: [agent("fake", "Fake agent"), agent("other", "Other")],
    });
    const listed = source.listAgents();
    fake.replyTo(
      "agents.list",
      result({ agents: [agent("fake", "Renamed"), agent("other", "Other")] }),
    );
    await listed;
    expect(changes.at(-1)!.sessions.map((s) => [s.id, s.agentName])).toEqual([["s1", "Renamed"]]);
  });

  test("a call while one is on its way joins it", async () => {
    const { fake, source } = await live();
    const first = source.listAgents();
    const second = source.listAgents();
    expect(second).toBe(first);
    expect(fake.waiting()).toEqual(["agents.list"]);
  });

  test(`a session of an unknown agent asks again, at most once every ${unknownAgentRetryMs / 1000} seconds`, async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const fake = fakeServer(connectedState(1));
    createServerSource(fake.server);
    await vi.advanceTimersByTimeAsync(0);
    fake.replyTo("agents.list", result({ agents: [] }));
    await vi.advanceTimersByTimeAsync(0);
    fake.subscribed(1, { epoch: "e1", seq: 1, reset: true, entities: [sessionEntity("s1", 1)] });
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.waiting()).toEqual(["agents.list"]);
    fake.replyTo("agents.list", result({ agents: [] }));
    await vi.advanceTimersByTimeAsync(unknownAgentRetryMs - 1);
    fake.changed(1, "e1", 1, 2, [sessionEntity("s2", 2)]);
    expect(fake.waiting()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    fake.changed(1, "e1", 2, 3, [sessionEntity("s3", 3)]);
    expect(fake.waiting()).toEqual(["agents.list"]);
  });
});

test("an older server keeps the ten newest archive titles even when a branch matches", async () => {
  const { fake, source } = await live();
  const search = source.searchArchived("cache");
  const titles = Array.from({ length: 10 }, (_, i) =>
    archivedEntity(String(i), 1, 20 - i, { title: "cache" }),
  );
  page(
    fake,
    [
      ...titles,
      archivedEntity("old", 1, 1, {
        title: "cache",
        worktree: { branch: "cache", state: "ready" },
      }),
    ],
    null,
  );
  const result = await search;
  expect(result?.ok && result.value.map((row) => row.id)).toEqual(titles.map((row) => row.id));
});
