import { describe, expect, test, vi } from "vite-plus/test";
import type { Entity, GrownItem, TimelineItem as ServerItem } from "@whaleshark/protocol";
import type { RequestOutcome } from "../desktop/server";
import { connectedState, fakeServer, machine, onLocal, type FakeServer } from "../test/server";
import type { TimelineItem } from "../timeline";
import type { TimelineListener } from "./data";
import { appFailures } from "./project-actions";
import { createServerSource, subscribeRetryMs } from "./server-source";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function sessionEntity(id: string, seq: number, data: Record<string, unknown> = {}): Entity {
  return {
    kind: "session",
    id,
    seq,
    data: {
      project: "p1",
      agent: "fake",
      title: "",
      state: "idle",
      created: 100,
      lastActivity: 200,
      ...data,
    },
  } as Entity;
}

const userItem = (seq: number, rev = seq): ServerItem => ({
  id: `i${seq}`,
  seq,
  rev,
  time: 1,
  kind: "user",
  text: `Message ${seq}`,
});

async function live(entities: Entity[] = []) {
  const fake = fakeServer(connectedState(1));
  const source = createServerSource(fake.server);
  await flush();
  fake.replyTo("directory.subscribe", {
    outcome: "result",
    connection: 1,
    result: { epoch: "e1", seq: 1, reset: true, entities: [machine("forge", 1), ...entities] },
  });
  await flush();
  return { fake, source };
}

function recorder() {
  const received: Array<{ item: string } | { reload: string[]; hasOlder: boolean }> = [];
  const listener: TimelineListener = {
    item: (item) => received.push({ item: item.id }),
    reload: (page) =>
      received.push({ reload: page.items.map((item) => item.id), hasOlder: page.hasOlder }),
  };
  return { received, listener };
}

function subscribed(
  fake: FakeServer,
  result: { seq: number; reset: boolean; items: ServerItem[]; older?: boolean; epoch?: string },
  connection = 1,
) {
  const { epoch = "e1", older = false, ...rest } = result;
  fake.replyTo("timeline.subscribe", {
    outcome: "result",
    connection,
    result: { epoch, older, ...rest },
  });
}

function changed(
  fake: FakeServer,
  change: {
    previous: number;
    seq: number;
    items: ServerItem[];
    grown?: GrownItem[];
    epoch?: string;
    session?: string;
  },
  connection = 1,
) {
  const { epoch = "e1", session = "s1", ...rest } = change;
  fake.emit({
    kind: "event",
    connection,
    name: "timeline.changed",
    data: { session, epoch, ...rest },
  });
}

function timelineRequests(fake: FakeServer) {
  return fake.requests.filter((request) => request.method.startsWith("timeline."));
}

