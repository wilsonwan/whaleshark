import { expect, test, vi } from "vite-plus/test";
import {
  archivedEntity,
  connectedState,
  flush,
  liveSource,
  restart,
  result,
  sessionEntity,
  type FakeServer,
} from "../test/server";
import { maxHeldArchived } from "./archived";

const gets = (fake: FakeServer) =>
  fake.requests.filter(({ method }) => method === "sessions.get").map(({ params }) => params);
const sender = "x/" + "🐋".repeat(198);
const from = { session: sender };

test.each(["startedBy", "parent"] as const)(
  "the %s link survives directory changes, archive pages, searches and individual reads",
  async (field) => {
    const { fake, source } = await liveSource({
      entities: [sessionEntity("a", 1), sessionEntity("b", 1, { [field]: null })],
    });
    const launcher = (id: string) => source.getState()!.sessions.find((s) => s.id === id)?.[field];
    expect(launcher("a")).toBeUndefined();
    expect(launcher("b")).toBeNull();
    fake.changed(1, "e1", 1, 2, [sessionEntity("a", 2, { [field]: sender })]);
    expect(launcher("a")).toBe(sender);
    source.loadArchived();
    fake.replyTo(
      "sessions.archived",
      result({
        epoch: "e1",
        sessions: [archivedEntity("page", 1, 3, { [field]: sender })],
        next: null,
      }),
    );
    await flush();
    expect(launcher("page")).toBe(sender);
    const search = source.searchArchived("search");
    fake.replyTo(
      "sessions.archived",
      result({
        epoch: "e1",
        sessions: [archivedEntity("search", 1, 2, { [field]: sender })],
        next: null,
      }),
    );
    await search;
    expect(launcher("search")).toBe(sender);
    source.showReference(sender);
    await flush();
    expect(gets(fake)).toEqual([{ sessions: [sender] }]);
    fake.replyTo(
      "sessions.get",
      result({
        epoch: "e1",
        sessions: [archivedEntity(sender, 1, 1, { [field]: "earlier", unread: true })],
        missing: [],
      }),
    );
    await flush();
    expect(launcher(sender)).toBe("earlier");
    source.showReference(sender);
    await flush();
    expect(fake.waiting()).toEqual([]);
  },
);

test("queue reads keep senders by entry through a reorder and never send", async () => {
  const { fake, source } = await liveSource({
    entities: [sessionEntity("a", 1, { startedBy: "launcher" })],
  });
  const steer = { id: "s", kind: "steer", text: "First", at: 1, from };
  const held = { id: "f", kind: "follow-up", text: "Later", at: 2, from: { session: "other" } };
  const human = { id: "p", kind: "follow-up", text: "Mine", at: 3 };
  const future = { id: "u", kind: "future", text: "Next", at: 4, from };
  for (const entries of [
    [steer, held, human],
    [human, held, steer],
  ]) {
    const reply = source.queue("a");
    fake.replyTo("sessions.queue", result({ entries: [...entries, future] }));
    expect(await reply).toStrictEqual({
      ok: true,
      value: [...entries, { ...future, kind: "unknown" }],
    });
    expect(fake.waiting()).toEqual([]);
  }
});

test("paged messages, live deliveries and question revisions after reconnect use each item's own origin", async () => {
  const { fake, source } = await liveSource({
    entities: [sessionEntity("a", 1, { startedBy: "launcher" })],
  });
  const message = { kind: "user", id: "u", seq: 1, rev: 1, time: 1, text: "Start", from } as const;
  const question = {
    kind: "request",
    id: "q",
    request: "q",
    seq: 2,
    rev: 2,
    time: 2,
    outcome: "open",
    details: {
      kind: "question",
      questions: [{ text: "Where?", header: null, options: [], multiple: false, written: true }],
    },
  } as const;
  const page = source.fetchTimeline("a", 3);
  fake.replyTo("timeline.fetch", result({ items: [message, question], older: false }));
  expect((await page).items).toEqual([message, question]);
  const listener = { item: vi.fn(), reload: vi.fn() };
  source.subscribeTimeline("a", listener);
  fake.replyTo(
    "timeline.subscribe",
    result({ epoch: "t", seq: 2, reset: true, items: [question], older: true }),
  );
  await flush();
  expect(listener.reload).toHaveBeenCalledWith({ items: [question], hasOlder: true });
  const delivered = { ...message, id: "v", seq: 3, rev: 3, from: { session: "other" } };
  fake.emit({
    kind: "event",
    name: "timeline.changed",
    connection: 1,
    data: { session: "a", epoch: "t", previous: 2, seq: 3, items: [delivered] },
  });
  expect(listener.item).toHaveBeenCalledWith(delivered);
  fake.setState(connectedState(2));
  const closed = { ...question, rev: 4, outcome: "dismissed", answeredBy: from };
  fake.replyTo(
    "timeline.subscribe",
    result({ epoch: "t", seq: 4, reset: false, items: [closed] }, 2),
  );
  await flush();
  expect(listener.item).toHaveBeenLastCalledWith(closed);
});

