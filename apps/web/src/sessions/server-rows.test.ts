import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { maxArchivedPageSessions, type Entity, type SessionEntity } from "@whaleshark/protocol";
import type { RequestOutcome } from "../desktop/server";
import { connectedState, fakeServer, machine, type FakeServer } from "../test/server";
import { maxEmptyPages, maxHeldArchived } from "./archived";
import { noArchived, type SourceChange } from "./data";
import { appFailures, titleRule } from "./project-actions";
import {
  archivedChangedText,
  createServerSource,
  maxAwaitedStarts,
  unknownAgentRetryMs,
} from "./server-source";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.useRealTimers();
});

const agent = (id: string, name: string) => ({
  id,
  name,
  state: "ready",
  version: null,
  message: null,
});

const result = (value: object, connection = 1) =>
  ({ outcome: "result", connection, result: value }) as never as RequestOutcome<never>;

function sessionEntity(id: string, seq: number, data: object = {}): SessionEntity {
  return {
    kind: "session",
    id,
    seq,
    data: {
      project: "p1",
      agent: "fake",
      title: `Title ${id}`,
      state: "idle",
      created: 1,
      lastActivity: 1,
      ...data,
    },
  } as SessionEntity;
}

const archivedEntity = (id: string, seq: number, at: number, data: object = {}) =>
  sessionEntity(id, seq, { state: "done", archivedAt: at, ...data });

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
  const fake = fakeServer(connectedState(1));
  const source = createServerSource(fake.server);
  await flush();
  fake.replyTo("agents.list", result({ agents }));
  await flush();
  fake.subscribed(1, {
    epoch: "e1",
    seq,
    reset: true,
    entities: [machine("forge", 1), ...entities],
  });
  await flush();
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

async function restart(fake: FakeServer, entities: Entity[] = [], epoch = "e2") {
  fake.setState(connectedState(2));
  fake.subscribed(2, { epoch, seq: 1, reset: true, entities: [machine("forge", 1), ...entities] });
  await flush();
}

describe("sessions", () => {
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
    const { fake, changes } = await live({ entities: [sessionEntity("s1", 1)] });
    fake.changed(1, "e1", 1, 2, [sessionEntity("s1", 2)]);
    expect(changes).toEqual([]);
  });
});

describe("actions", () => {
  test.each([
    ["pin", (s) => s.pin("s1"), "sessions.pin", { session: "s1", pinned: true }],
    ["unpin", (s) => s.unpin("s1"), "sessions.pin", { session: "s1", pinned: false }],
    [
      "rename",
      (s) => s.rename("s1", "  New \n"),
      "sessions.rename",
      { session: "s1", title: "New" },
    ],
    ["snooze", (s) => s.snooze("s1", 99), "sessions.snooze", { session: "s1", until: 99 }],
    ["wake", (s) => s.wake("s1"), "sessions.snooze", { session: "s1", until: null }],
    ["archive", (s) => s.archive("s1"), "sessions.archive", { session: "s1", archived: true }],
    ["unarchive", (s) => s.unarchive("s1"), "sessions.archive", { session: "s1", archived: false }],
    ["mark read", (s) => s.markRead("s1"), "sessions.markRead", { session: "s1" }],
    ["mark unread", (s) => s.markUnread("s1"), "sessions.markUnread", { session: "s1" }],
  ] as const satisfies readonly (readonly [
    string,
    (source: ReturnType<typeof createServerSource>) => Promise<unknown>,
    string,
    object,
  ])[])(
    "%s calls its method with its params, and succeeds with its reply",
    async (_, act, method, params) => {
      const { fake, source } = await live();
      const outcome = act(source);
      expect(fake.requests).toEqual([expect.objectContaining({ method, params })]);
      fake.reply(result({}));
      expect(await outcome).toEqual({ ok: true, value: undefined });
    },
  );

  test("a server error becomes a failure with the server's message and code", async () => {
    const { fake, source } = await live();
    const outcome = source.pin("s1");
    fake.reply({
      outcome: "error",
      code: "session_archived",
      message: "The session is archived, so it cannot be pinned",
    });
    expect(await outcome).toEqual({
      ok: false,
      failure: {
        code: "session_archived",
        message: "The session is archived, so it cannot be pinned",
      },
    });
  });

  test.each(["not_connected", "connection_lost", "timeout", "invalid"] as const)(
    "a %s failure becomes a failure with the app's own message",
    async (reason) => {
      const { fake, source } = await live();
      const outcome = source.archive("s1");
      fake.reply({ outcome: "failure", reason });
      expect(await outcome).toEqual({ ok: false, failure: { message: appFailures[reason] } });
    },
  );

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
    expect(source.getState()!.archived).toMatchObject({ loading: false, loaded: false });
    expect(held(source)).toEqual([]);
    expect(fake.waiting()).toEqual(["directory.subscribe"]);
    fake.subscribed(1, { epoch: "e1", seq: 1, reset: false, entities: [] });
    await flush();
    source.loadArchived();
    page(fake, [], null, "e9");
    await flush();
    expect(fake.requests).toEqual([]);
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
  source.loadArchived();
  expect(fake.requests).toEqual([]);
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
    ["the call fails", { outcome: "failure", reason: "connection_lost" } as const],
  ])("ends as removed when %s", async (_, outcome) => {
    const { fake, changes } = await started();
    fake.replyTo("sessions.get", outcome as never);
    await flush();
    expect(changes.at(-1)!.removedSessions).toEqual(["s9"]);
  });
});

describe("search", () => {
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
  test("names come from the agents listed when the source connects", async () => {
    const { source } = await live({
      entities: [sessionEntity("s1", 1), sessionEntity("s2", 1, { agent: "other" })],
      agents: [agent("fake", "Fake agent"), agent("other", "Other")],
    });
    expect(source.getState()!.sessions.map((s) => s.agentName)).toEqual(["Fake agent", "Other"]);
  });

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

  test("an agent not listed shows its id", async () => {
    const { source } = await live({ entities: [sessionEntity("s1", 1, { agent: "unlisted" })] });
    expect(source.getState()!.sessions[0]!.agentName).toBe("unlisted");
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

  test("a known agent asks nothing", async () => {
    const { fake } = await live();
    fake.changed(1, "e1", 1, 2, [sessionEntity("s1", 2)]);
    expect(fake.waiting()).toEqual([]);
  });
});