describe("sessions", () => {
  test("a session in a reset, a catch-up and an event becomes a session the UI shows", async () => {
    const { fake, source } = await live([sessionEntity("s1", 1, { state: "working" })]);
    const expected = {
      machine: "local",
      id: "s1",
      project: "p1",
      agent: "fake",
      agentName: "fake",
      mode: null,
      title: "",
      state: "working",
      unread: false,
      pinnedAt: null,
      snoozedUntil: null,
      archivedAt: null,
      created: 100,
      lastActivity: 200,
      queue: { count: 0, version: 0 },
      model: null,
      thinkingLevel: null,
      context: null,
      hold: null,
      worktree: null,
      pullRequest: null,
    };
    expect(source.getState()?.sessions).toEqual([expected]);

    const listener = vi.fn();
    source.subscribe(listener);
    fake.changed(1, "e1", 1, 2, [sessionEntity("s1", 2, { state: "done", lastActivity: 300 })]);
    expect(source.getState()?.sessions).toEqual([
      { ...expected, state: "done", lastActivity: 300 },
    ]);
    expect(listener).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessions: [{ ...expected, state: "done", lastActivity: 300 }] }),
    );

    fake.setState({ state: "not-running", connectedBefore: true, ...onLocal });
    fake.setState(connectedState(2));
    fake.replyTo("directory.subscribe", {
      outcome: "result",
      connection: 2,
      result: { epoch: "e1", seq: 3, reset: false, entities: [sessionEntity("s2", 3)] },
    });
    await flush();
    expect(source.getState()?.sessions.map((session) => session.id)).toEqual(["s1", "s2"]);
  });

  test("the directory supplies, updates and clears a session's pull request summary", async () => {
    const pullRequest = { number: 12, state: "open", checks: "pending", failed: 0, pending: 2 };
    const { fake, source } = await live([sessionEntity("s1", 1, { pullRequest })]);
    expect(source.getState()?.sessions[0]?.pullRequest).toEqual(pullRequest);
    const listener = vi.fn();
    source.subscribe(listener);
    const failed = { ...pullRequest, checks: "failed", failed: 1, pending: 0 };
    fake.changed(1, "e1", 1, 2, [sessionEntity("s1", 2, { pullRequest: failed })]);
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ sessions: [expect.objectContaining({ pullRequest: failed })] }),
    );
    fake.changed(1, "e1", 2, 3, [sessionEntity("s1", 3, { pullRequest: null })]);
    expect(source.getState()?.sessions[0]?.pullRequest).toBeNull();
  });

  test("the directory reports work between turns without opening the timeline", async () => {
    const work = { hasRunningSubagents: true, unconfirmedCommands: true };
    const { fake, source } = await live([sessionEntity("s1", 1, work)]);
    const session = () => source.getState()?.sessions[0];
    expect(session()).toMatchObject({ state: "idle", ...work });
    fake.changed(1, "e1", 1, 2, [sessionEntity("s1", 2)]);
    expect(session()?.hasRunningSubagents).toBeFalsy();
    expect(session()?.unconfirmedCommands).toBeFalsy();
    expect(timelineRequests(fake)).toEqual([]);
  });

  test("a reset that leaves out a session removes it", async () => {
    const { fake, source } = await live([sessionEntity("s1", 1), sessionEntity("s2", 1)]);
    const listener = vi.fn();
    source.subscribe(listener);
    fake.setState(connectedState(2));
    fake.replyTo("directory.subscribe", {
      outcome: "result",
      connection: 2,
      result: { epoch: "e2", seq: 1, reset: true, entities: [sessionEntity("s2", 1)] },
    });
    await flush();
    expect(source.getState()?.sessions.map((session) => session.id)).toEqual(["s2"]);
    expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ removedSessions: ["s1"] }));
  });

  test("a state the app does not know shows as idle", async () => {
    const { source } = await live([sessionEntity("s1", 1, { state: "paused" })]);
    expect(source.getState()?.sessions[0]?.state).toBe("idle");
  });
});

