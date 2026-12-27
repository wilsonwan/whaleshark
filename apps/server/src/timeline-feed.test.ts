import {
  GrowingItems,
  maxCatchUpBytes,
  maxCatchUpItems,
  maxTimelineEventBytes,
  maxTimelineSubscriptions,
  type Cursor,
  type DirectoryChanged,
  type Message,
  type TimelineChanged,
  type TimelineItem,
  type TimelineSubscribeResult,
} from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { AgentModes } from "./agent-modes.ts";
import { Directory } from "./directory.ts";
import { idleCloseMs, maxQueued, maxSessions, Sessions } from "./sessions.ts";
import { commandsRanQuery, type StoredItem } from "./session-store.ts";
import { memoryDatabase, setupConnection, setupHandlers } from "./test-connection.ts";
import {
  MemoryProcesses,
  TestClock,
  testAdapter,
  testAttachments,
  testPages,
} from "./test-sessions.ts";
import { batchMs } from "./timeline.ts";
import { splitBatch, TimelineFeed } from "./timeline-feed.ts";

const projectId = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";

const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup() {
  const db = memoryDatabase();
  db.prepare("INSERT INTO projects (id, name, path) VALUES (?, ?, ?)").run(
    projectId,
    "api",
    "/srv/api",
  );
  const clock = new TestClock();
  const directory = new Directory();
  const agent = testAdapter();
  const sessions = new Sessions({
    db,
    directory,
    adapters: [agent.adapter],
    limit: maxSessions,
    projects: {
      get: (id) => (id === projectId ? { path: "/srv/api", trust: "trusted" } : undefined),
      writeTrust: () => {},
      trustStored: () => false,
    },
    modes: new AgentModes([agent.adapter], () => {}),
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
    clock,
    attachments: testAttachments(db, clock),
    pages: testPages,
  });
  sessions.load();
  const start = () => sessions.start({ project: projectId, agent: "test" }).session.id;
  const send = async (session: string, text = "go") => {
    sessions.send({ session, text });
    await tick();
    return agent.last().options.report;
  };
  const subscribe = (session: string, cursor?: Cursor, takesGrown = false, whole = false) => {
    const events: TimelineChanged[] = [];
    const subscription = sessions.subscribe(
      { session, ...(cursor && { cursor }), ...(whole && { whole }) },
      (change) => events.push(change),
      takesGrown,
    );
    return { ...subscription, events };
  };
  const fetchAll = (session: string) => {
    const items: TimelineItem[] = [];
    let before: number | undefined;
    for (;;) {
      const page = sessions.fetch(before === undefined ? { session } : { session, before });
      items.unshift(...page.items);
      if (!page.older) return items;
      before = page.items[0]?.seq;
    }
  };
  return { db, clock, directory, sessions, agent, start, send, subscribe, fetchAll };
}

const message = (text: string, streaming = true) => ({
  kind: "agent",
  author: "Test agent",
  model: null,
  text,
  streaming,
});

function addMessages(report: (event: AdapterEvent) => void, count: number, from = 0): void {
  for (let index = from; index < from + count; index++) {
    report({ type: "item-added", key: `k${index}`, content: message(`Message ${index}`, false) });
  }
}

function merge(...lists: readonly TimelineItem[][]): TimelineItem[] {
  const held = new Map<string, TimelineItem>();
  for (const list of lists) {
    for (const item of list) {
      const current = held.get(item.id);
      if (current === undefined || current.rev < item.rev) held.set(item.id, item);
    }
  }
  return [...held.values()].sort((a, b) => a.seq - b.seq);
}

function expectFollowOn(result: TimelineSubscribeResult, events: readonly TimelineChanged[]) {
  let held = result.seq;
  for (const event of events) {
    expect(event.previous).toBe(held);
    expect(event.seq).toBeGreaterThan(event.previous);
    held = event.seq;
  }
  return held;
}