test("visible references share serial batches of 100, including reads already in flight", async () => {
  const { fake, source } = await liveSource({ entities: [sessionEntity("here", 1)] });
  const ids = Array.from({ length: 101 }, (_, i) => String(i));
  source.showReference("here");
  for (const id of ids) {
    source.showReference(id);
    source.showReference(id)();
  }
  source.showReference("gone")();
  await flush();
  expect(gets(fake)).toEqual([{ sessions: ids.slice(0, 100) }]);
  source.showReference("1");
  source.showReference("100");
  await flush();
  expect(fake.waiting()).toEqual(["sessions.get"]);
  fake.replyTo("sessions.get", result({ epoch: "e1", sessions: [], missing: ids.slice(0, 100) }));
  await flush();
  expect(gets(fake)).toEqual([{ sessions: ["100"] }]);
  fake.replyTo("sessions.get", { outcome: "failure", reason: "timeout" });
  await flush();
  expect(fake.waiting()).toEqual([]);
  source.showReference("100");
  await flush();
  expect(gets(fake)).toEqual([{ sessions: ["100"] }]);
});

test("a miss and a failure wait for reconnect, only while shown, then share the reset read with history", async () => {
  const { fake, source } = await liveSource({ entities: [sessionEntity("keep", 1)] });
  source.retain(["keep"]);
  source.showReference("keep");
  source.showReference("missing");
  const stop = source.showReference("left");
  await flush();
  fake.replyTo("sessions.get", result({ epoch: "e1", sessions: [], missing: ["missing", "left"] }));
  await flush();
  stop();
  source.showReference("failed");
  await flush();
  fake.replyTo("sessions.get", { outcome: "failure", reason: "timeout" });
  await flush();
  expect(fake.waiting()).toEqual([]);
  fake.setState(connectedState(2));
  fake.subscribed(2, { epoch: "e1", seq: 1, reset: false, entities: [] });
  await flush();
  expect(gets(fake)).toEqual([{ sessions: ["missing", "failed"] }]);
  await restart(fake, [], "e1", 3);
  expect(gets(fake)).toHaveLength(1);
  fake.replyTo(
    "sessions.get",
    result({ epoch: "e1", sessions: [archivedEntity("missing", 8, 8)], missing: ["failed"] }, 2),
  );
  await flush();
  expect(source.getState()!.sessions.map((s) => s.id)).toEqual(["keep"]);
  expect(gets(fake)).toEqual([{ sessions: ["keep", "missing", "failed"] }]);
});

test("live data wins over obsolete and missing reads, and a displayed archived name can be evicted", async () => {
  const { fake, source } = await liveSource();
  source.showReference("old");
  source.showReference("new");
  source.showReference("archive");
  await flush();
  fake.changed(1, "e1", 1, 2, [
    sessionEntity("old", 2, { title: "Renamed" }),
    sessionEntity("new", 2),
  ]);
  fake.replyTo(
    "sessions.get",
    result({
      epoch: "e1",
      sessions: [sessionEntity("old", 1), archivedEntity("archive", 1, 1)],
      missing: ["new"],
    }),
  );
  await flush();
  expect(source.getState()!.sessions.map((s) => s.title)).toEqual([
    "Renamed",
    "Title new",
    "Title archive",
  ]);
  fake.changed(
    1,
    "e1",
    2,
    3,
    Array.from({ length: maxHeldArchived }, (_, i) => archivedEntity(String(i), 3, i + 2)),
  );
  await flush();
  const archived = source.getState()!.sessions.filter((s) => s.archivedAt !== null);
  expect(archived).toHaveLength(1000);
  expect(archived.some((s) => s.id === "archive")).toBe(false);
  expect(fake.waiting()).toEqual([]);
});

test("a switch discards old lookups even with identical ids, and closing stops further batches", async () => {
  const { fake, source } = await liveSource();
  const stop = source.showReference(sender);
  await flush();
  source.showReference("left");
  fake.setState(connectedState(2, "0", [], "other"));
  fake.subscribed(2, { epoch: "e1", seq: 1, reset: true, entities: [] });
  await flush();
  fake.replyTo(
    "sessions.get",
    result({ epoch: "e1", sessions: [archivedEntity(sender, 1, 1)], missing: [] }),
  );
  await flush();
  expect(gets(fake)).toEqual([]);
  expect(source.getState()!.sessions).toEqual([]);
  source.showReference(sender);
  stop();
  await flush();
  expect(gets(fake)).toEqual([{ sessions: [sender] }]);
  source.showReference("later");
  source.close();
  fake.replyTo(
    "sessions.get",
    result({ epoch: "e1", sessions: [archivedEntity(sender, 1, 1)], missing: [] }, 2),
  );
  await flush();
  expect(gets(fake)).toEqual([]);
  expect(source.getState()!.sessions).toEqual([]);
});

test("a fresh reference while an obsolete read is outstanding waits for its own result", async () => {
  const { fake, source } = await liveSource();
  const stop = source.showReference("b");
  await flush();
  stop();
  await restart(fake);
  source.showReference("b");
  await flush();
  expect(gets(fake)).toHaveLength(1);
  fake.replyTo(
    "sessions.get",
    result({ epoch: "e1", sessions: [archivedEntity("b", 1, 1)], missing: [] }),
  );
  await flush();
  expect(source.getState()!.sessions).toEqual([]);
  expect(gets(fake)).toEqual([{ sessions: ["b"] }]);
  fake.replyTo(
    "sessions.get",
    result(
      { epoch: "e2", sessions: [archivedEntity("b", 1, 1, { title: "Fresh" })], missing: [] },
      2,
    ),
  );
  await flush();
  expect(source.getState()!.sessions[0]?.title).toBe("Fresh");
});