describe("following a timeline", () => {
  test("the first listener subscribes, later ones share it, and the last to leave unsubscribes", async () => {
    const { fake, source } = await live();
    const first = recorder();
    const second = recorder();
    const leaveFirst = source.subscribeTimeline("s1", first.listener);
    const leaveSecond = source.subscribeTimeline("s1", second.listener);
    expect(timelineRequests(fake)).toEqual([
      expect.objectContaining({ method: "timeline.subscribe", params: { session: "s1" } }),
    ]);
    subscribed(fake, { seq: 2, reset: true, items: [userItem(1), userItem(2)], older: true });
    await flush();
    const reload = { reload: ["i1", "i2"], hasOlder: true };
    expect(first.received).toEqual([reload]);
    expect(second.received).toEqual([reload]);

    leaveFirst();
    expect(timelineRequests(fake)).toEqual([]);
    leaveSecond();
    expect(timelineRequests(fake)).toEqual([
      expect.objectContaining({ method: "timeline.unsubscribe", params: { session: "s1" } }),
    ]);
    fake.replyTo("timeline.unsubscribe", { outcome: "failure", reason: "timeout" });

    source.subscribeTimeline("s1", recorder().listener);
    expect(timelineRequests(fake)).toEqual([
      expect.objectContaining({ method: "timeline.subscribe", params: { session: "s1" } }),
    ]);
  });

  test("coming back to a session shows what it held and asks only for what is newer", async () => {
    const { fake, source } = await live([sessionEntity("s1", 1)]);
    const leave = source.subscribeTimeline("s1", recorder().listener);
    subscribed(fake, { seq: 2, reset: true, items: [userItem(1), userItem(2)], older: true });
    await flush();
    changed(fake, { previous: 2, seq: 3, items: [userItem(3)] });
    leave();
    fake.replyTo("timeline.unsubscribe", { outcome: "failure", reason: "timeout" });

    const { received, listener } = recorder();
    const held = vi.fn<NonNullable<TimelineListener["held"]>>();
    source.subscribeTimeline("s1", { ...listener, held });
    expect(
      held.mock.calls.map(([page]) => [page.items.map(({ id }) => id), page.hasOlder]),
    ).toEqual([[["i1", "i2", "i3"], true]]);
    expect(timelineRequests(fake).map(({ params }) => params)).toEqual([
      { session: "s1", cursor: { epoch: "e1", seq: 3 } },
    ]);
    subscribed(fake, { seq: 4, reset: false, items: [userItem(4)] });
    await flush();
    expect(received).toEqual([{ item: "i4" }]);
  });

  test("what was held of a session goes with its project", async () => {
    const { fake, source } = await live([sessionEntity("s1", 1)]);
    const leave = source.subscribeTimeline("s1", recorder().listener);
    subscribed(fake, { seq: 1, reset: true, items: [userItem(1)], older: false });
    await flush();
    leave();
    fake.changed(1, "e1", 1, 2, [
      { kind: "project", id: "p1", seq: 2, data: { removed: true } } as Entity,
    ]);
    const held = vi.fn();
    source.subscribeTimeline("s1", { ...recorder().listener, held });
    expect(held).not.toHaveBeenCalled();
  });

  test("added text becomes the whole item, and text added to a version not held is asked for", async () => {
    const { fake, source } = await live();
    const items: TimelineItem[] = [];
    source.subscribeTimeline("s1", {
      item: (item) => items.push(item),
      reload: (page) => items.push(...page.items),
    });
    const reply = (rev: number, text: string): ServerItem => ({
      id: "r",
      seq: 1,
      rev,
      time: 1,
      kind: "agent",
      author: "Agent",
      model: null,
      text,
      streaming: true,
    });
    const more = (rev: number, text: string, after: number, length: number) => ({
      previous: rev - 1,
      seq: rev,
      items: [],
      grown: [{ item: reply(rev, text), after, dropped: 0, length }],
    });
    subscribed(fake, { seq: 1, reset: true, items: [reply(1, "One")] });
    await flush();
    changed(fake, more(2, " two", 1, 7));
    changed(fake, more(3, " three", 2, 13));
    expect(items.map((item) => item.kind === "agent" && item.text)).toEqual([
      "One",
      "One two",
      "One two three",
    ]);
    expect(timelineRequests(fake)).toEqual([]);

    changed(fake, more(4, " five", 3, 99));
    expect(items).toHaveLength(3);
    expect(timelineRequests(fake)).toEqual([
      expect.objectContaining({
        method: "timeline.subscribe",
        params: { session: "s1", cursor: { epoch: "e1", seq: 3 } },
      }),
    ]);
  });

  test("added text that does not fit twice in a row is asked for whole until the next connection", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue();
    const { fake, source } = await live();
    source.subscribeTimeline("s1", recorder().listener);
    const text = "A private reply";
    const reply = (rev: number): ServerItem => ({
      id: "r",
      seq: 1,
      rev,
      time: 1,
      kind: "agent",
      author: "Agent",
      model: null,
      text,
      streaming: true,
    });
    subscribed(fake, { seq: 1, reset: true, items: [reply(1)] });
    await flush();
    const misfit = async (rev: number) => {
      changed(fake, {
        previous: rev - 1,
        seq: rev,
        items: [],
        grown: [{ item: reply(rev), after: rev - 1, dropped: 0, length: 1 }],
      });
      const params = timelineRequests(fake).at(-1)?.params;
      subscribed(fake, { seq: rev, reset: false, items: [reply(rev)] });
      await flush();
      return params;
    };
    const cursor = (seq: number) => ({ session: "s1", cursor: { epoch: "e1", seq } });
    expect(await misfit(2)).toEqual(cursor(1));
    expect(warn).not.toHaveBeenCalled();
    expect(await misfit(3)).toEqual({ ...cursor(2), whole: true });
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.lastCall?.join()).not.toContain(text);
    fake.setState(connectedState(2));
    await flush();
    expect(timelineRequests(fake).at(-1)?.params).toEqual(cursor(3));
    warn.mockRestore();
    source.close();
  });

  test("a catch-up delivers its items one by one, and an event that follows on is delivered", async () => {
    const { fake, source } = await live();
    const { received, listener } = recorder();
    source.subscribeTimeline("s1", listener);
    subscribed(fake, { seq: 3, reset: false, items: [userItem(2), userItem(3)] });
    await flush();
    changed(fake, { previous: 3, seq: 5, items: [userItem(4), userItem(5)] });
    expect(received).toEqual([{ item: "i2" }, { item: "i3" }, { item: "i4" }, { item: "i5" }]);
  });

  test("an event at or below the cursor is ignored", async () => {
    const { fake, source } = await live();
    const { received, listener } = recorder();
    source.subscribeTimeline("s1", listener);
    subscribed(fake, { seq: 3, reset: true, items: [] });
    await flush();
    changed(fake, { previous: 1, seq: 3, items: [userItem(3)] });
    expect(received).toEqual([{ reload: [], hasOlder: false }]);
    expect(timelineRequests(fake)).toEqual([]);
  });

  test("a gap, or another epoch, subscribes again with the cursor", async () => {
    const { fake, source } = await live();
    const { received, listener } = recorder();
    source.subscribeTimeline("s1", listener);
    subscribed(fake, { seq: 3, reset: true, items: [] });
    await flush();
    changed(fake, { previous: 4, seq: 5, items: [userItem(5)] });
    expect(timelineRequests(fake)).toEqual([
      expect.objectContaining({
        method: "timeline.subscribe",
        params: { session: "s1", cursor: { epoch: "e1", seq: 3 } },
      }),
    ]);
    subscribed(fake, { seq: 5, reset: false, items: [userItem(4), userItem(5)] });
    await flush();
    changed(fake, { previous: 5, seq: 6, items: [userItem(6)], epoch: "e2" });
    expect(timelineRequests(fake)).toEqual([
      expect.objectContaining({ params: { session: "s1", cursor: { epoch: "e1", seq: 5 } } }),
    ]);
    expect(received.slice(1)).toEqual([{ item: "i4" }, { item: "i5" }]);
  });

  test("events that arrive before the reply are held, then judged", async () => {
    const { fake, source } = await live();
    const { received, listener } = recorder();
    source.subscribeTimeline("s1", listener);
    changed(fake, { previous: 1, seq: 2, items: [userItem(2)] });
    changed(fake, { previous: 2, seq: 3, items: [userItem(3)] });
    expect(received).toEqual([]);
    subscribed(fake, { seq: 2, reset: true, items: [userItem(1), userItem(2)] });
    await flush();
    expect(received).toEqual([{ reload: ["i1", "i2"], hasOlder: false }, { item: "i3" }]);
    expect(timelineRequests(fake)).toEqual([]);
  });

  test("an event for an earlier connection, or for a session with no listener, is ignored", async () => {
    const { fake, source } = await live();
    const { received, listener } = recorder();
    source.subscribeTimeline("s1", listener);
    subscribed(fake, { seq: 1, reset: true, items: [] });
    await flush();
    changed(fake, { previous: 1, seq: 2, items: [userItem(2)] }, 0);
    changed(fake, { previous: 1, seq: 2, items: [userItem(2)], session: "s2" });
    expect(received).toEqual([{ reload: [], hasOlder: false }]);
    expect(timelineRequests(fake)).toEqual([]);
  });

  test("a reply to a subscription made before a reconnect, or for another connection, is dropped", async () => {
    const { fake, source } = await live();
    const { received, listener } = recorder();
    source.subscribeTimeline("s1", listener);
    fake.setState(connectedState(2));
    expect(timelineRequests(fake)).toHaveLength(2);
    subscribed(fake, { seq: 3, reset: true, items: [userItem(3)] }, 1);
    subscribed(fake, { seq: 3, reset: true, items: [userItem(3)] }, 1);
    await flush();
    expect(received).toEqual([]);
  });

  test("a malformed event subscribes every followed timeline again, with its cursor", async () => {
    const { fake, source } = await live();
    source.subscribeTimeline("s1", recorder().listener);
    subscribed(fake, { seq: 4, reset: true, items: [] });
    await flush();
    fake.emit({ kind: "invalid" });
    expect(timelineRequests(fake)).toEqual([
      expect.objectContaining({ params: { session: "s1", cursor: { epoch: "e1", seq: 4 } } }),
    ]);
  });

  test("a reconnect subscribes again with the cursor of each session that has a listener", async () => {
    const { fake, source } = await live();
    source.subscribeTimeline("s1", recorder().listener);
    source.subscribeTimeline("s2", recorder().listener);
    fake.replyTo("timeline.subscribe", {
      outcome: "result",
      connection: 1,
      result: { epoch: "e1", seq: 4, reset: true, items: [], older: false },
    });
    await flush();
    fake.setState({ state: "not-running", connectedBefore: true, ...onLocal });
    expect(timelineRequests(fake)).toHaveLength(1);
    fake.replyTo("timeline.subscribe", { outcome: "failure", reason: "connection_lost" });
    await flush();
    fake.setState(connectedState(2));
    expect(timelineRequests(fake).map((request) => request.params)).toEqual([
      { session: "s1", cursor: { epoch: "e1", seq: 4 } },
      { session: "s2" },
    ]);
  });

  test("a reply that resets delivers a reload with its page", async () => {
    const { fake, source } = await live();
    const { received, listener } = recorder();
    source.subscribeTimeline("s1", listener);
    subscribed(fake, { seq: 2, reset: false, items: [userItem(2)] });
    await flush();
    fake.setState(connectedState(2));
    subscribed(fake, { seq: 9, reset: true, items: [userItem(8), userItem(9)], older: true }, 2);
    await flush();
    expect(received).toEqual([{ item: "i2" }, { reload: ["i8", "i9"], hasOlder: true }]);
  });

  test("a subscription that times out is made again after a wait, and nothing is shown", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const fake = fakeServer(connectedState(1));
      const source = createServerSource(fake.server);
      await vi.advanceTimersByTimeAsync(0);
      const { received, listener } = recorder();
      source.subscribeTimeline("s1", listener);
      fake.replyTo("timeline.subscribe", { outcome: "failure", reason: "timeout" });
      await vi.advanceTimersByTimeAsync(subscribeRetryMs - 1);
      expect(timelineRequests(fake)).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(timelineRequests(fake).map((request) => request.method)).toEqual([
        "timeline.subscribe",
      ]);
      expect(received).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("timeline actions", () => {
  test("fetching sends timeline.fetch, with before when given, and returns a page", async () => {
    const { fake, source } = await live();
    const newest = source.fetchTimeline("s1");
    const older = source.fetchTimeline("s1", 40);
    expect(timelineRequests(fake).map((request) => request.params)).toEqual([
      { session: "s1" },
      { session: "s1", before: 40 },
    ]);
    fake.replyTo("timeline.fetch", {
      outcome: "result",
      connection: 1,
      result: { items: [userItem(41)], older: true },
    });
    fake.replyTo("timeline.fetch", {
      outcome: "result",
      connection: 1,
      result: { items: [userItem(39)], older: false },
    });
    expect(await newest).toMatchObject({ items: [{ id: "i41", kind: "user" }], hasOlder: true });
    expect(await older).toMatchObject({ items: [{ id: "i39" }], hasOlder: false });
  });

  test("the newest page is asked for once when a session opens", async () => {
    const { fake, source } = await live();
    const { received, listener } = recorder();
    source.subscribeTimeline("s1", listener);
    const newest = source.fetchTimeline("s1");
    expect(timelineRequests(fake).map((request) => request.method)).toEqual(["timeline.subscribe"]);
    subscribed(fake, { seq: 2, reset: true, items: [userItem(1), userItem(2)], older: true });
    expect(await newest).toMatchObject({ items: [{ id: "i1" }, { id: "i2" }], hasOlder: true });
    expect(received).toEqual([{ reload: ["i1", "i2"], hasOlder: true }]);
    expect(timelineRequests(fake)).toEqual([]);
  });

  test("the newest page is asked for by itself when the subscribe brings none", async () => {
    const { fake, source } = await live();
    source.subscribeTimeline("s1", recorder().listener);
    const newest = source.fetchTimeline("s1");
    fake.replyTo("timeline.subscribe", { outcome: "failure", reason: "timeout" });
    await flush();
    fake.replyTo("timeline.fetch", {
      outcome: "result",
      connection: 1,
      result: { items: [userItem(1)], older: false },
    });
    expect(await newest).toMatchObject({ items: [{ id: "i1" }], hasOlder: false });
  });

  test("a failed fetch rejects with its message", async () => {
    const { fake, source } = await live();
    const fetched = source.fetchTimeline("s1");
    fake.replyTo("timeline.fetch", { outcome: "failure", reason: "not_connected" });
    await expect(fetched).rejects.toThrow(appFailures.not_connected);
  });

  test("send and stop call their methods", async () => {
    const { fake, source } = await live();
    const sent = source.send("s1", "Hello", "start");
    const stopped = source.stop("s1");
    expect(fake.requests.slice(-2)).toEqual([
      expect.objectContaining({
        method: "sessions.send",
        params: { session: "s1", text: "Hello" },
      }),
      expect.objectContaining({ method: "sessions.stop", params: { session: "s1" } }),
    ]);
    fake.replyTo("sessions.send", { outcome: "result", connection: 1, result: {} });
    fake.replyTo("sessions.stop", { outcome: "result", connection: 1, result: {} });
    expect(await sent).toEqual({ ok: true, value: undefined });
    expect(await stopped).toEqual({ ok: true, value: undefined });
  });

  test("a server error, and each failure of the app's own, becomes a failure with its message", async () => {
    const { fake, source } = await live();
    const busy = source.send("s1", "Hello", "start");
    fake.replyTo("sessions.send", {
      outcome: "error",
      code: "busy",
      message: "The session is already working",
    });
    expect(await busy).toEqual({
      ok: false,
      failure: { message: "The session is already working", code: "busy" },
    });
    for (const reason of ["not_connected", "connection_lost", "timeout", "invalid"] as const) {
      const outcome: RequestOutcome = { outcome: "failure", reason };
      const sent = source.send("s1", "Hello", "start");
      fake.replyTo("sessions.send", outcome);
      expect(await sent).toEqual({ ok: false, failure: { message: appFailures[reason] } });
      const stopped = source.stop("s1");
      fake.replyTo("sessions.stop", outcome);
      expect(await stopped).toEqual({ ok: false, failure: { message: appFailures[reason] } });
    }
  });
});

test("the open session's list includes all 50 pages, newest first, including removed pages", async () => {
  const { source, fake } = await live([sessionEntity("s1", 1)]);
  const pages = Array.from({ length: 50 }, (_, i) => ({
    id: "p" + i,
    title: "t",
    size: 6,
    createdAt: 50 - i,
    updatedAt: 100,
    removed: i === 2,
  }));
  const outcome = source.listPages("s1");
  expect(fake.requests.at(-1)).toMatchObject({ method: "pages.list", params: { session: "s1" } });
  fake.replyTo("pages.list", { outcome: "result", connection: 1, result: { pages } });
  expect(await outcome).toEqual({ ok: true, value: pages });
  source.close();
});

test("going back to an earlier version of a page asks the server for it by number", async () => {
  const { source, fake } = await live([sessionEntity("s1", 1)]);
  const outcome = source.restorePage("s1", "p", 2);
  expect(fake.requests.at(-1)).toMatchObject({
    method: "pages.restore",
    params: { session: "s1", page: "p", version: 2 },
  });
  const page = { id: "p", title: "t", size: 6, createdAt: 1, updatedAt: 2, removed: false };
  const newest = { ...page, version: 4, versions: 4 };
  fake.replyTo("pages.restore", {
    outcome: "result",
    connection: 1,
    result: { page: newest },
  });
  expect(await outcome).toEqual({ ok: true, value: newest });
  source.close();
});

test.each([true, false])(
  "a switch follows directory and timeline events independently of the reply (events first %s)",
  async (eventsFirst) => {
    const { fake, source } = await live([
      sessionEntity("s1", 1, { parent: "parent", startedBy: "launcher" }),
    ]);
    const listener = { item: vi.fn(), reload: vi.fn() };
    source.subscribeTimeline("s1", listener);
    subscribed(fake, { seq: 1, reset: true, items: [] });
    await flush();
    const item = {
      kind: "agent-switch",
      id: "switch",
      seq: 2,
      rev: 2,
      time: 1,
      from: { id: "fake", name: "First" },
      to: { id: "next", name: "Second" },
      leftOut: 7,
      handover: "**literal**",
    } as const;
    const switching = source.switchAgent("s1", "next");
    const events = () => {
      fake.changed(1, "e1", 1, 2, [sessionEntity("s1", 2, { agent: "next", mode: "ask" })]);
      changed(fake, { previous: 1, seq: 2, items: [item] });
    };
    expect(source.getState()?.sessions[0]).toMatchObject({
      agent: "fake",
      parent: "parent",
      startedBy: "launcher",
    });
    if (eventsFirst) events();
    fake.replyTo("sessions.switchAgent", { outcome: "result", connection: 1, result: {} });
    expect(await switching).toEqual({ ok: true, value: undefined });
    if (!eventsFirst) {
      expect(source.getState()?.sessions[0]?.agent).toBe("fake");
      expect(listener.item).not.toHaveBeenCalled();
      events();
    }
    expect(source.getState()?.sessions[0]).toMatchObject({ agent: "next", mode: "ask" });
    expect(listener.item).toHaveBeenCalledExactlyOnceWith(item);
    const page = source.fetchTimeline("s1", 3);
    fake.replyTo("timeline.fetch", {
      outcome: "result",
      connection: 1,
      result: { items: [item], older: true },
    });
    expect(await page).toMatchObject({ items: [item] });
    fake.setState(connectedState(2));
    const replay = {
      ...item,
      id: "back",
      seq: 3,
      rev: 3,
      from: item.to,
      to: item.from,
      handover: "Second record",
    };
    subscribed(fake, { seq: 3, reset: false, items: [replay] }, 2);
    await flush();
    expect(listener.item).toHaveBeenLastCalledWith(replay);
    source.close();
  },
);

test("switching uses the slow timeout and preserves refusals and lost replies without retry", async () => {
  const { fake, source } = await live();
  const session = "🐋".repeat(200);
  const agent = "a".repeat(64);
  for (const code of [
    "unknown_method",
    "agent_unavailable",
    "mode_unavailable",
    "session_busy",
    "unsupported",
  ]) {
    const request = source.switchAgent(session, agent);
    expect(fake.requests.at(-1)).toMatchObject({
      method: "sessions.switchAgent",
      params: { session, agent },
      options: { timeoutMs: 60000 },
    });
    const message = "Refused " + code;
    fake.replyTo("sessions.switchAgent", { outcome: "error", code, message });
    expect(await request).toEqual({ ok: false, failure: { code, message } });
  }
  const request = source.switchAgent(session, agent);
  fake.replyTo("sessions.switchAgent", { outcome: "failure", reason: "connection_lost" });
  expect(await request).toEqual({ ok: false, failure: { message: appFailures.connection_lost } });
  fake.setState(connectedState(2));
  await flush();
  expect(fake.requests.filter((r) => r.method === "sessions.switchAgent")).toHaveLength(0);
  source.close();
});

test("restart needs the feature and sends only the chosen ID, keeping the server's reply", async () => {
  const { fake, source } = await live();
  expect(await source.restartAgent("s1")).toMatchObject({
    ok: false,
    failure: { code: "unsupported" },
  });
  expect(fake.requests.some((request) => request.method === "sessions.restartAgent")).toBe(false);
  fake.setState(connectedState(1, undefined, ["restart-agent"]));
  const refused = source.restartAgent("s1");
  expect(fake.requests.at(-1)).toMatchObject({ method: "sessions.restartAgent" });
  expect(fake.requests.at(-1)?.params).toEqual({ session: "s1" });
  const failure = { code: "session_busy", message: "Wait for the turn to finish." };
  fake.replyTo("sessions.restartAgent", { outcome: "error", ...failure });
  expect(await refused).toEqual({ ok: false, failure });
  const accepted = source.restartAgent("s1");
  fake.replyTo("sessions.restartAgent", { outcome: "result", connection: 1, result: {} });
  expect(await accepted).toEqual({ ok: true, value: undefined });
  const interrupted = source.restartAgent("s1");
  fake.replyTo("sessions.restartAgent", { outcome: "failure", reason: "connection_lost" });
  expect(await interrupted).toEqual({
    ok: false,
    failure: { message: appFailures.connection_lost },
  });
  fake.setState(connectedState(2, undefined, ["restart-agent"]));
  await flush();
  expect(fake.requests.some(({ method }) => method === "sessions.restartAgent")).toBe(false);
  source.close();
});

test("edits come from a server that gives them alone, and an older one is not asked", async () => {
  const { fake, source } = await live();
  expect(await source.fetchEdits("s1", 9)).toBeUndefined();
  fake.setState(connectedState(1, "0.0.0", ["timeline-edits"]));
  const edits = source.fetchEdits("s1", 9);
  expect(fake.requests.at(-1)).toMatchObject({
    method: "timeline.edits",
    params: { session: "s1", before: 9 },
  });
  const item: ServerItem = {
    ...userItem(4),
    kind: "tool",
    status: "done",
    tool: { kind: "edit", changes: [] },
  } as never;
  fake.replyTo("timeline.edits", {
    outcome: "result",
    connection: 1,
    result: { items: [item], older: true, commandsRan: true },
  });
  expect(await edits).toMatchObject({
    items: [{ id: "i4", kind: "tool" }],
    hasOlder: true,
    commandsRan: true,
  });
  source.close();
});