describe("the edits of a timeline", () => {
  const tool = (key: string, content: object, status = "done") => ({
    type: "item-added" as const,
    key,
    content: { kind: "tool", status, duration: 1, tool: content } as never,
  });
  const edit = (key: string) =>
    tool(key, {
      kind: "edit",
      changes: [{ change: "modified", path: `${key}.ts`, binary: true, linesOmitted: 0 }],
      changesOmitted: 0,
    });

  test("come without the rest of the conversation, a page of 200 at a time", async () => {
    const { start, send, sessions, clock, fetchAll } = setup();
    const session = start();
    const report = await send(session);
    for (let index = 0; index < 230; index++) {
      addMessages(report, 2, index * 2);
      report(edit(`edit${index}`));
    }
    clock.advance(batchMs);
    const newest = sessions.edits({ session });
    expect(newest).toMatchObject({ older: true, commandsRan: false });
    expect(newest.items).toHaveLength(200);
    const earlier = sessions.edits({ session, before: newest.items[0]!.seq });
    expect(earlier).toMatchObject({ older: false, commandsRan: false });
    expect([...earlier.items, ...newest.items]).toEqual(
      fetchAll(session).filter((item) => item.kind === "tool"),
    );
  });

  test("earlier command checks search only commands by session and sequence", () => {
    const { db } = setup();
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${commandsRanQuery}`).all("session", 20000);
    expect(plan.map((row) => row.detail).join(" ")).toContain(
      "timeline_commands (session_id=? AND seq<?)",
    );
  });

  test("say whether a command ran before them, unless it was declined", async () => {
    const { start, send, sessions, clock, fetchAll } = setup();
    const session = start();
    const report = await send(session);
    const command = {
      kind: "command",
      command: "touch x",
      exitCode: 0,
      output: "",
      outputTruncated: false,
    };
    report(tool("declined", command, "declined"));
    report(edit("first"));
    clock.advance(batchMs);
    expect(sessions.edits({ session }).commandsRan).toBe(false);
    report(tool("ran", command));
    clock.advance(batchMs);
    expect(sessions.edits({ session }).commandsRan).toBe(true);
    const before = fetchAll(session).at(-1)!.seq;
    expect(sessions.edits({ session, before }).commandsRan).toBe(false);
  });
});

describe("the cursor rules", () => {
  test("no cursor on a session with no items: a reset with no items and nothing older", () => {
    const { start, subscribe, directory } = setup();
    const session = start();
    expect(subscribe(session).result).toEqual({
      epoch: directory.epoch,
      seq: 0,
      reset: true,
      items: [],
      older: false,
    });
  });

  test("no cursor on a session of 120 items: a reset with the newest 50, and older items", async () => {
    const { start, send, subscribe, clock, fetchAll } = setup();
    const session = start();
    addMessages(await send(session), 119);
    clock.advance(batchMs);
    const { result } = subscribe(session);
    expect(result.reset).toBe(true);
    expect(result.older).toBe(true);
    expect(result.seq).toBe(120);
    expect(result.items).toEqual(fetchAll(session).slice(70));
  });

  test("another epoch, and a seq ahead of the session's, each give a reset with the newest page", async () => {
    const { start, send, subscribe, clock, directory, sessions } = setup();
    const session = start();
    addMessages(await send(session), 3);
    clock.advance(batchMs);
    const page = sessions.fetch({ session });
    const reset = { epoch: directory.epoch, seq: 4, reset: true, items: page.items, older: false };
    expect(subscribe(session, { epoch: "an epoch from before a restart", seq: 2 }).result).toEqual(
      reset,
    );
    expect(subscribe(session, { epoch: directory.epoch, seq: 5 }).result).toEqual(reset);
  });

  test("the current cursor gives no items, and no reset", async () => {
    const { start, send, subscribe, clock, directory } = setup();
    const session = start();
    addMessages(await send(session), 3);
    clock.advance(batchMs);
    expect(subscribe(session, { epoch: directory.epoch, seq: 4 }).result).toEqual({
      epoch: directory.epoch,
      seq: 4,
      reset: false,
      items: [],
      older: false,
    });
  });

  test("an older cursor gives exactly the items changed since, once each, latest version, in rev order", async () => {
    const { start, send, subscribe, clock, directory } = setup();
    const session = start();
    const report = await send(session);
    report({ type: "item-added", key: "a", content: message("One") });
    report({ type: "item-added", key: "b", content: message("Two", false) });
    report({ type: "item-added", key: "c", content: message("Three") });
    clock.advance(batchMs);
    const cursor = { epoch: directory.epoch, seq: 4 };
    report({ type: "text-appended", key: "c", text: " and more" });
    clock.advance(batchMs);
    report({ type: "text-appended", key: "a", text: " and more" });
    clock.advance(batchMs);
    report({ type: "text-appended", key: "c", text: " and the end" });
    clock.advance(batchMs);
    const { result } = subscribe(session, cursor);
    expect(result.reset).toBe(false);
    expect(result.older).toBe(false);
    expect(result.seq).toBe(7);
    expect(result.items.map((item) => [item.seq, item.rev])).toEqual([
      [2, 6],
      [4, 7],
    ]);
    expect(result.items[1]).toMatchObject({ text: "Three and more and the end" });
  });

  test("more than 500 changed items behind gives a reset; 500 is a catch-up", async () => {
    const { start, send, subscribe, clock, directory } = setup();
    const session = start();
    const report = await send(session);
    clock.advance(batchMs);
    const cursor = { epoch: directory.epoch, seq: 1 };
    addMessages(report, maxCatchUpItems);
    clock.advance(batchMs);
    const caught = subscribe(session, cursor).result;
    expect(caught.reset).toBe(false);
    expect(caught.items).toHaveLength(500);
    addMessages(report, 100, maxCatchUpItems);
    clock.advance(batchMs);
    const reset = subscribe(session, cursor).result;
    expect(reset).toMatchObject({ reset: true, seq: 601, older: true });
    expect(reset.items).toHaveLength(50);
    expect(reset.items.at(-1)?.seq).toBe(601);
  });

  test("600 versions of one streaming item are a catch-up of that item once", async () => {
    const { start, send, subscribe, clock, directory } = setup();
    const session = start();
    const report = await send(session);
    report({ type: "item-added", key: "m", content: message("") });
    clock.advance(batchMs);
    const cursor = { epoch: directory.epoch, seq: 2 };
    for (let version = 0; version < 600; version++) {
      report({ type: "text-appended", key: "m", text: "a" });
      clock.advance(batchMs);
    }
    const { result } = subscribe(session, cursor);
    expect(result.reset).toBe(false);
    expect(result.seq).toBe(602);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ seq: 2, rev: 602, text: "a".repeat(600) });
  });

  test("more than 8 MiB of changed items behind gives a reset", async () => {
    const { start, send, subscribe, clock, directory, sessions } = setup();
    const session = start();
    const report = await send(session);
    clock.advance(batchMs);
    const cursor = { epoch: directory.epoch, seq: 1 };
    const count = Math.ceil(maxCatchUpBytes / 1_000_000) + 1;
    for (let index = 0; index < count; index++) {
      report({
        type: "item-added",
        key: `big${index}`,
        content: message(String(index).repeat(1_000_000).slice(0, 1_000_000), false),
      });
    }
    clock.advance(batchMs);
    const { result } = subscribe(session, cursor);
    expect(result.reset).toBe(true);
    expect(result.seq).toBe(1 + count);
    expect(result.items).toEqual(sessions.fetch({ session }).items);
    expect(result.items.length).toBeLessThan(count + 1);
    expect(result.older).toBe(true);
  });
});

describe("ordering", () => {
  test("batches reach every subscriber in order, each event following on from the one before", async () => {
    const { start, send, subscribe, clock, fetchAll } = setup();
    const session = start();
    const first = subscribe(session);
    const second = subscribe(session);
    const report = await send(session);
    report({ type: "item-added", key: "m", content: message("Hello") });
    clock.advance(batchMs);
    report({ type: "text-appended", key: "m", text: ", world" });
    report({
      type: "item-added",
      key: "t",
      content: { kind: "thinking", text: "Hm", streaming: true },
    });
    clock.advance(batchMs);
    report({ type: "turn-ended", outcome: "done" });
    for (const { result, events } of [first, second]) {
      expect(events.map((event) => [event.previous, event.seq])).toEqual([
        [0, 1],
        [1, 2],
        [2, 4],
        [4, 6],
      ]);
      expectFollowOn(result, events);
      expect(merge(result.items, ...events.map((event) => event.items))).toEqual(fetchAll(session));
    }
    expect(second.events).toEqual(first.events);
  });

  test("a subscription between two batches gets the first in its reply and the second as an event", async () => {
    const { start, send, subscribe, clock, directory } = setup();
    const session = start();
    const report = await send(session);
    const cursor = { epoch: directory.epoch, seq: 1 };
    report({ type: "item-added", key: "m", content: message("First") });
    clock.advance(batchMs);
    const late = subscribe(session, cursor);
    report({ type: "text-appended", key: "m", text: " and second" });
    clock.advance(batchMs);
    expect(late.result).toMatchObject({ seq: 2, reset: false });
    expect(late.result.items).toEqual([expect.objectContaining({ rev: 2, text: "First" })]);
    expect(late.events).toEqual([
      expect.objectContaining({
        previous: 2,
        seq: 3,
        items: [expect.objectContaining({ rev: 3, text: "First and second" })],
      }),
    ]);
  });

  test("a turn's settling reaches a subscriber before the directory changes its state", async () => {
    const { start, send, sessions, directory, clock } = setup();
    const session = start();
    const seen: string[] = [];
    directory.subscribe(undefined, (change: DirectoryChanged) => {
      for (const entity of change.entities) {
        if (entity.kind === "session") seen.push(`state ${entity.data.state}`);
      }
    });
    sessions.subscribe({ session }, (change) => seen.push(`items to ${change.seq}`));
    const report = await send(session);
    report({ type: "item-added", key: "m", content: message("Working") });
    clock.advance(batchMs);
    const stopped = sessions.stop({ session });
    clock.advance(10_000);
    await stopped;
    expect(seen).toEqual([
      "items to 1",
      "state working",
      "items to 2",
      "state working",
      "items to 4",
      "state stopped",
    ]);
  });

  test("each event names its session, and two sessions follow on by their own seq", async () => {
    const { start, send, sessions, clock } = setup();
    const one = start();
    const two = start();
    const events: TimelineChanged[] = [];
    const results = [one, two].map(
      (session) => sessions.subscribe({ session }, (change) => events.push(change)).result,
    );
    const reportOne = await send(one);
    const reportTwo = await send(two);
    reportOne({ type: "item-added", key: "a", content: message("One") });
    reportTwo({ type: "item-added", key: "a", content: message("Two") });
    clock.advance(batchMs);
    reportOne({ type: "turn-ended", outcome: "done" });
    for (const [index, session] of [one, two].entries()) {
      const own = events.filter((event) => event.session === session);
      expect(own.length).toBeGreaterThan(0);
      expectFollowOn(results[index] as TimelineSubscribeResult, own);
    }
  });

  test("an unsubscribed listener receives nothing more", async () => {
    const { start, send, subscribe, clock } = setup();
    const session = start();
    const subscription = subscribe(session);
    const report = await send(session);
    expect(subscription.events).toHaveLength(1);
    subscription.unsubscribe();
    report({ type: "item-added", key: "m", content: message("Unseen") });
    clock.advance(batchMs);
    expect(subscription.events).toHaveLength(1);
  });
});

describe("text that grows", () => {
  const word = "a word of the reply, ";
  const versions = 200;

  test("goes once to a subscriber that takes grown items, and whole to one that does not", async () => {
    const { clock, start, send, subscribe, fetchAll } = setup();
    const session = start();
    const less = subscribe(session, undefined, true);
    const whole = subscribe(session);
    const report = await send(session);
    report({ type: "item-added", key: "m", content: message(word) });
    clock.advance(batchMs);
    for (let version = 0; version < versions; version++) {
      report({ type: "text-appended", key: "m", text: word });
      clock.advance(batchMs);
    }
    report({ type: "turn-ended", outcome: "done" });

    const items = new GrowingItems(less.result.items);
    const made = less.events.map((change) => items.receive(change)!);
    expect(merge(...made)).toEqual(fetchAll(session));
    expect(merge(...whole.events.map((change) => change.items))).toEqual(fetchAll(session));
    expect(whole.events.every((change) => change.grown === undefined)).toBe(true);
    const envelope = 500;
    expect(JSON.stringify(less.events).length).toBeLessThan(
      versions * (word.length + envelope) + 10 * envelope,
    );
    expect(JSON.stringify(whole.events).length).toBeGreaterThan(
      (versions * versions * word.length) / 2,
    );
  });

  test("a version after a new subscription grows only from what that subscription sent, and never when it asks for whole items", async () => {
    const { clock, directory, start, send, subscribe } = setup();
    const session = start();
    const report = await send(session);
    report({ type: "item-added", key: "m", content: message(word.repeat(9)) });
    clock.advance(batchMs);
    const first = subscribe(session, undefined, true);
    const cursor = { epoch: directory.epoch, seq: first.result.seq };
    const behind = subscribe(session, cursor, true);
    const whole = subscribe(session, cursor, true, true);
    expect(behind.result.items).toEqual([]);
    for (const text of ["one", "two"]) {
      report({ type: "text-appended", key: "m", text });
      clock.advance(batchMs);
    }
    const shape = (events: readonly TimelineChanged[]) =>
      events.map(({ items, grown }) => [items.length, grown?.length ?? 0]);
    expect(shape(first.events)).toEqual([
      [0, 1],
      [0, 1],
    ]);
    expect(shape(whole.events)).toEqual([
      [1, 0],
      [1, 0],
    ]);
    expect(shape(behind.events)).toEqual([
      [1, 0],
      [0, 1],
    ]);
  });

  test("several versions in one event come as one, and a subscriber that missed events catches up", async () => {
    const { clock, directory, start, send, subscribe, fetchAll } = setup();
    const session = start();
    const { result, events, unsubscribe } = subscribe(session, undefined, true);
    const report = await send(session);
    const write = (...texts: string[]) => {
      for (const text of texts) report({ type: "text-appended", key: "m", text });
      clock.advance(batchMs);
    };
    report({ type: "item-added", key: "m", content: message(word.repeat(9)) });
    clock.advance(batchMs);
    const items = new GrowingItems(result.items);
    const made = events.splice(0).flatMap((change) => items.receive(change)!);
    write("one ", "two ", "three ");
    expect(events).toHaveLength(1);
    expect(events[0]!.grown).toMatchObject([{ item: { text: "one two three " } }]);
    made.push(...items.receive(events[0]!)!);
    unsubscribe();
    write("missed ");
    const again = subscribe(session, { epoch: directory.epoch, seq: events[0]!.seq }, true);
    const held = new GrowingItems(again.result.items);
    write("after");
    expect(again.events[0]!.grown).toMatchObject([{ item: { text: "after" } }]);
    const later = again.events.flatMap((change) => held.receive(change)!);
    expect(merge(made, again.result.items, later)).toEqual(fetchAll(session));
  });

  test("after a gap a version comes whole, since the subscriber no longer has the item", () => {
    const feed = new TimelineFeed("s", "e");
    const events: TimelineChanged[] = [];
    const written = (rev: number, text: string) => ({
      id: "m",
      seq: 1,
      rev,
      time: 0,
      open: true,
      body: JSON.stringify({ id: "m", seq: 1, rev, time: 0, ...message(text) }),
    });
    feed.subscribe(
      { changedSince: () => [], page: () => ({ bodies: [], older: false }) },
      0,
      undefined,
      (change) => events.push(change),
      true,
    );
    const text = word.repeat(9);
    feed.publish({ previous: 0, seq: 1, versions: [written(1, text)] });
    feed.publish({ previous: 1, seq: 2, versions: [written(2, `${text} two`)] });
    feed.publish({ previous: 3, seq: 4, versions: [] });
    feed.publish({ previous: 4, seq: 5, versions: [written(5, `${text} two three`)] });
    expect(events.map(({ items, grown }) => [items.length, grown?.length ?? 0])).toEqual([
      [1, 0],
      [0, 1],
      [0, 0],
      [1, 0],
    ]);
  });

  test("a version that masks an earlier part comes whole", async () => {
    const { clock, start, send, subscribe } = setup();
    const session = start();
    const { events } = subscribe(session, undefined, true);
    const report = await send(session);
    report({ type: "item-added", key: "m", content: message(word.repeat(9)) });
    clock.advance(batchMs);
    report({ type: "item-changed", key: "m", content: message("Other: " + word.repeat(9)) });
    clock.advance(batchMs);
    expect(events.at(-1)).toMatchObject({ items: [{ text: "Other: " + word.repeat(9) }] });
    expect(events.at(-1)!.grown).toBeUndefined();
  });
});

describe("text that grows and a given secret", () => {
  const value = "tok-wjqzvkxu";
  const text = "The reply says a good deal before the token comes, which is ";

  async function writing(giveFirst: boolean) {
    const { clock, start, send, sessions, subscribe, fetchAll } = setup();
    const session = start();
    const { result, events } = subscribe(session, undefined, true);
    const report = await send(session);
    const give = async () => {
      const supplied = sessions.askForSecret(
        session,
        { label: "Token", reason: null },
        new AbortController().signal,
      );
      const request = sessions.read({ sessions: [session] }).sessions[0]!.data.request!.id;
      sessions.answer({ session, request, answer: { kind: "secret", value } });
      await supplied;
    };
    if (giveFirst) await give();
    report({ type: "item-added", key: "m", content: message(text) });
    clock.advance(batchMs);
    const items = new GrowingItems(result.items);
    const shown = () => {
      const made = events.splice(0).flatMap((change) => items.receive(change)!);
      return made.findLast((item) => item.kind === "agent")?.text;
    };
    const append = (more: string) => {
      report({ type: "text-appended", key: "m", text: more });
      clock.advance(batchMs);
    };
    return { append, give, shown, events, stored: () => fetchAll(session) };
  }

  test("its first part is never sent, and its last part brings the mask", async () => {
    const { append, shown, events, stored } = await writing(true);
    expect(shown()).toBe(text);
    append(value.slice(0, 7));
    expect(JSON.stringify(events)).not.toContain(value.slice(0, 4));
    append(value.slice(7) + " here");
    expect(JSON.stringify(events)).not.toContain(value.slice(7));
    const now = shown();
    expect(now).toMatch(/^The reply says .* which is .+ here$/);
    expect(now).not.toContain("wjqz");
    expect(stored()).toContainEqual(expect.objectContaining({ text: now }));
  });

  test("a value sent before it was given is replaced in the whole text", async () => {
    const { append, give, shown, events } = await writing(false);
    append(value + " and more");
    expect(shown()).toContain(value);
    await give();
    append(", the end");
    expect(events.every((change) => !JSON.stringify(change).includes(value))).toBe(true);
    const now = shown();
    expect(now).toMatch(/ and more, the end$/);
    expect(now).not.toContain(value);
  });
});

describe("splitting", () => {
  const version = (rev: number, bytes: number, id = `item-${rev}`): StoredItem => ({
    seq: rev,
    id,
    rev,
    open: false,
    body: JSON.stringify({ id, text: "x".repeat(bytes) }),
  });

  test("a batch within 8 MiB is one event; a larger one is several that follow on", () => {
    expect(splitBatch({ previous: 4, seq: 6, versions: [version(5, 10), version(6, 10)] })).toEqual(
      [{ previous: 4, seq: 6, bodies: [version(5, 10).body, version(6, 10).body] }],
    );
    const versions = Array.from({ length: 10 }, (_, index) => version(11 + index, 1_000_000));
    const parts = splitBatch({ previous: 10, seq: 20, versions });
    expect(parts.map((part) => [part.previous, part.seq, part.bodies.length])).toEqual([
      [10, 18, 8],
      [18, 20, 2],
    ]);
    for (const part of parts) {
      const bytes = part.bodies.reduce((sum, body) => sum + Buffer.byteLength(body) + 1, 0);
      expect(bytes).toBeLessThanOrEqual(maxTimelineEventBytes);
    }
  });

  test("an item appears once, in its latest version, in rev order", () => {
    const parts = splitBatch({
      previous: 0,
      seq: 3,
      versions: [version(2, 1, "b"), version(3, 2, "a"), version(1, 3, "a")],
    });
    expect(parts).toEqual([
      { previous: 0, seq: 3, bodies: [version(2, 1, "b").body, version(3, 2, "a").body] },
    ]);
  });

  test("a settling batch over 8 MiB reaches a subscriber as several events of at most 8 MiB", async () => {
    const { start, send, subscribe, clock, fetchAll, sessions } = setup();
    const session = start();
    const subscription = subscribe(session);
    const report = await send(session);
    for (let index = 0; index < 10; index++) {
      report({ type: "item-added", key: `m${index}`, content: message("") });
    }
    clock.advance(batchMs);
    for (let index = 0; index < 10; index++) {
      report({ type: "text-appended", key: `m${index}`, text: "y".repeat(900_000) });
    }
    const stopped = sessions.stop({ session });
    report({ type: "turn-ended", outcome: "interrupted" });
    await stopped;
    const settling = subscription.events.slice(2);
    expect(settling.length).toBeGreaterThan(1);
    for (const event of settling) {
      const bytes = event.items.reduce(
        (sum, item) => sum + Buffer.byteLength(JSON.stringify(item)) + 1,
        0,
      );
      expect(bytes).toBeLessThanOrEqual(maxTimelineEventBytes);
    }
    expectFollowOn(subscription.result, subscription.events);
    expect(
      merge(subscription.result.items, ...subscription.events.map((event) => event.items)),
    ).toEqual(fetchAll(session));
  });
});

describe("the methods on a connection", () => {
  function connected() {
    const db = memoryDatabase();
    db.prepare("INSERT INTO projects (id, name, path, trust) VALUES (?, ?, ?, ?)").run(
      projectId,
      "api",
      "/srv/api",
      "trusted",
    );
    const agent = testAdapter();
    const logs: string[] = [];
    const directory = new Directory();
    const client = setupConnection({
      directory,
      handlers: setupHandlers({
        db,
        directory,
        adapters: [agent.adapter],
        log: (line) => logs.push(line),
      }),
    });
    client.hello();
    let id = 1;
    const replyTo = (request: number, method: string): Message => {
      const reply = client.sent.find(
        (message) => message.type === "reply" && message.id === request,
      );
      if (!reply) throw new Error(`No reply to ${method}`);
      return reply;
    };
    const call = (method: string, params?: unknown): Message => {
      const request = id++;
      client.request(request, method, params);
      return replyTo(request, method);
    };
    const start = async () => {
      const request = id++;
      client.request(request, "sessions.start", { project: projectId, agent: "test" });
      await new Promise((resolve) => setImmediate(resolve));
      const reply = replyTo(request, "sessions.start");
      if (reply.type !== "reply" || !reply.result) throw new Error("The start failed");
      return (reply.result as { session: { id: string } }).session.id;
    };
    const later = async (method: string, params: unknown) => {
      const request = id++;
      client.request(request, method, params);
      return vi.waitFor(() => replyTo(request, method));
    };
    return { client, call, later, start, logs, directory };
  }

  test("a cursor with a seq of -1 or an epoch of 500 characters gets invalid_params, and the connection stays open", async () => {
    const { client, call, start, directory } = connected();
    const session = await start();
    for (const cursor of [
      { epoch: directory.epoch, seq: -1 },
      { epoch: "e".repeat(500), seq: 1 },
    ]) {
      expect(call("timeline.subscribe", { session, cursor })).toMatchObject({
        error: { code: "invalid_params" },
      });
    }
    expect(client.connection.subscriptions).toEqual([]);
    expect(call("ping")).toMatchObject({ result: {} });
    expect(client.connection.state).toBe("open");
  });

  test("an unknown session gets not_found, and unsubscribing from one succeeds", () => {
    const { call } = connected();
    expect(call("timeline.subscribe", { session: "nope" })).toMatchObject({
      error: { code: "not_found", message: 'No session has the id "nope"' },
    });
    expect(call("timeline.unsubscribe", { session: "nope" })).toMatchObject({ result: {} });
  });

  test("a second subscribe to a session replaces the first, and unsubscribe ends it", async () => {
    const { client, call, start } = connected();
    const session = await start();
    expect(call("timeline.subscribe", { session })).toMatchObject({ result: { reset: true } });
    expect(call("timeline.subscribe", { session })).toMatchObject({ result: { reset: true } });
    expect(client.connection.subscriptions).toEqual([`timeline:${session}`]);
    expect(call("timeline.unsubscribe", { session })).toMatchObject({ result: {} });
    expect(client.connection.subscriptions).toEqual([]);
  });

  test("the 101st subscription gets too_many_subscriptions with one log line, and the others stay", async () => {
    const { client, call, later, start, logs } = connected();
    const sessions = await Promise.all(
      Array.from({ length: maxTimelineSubscriptions + 1 }, () => start()),
    );
    for (const session of sessions.slice(0, maxTimelineSubscriptions)) {
      expect(call("timeline.subscribe", { session })).toMatchObject({ result: { reset: true } });
    }
    const last = sessions.at(-1) as string;
    expect(call("timeline.subscribe", { session: last })).toMatchObject({
      error: {
        code: "too_many_subscriptions",
        message:
          "This connection already follows 100 timelines, its most, so it cannot follow another",
      },
    });
    expect(logs.filter((line) => line.startsWith("Refused"))).toEqual([
      `Refused a subscription to the timeline of session ${last}: the connection already follows 100 timelines`,
    ]);
    expect(client.connection.subscriptions).toHaveLength(maxTimelineSubscriptions);
    expect(call("timeline.subscribe", { session: sessions[0] })).toMatchObject({ result: {} });
    expect(await later("directory.subscribe", {})).toMatchObject({ result: {} });
    expect(client.connection.subscriptions).toHaveLength(maxTimelineSubscriptions + 1);
  });
});
