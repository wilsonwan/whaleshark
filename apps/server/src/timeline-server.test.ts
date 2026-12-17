import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  maxItemBytes,
  maxTimelineEventBytes,
  maxTimelineSubscriptions,
  type Cursor,
  type KnownEvent,
  type TimelineChanged,
  type TimelineItem,
} from "@whaleshark/protocol";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  states,
  turn,
  withoutTitleOrSuggestionChanges,
  waitForTimeline,
  waitForUpdate,
} from "./test-session-server.ts";
import { largeMessageText } from "./fake-scripts.ts";
import { smallOutputLimits } from "./test-setups.ts";
import {
  connectProtocolClient,
  killStartedServers,
  removeIsolatedEnvironment,
  startTestServer,
  temporaryFolder,
  withTimeout,
  type ProtocolClient,
  type ServerProcess,
} from "./test-support.ts";

vi.setConfig({ testTimeout: 120_000 });

afterAll(removeIsolatedEnvironment);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let removeRoot: () => Promise<void>;
let home: string;
let dataDir: string;
let socketPath: string;
let folder: string;
const clients: ProtocolClient[] = [];

beforeEach(async () => {
  const made = await temporaryFolder();
  removeRoot = made.remove;
  const root = realpathSync(made.path);
  home = join(root, "home");
  mkdirSync(home, { mode: 0o700 });
  dataDir = join(root, "data");
  socketPath = join(dataDir, "server.sock");
  folder = join(root, "project");
  mkdirSync(folder);
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  killStartedServers();
  await removeRoot();
});

async function start(setup = "sessions"): Promise<ServerProcess> {
  const server = startTestServer(setup, ["run", "--data-dir", dataDir], {
    env: { HOME: home },
  });
  await server.waitForLog(/^Listening on /m);
  return server;
}

async function connect(): Promise<ProtocolClient> {
  const client = await connectProtocolClient(socketPath);
  clients.push(client);
  await client.client.call("directory.subscribe", {});
  return client;
}

async function startSessions(client: ProtocolClient, count = 1): Promise<string[]> {
  const project = (await client.client.call("projects.add", { path: folder })).project.id;
  await client.client.call("projects.setTrust", { project, trust: "trusted" });
  const sessions: string[] = [];
  for (let index = 0; index < count; index++) {
    sessions.push(
      (await client.client.call("sessions.start", { project, agent: "fake" })).session.id,
    );
  }
  return sessions;
}

async function settled(client: ProtocolClient, session: string, from: number): Promise<void> {
  await client.waitForChange(
    () => {
      const seen = states(client, session, from);
      return seen.includes("working") && seen.at(-1) !== "working" ? true : undefined;
    },
    60000,
    () => `The turn did not end: ${states(client, session, from).join(", ")}`,
  );
}

async function settleScript(client: ProtocolClient, session: string, from: number): Promise<void> {
  await waitForUpdate(
    client,
    async () => {
      const last = states(client, session, from).at(-1);
      if (last !== undefined && last !== "working" && last !== "needs-you") return true;
      if (last === "needs-you") {
        for (const item of await fetchAll(client, session)) {
          if (item.kind !== "request" || item.outcome !== "open") continue;
          const answer =
            item.details.kind === "approval"
              ? ({ kind: "approval", choice: "once" } as const)
              : ({ kind: "question", answers: null } as const);
          await client.client.call("sessions.answer", { session, request: item.request, answer });
        }
      }
      return undefined;
    },
    60000,
    () => `The turn did not end: ${states(client, session, from).at(-1)}`,
  );
}

function timelineChanges(events: KnownEvent[], session: string): TimelineChanged[] {
  return events.flatMap((event) =>
    event.name === "timeline.changed" && event.data.session === session ? [event.data] : [],
  );
}

function changes(client: ProtocolClient, session: string, from = 0): TimelineChanged[] {
  return timelineChanges(client.events.slice(from), session);
}

async function fetchAll(client: ProtocolClient, session: string): Promise<TimelineItem[]> {
  const items: TimelineItem[] = [];
  let before: number | undefined;
  for (;;) {
    const page = await client.client.call(
      "timeline.fetch",
      before === undefined ? { session } : { session, before },
    );
    items.unshift(...page.items);
    if (!page.older) return items;
    before = page.items[0]?.seq;
  }
}

async function storedPast(client: ProtocolClient, session: string, seq: number): Promise<void> {
  await waitForTimeline(
    session,
    async () => {
      const page = await client.client.call("timeline.fetch", { session });
      return page.items.some((item) => item.rev > seq) ? true : undefined;
    },
    30000,
    () => `No version came after ${seq}`,
    socketPath,
  );
}

function merge(...lists: readonly (readonly TimelineItem[])[]): TimelineItem[] {
  const held = new Map<string, TimelineItem>();
  for (const list of lists) {
    for (const item of list) {
      const current = held.get(item.id);
      if (current === undefined || current.rev < item.rev) held.set(item.id, item);
    }
  }
  return [...held.values()].sort((a, b) => a.seq - b.seq);
}

function followOn(seq: number, events: readonly TimelineChanged[]): number {
  let held = seq;
  for (const event of events) {
    expect(event.previous).toBe(held);
    held = event.seq;
  }
  return held;
}

function itemBytes(event: TimelineChanged): number {
  return event.items.reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify(item)) + 1, 0);
}

function textOf(item: TimelineItem): string | undefined {
  if (item.kind === "agent" || item.kind === "thinking") return item.text;
  if (item.kind === "tool" && "output" in item.tool && !item.tool.outputTruncated) {
    return item.tool.output ?? "";
  }
  return undefined;
}

describe("live", () => {
  test("default: the events, merged by rev, give what timeline.fetch gives, and streamed text only grows", async () => {
    await start();
    const client = await connect();
    const [session = ""] = await startSessions(client);
    const subscribed = await client.client.call("timeline.subscribe", { session });
    expect(subscribed).toMatchObject({ seq: 0, reset: true, items: [], older: false });
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text: "default" });
    await settled(client, session, from);
    const events = changes(client, session);
    expect(events.length).toBeGreaterThan(5);
    const final = await fetchAll(client, session);
    expect(followOn(subscribed.seq, events)).toBe(Math.max(...final.map((item) => item.rev)));
    expect(merge(...events.map((event) => event.items))).toEqual(final);
    const versions = new Map<string, TimelineItem[]>();
    for (const item of events.flatMap((event) => event.items)) {
      versions.set(item.id, [...(versions.get(item.id) ?? []), item]);
    }
    let grew = 0;
    for (const list of versions.values()) {
      for (const [index, item] of list.entries()) {
        const before = list[index - 1];
        if (before === undefined) continue;
        expect(item.rev).toBeGreaterThan(before.rev);
        expect(item.seq).toBe(before.seq);
        expect(item.kind).toBe(before.kind);
        const text = textOf(item);
        const earlier = textOf(before);
        if (text !== undefined && earlier !== undefined) {
          expect(text.startsWith(earlier)).toBe(true);
          if (text.length > earlier.length) grew++;
        }
      }
    }
    expect(grew).toBeGreaterThan(3);
  });

  test("large: every event is within 8 MiB, and the message goes on in a new item", async () => {
    await start();
    const client = await connect();
    const [session = ""] = await startSessions(client);
    const subscribed = await client.client.call("timeline.subscribe", { session });
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text: "large" });
    await settled(client, session, from);
    const events = changes(client, session);
    for (const event of events) expect(itemBytes(event)).toBeLessThanOrEqual(maxTimelineEventBytes);
    followOn(subscribed.seq, events);
    const merged = merge(...events.map((event) => event.items));
    expect(merged).toEqual(await fetchAll(client, session));
    const messages = merged.filter((item) => item.kind === "agent");
    expect(messages).toHaveLength(2);
    expect(messages.map((item) => (item.kind === "agent" ? item.text : "")).join("")).toBe(
      largeMessageText(),
    );
  });

  test("one connection on two running sessions: each event names its session and follows on by its own seq, and a second connection on one of them receives the same events", async () => {
    await start();
    const client = await connect();
    const other = await connect();
    const sessions = await startSessions(client, 2);
    for (const session of sessions) await client.client.call("timeline.subscribe", { session });
    const [shared = ""] = sessions;
    await other.client.call("timeline.subscribe", { session: shared });
    const from = client.events.length;
    for (const session of sessions) {
      await client.client.call("sessions.send", { session, text: "default" });
    }
    for (const session of sessions) await settled(client, session, from);
    await settled(other, shared, 0);
    for (const session of sessions) {
      const events = changes(client, session);
      expect(events.length).toBeGreaterThan(5);
      followOn(0, events);
      expect(merge(...events.map((event) => event.items))).toEqual(await fetchAll(client, session));
    }
    expect(changes(other, shared)).toEqual(changes(client, shared));
    expect(timelineChanges(other.events, sessions[1] ?? "")).toEqual([]);
  });
});

describe("before the state", () => {
  function turnChanges(client: ProtocolClient, session: string, from: number, script: string) {
    const events = withoutTitleOrSuggestionChanges(client, from);
    const ended = events.findIndex(
      (event) =>
        event.name === "directory.changed" &&
        event.data.entities.some(
          (entity) =>
            entity.kind === "session" &&
            entity.id === session &&
            entity.data.state !== "working" &&
            entity.data.state !== "needs-you",
        ),
    );
    expect(ended, script).toBeGreaterThan(-1);
    return {
      before: timelineChanges(events.slice(0, ended), session),
      after: timelineChanges(events.slice(ended + 1), session),
    };
  }

  test("for a turn that ends done, failed, stopped, crashed, by the agent's exit, after an answer or after an item sent too late, its last items arrive before the directory change of its state", async () => {
    await start();
    const client = await connect();
    const [session = ""] = await startSessions(client);
    const subscribed = await client.client.call("timeline.subscribe", { session });
    let held = subscribed.seq;
    for (const script of ["default", "fail", "slow", "crash", "exit", "approval", "bad"]) {
      const from = client.events.length;
      await client.client.call("sessions.send", { session, text: script });
      if (script === "slow") {
        await client.waitForEvent(
          (event) =>
            event.name === "timeline.changed" &&
            event.data.items.some((item) => item.kind === "agent"),
          10_000,
        );
        await client.client.call("sessions.stop", { session });
      }
      await settleScript(client, session, from);
      const final = await fetchAll(client, session);
      const seq = Math.max(...final.map((item) => item.rev));
      const { before, after } = turnChanges(client, session, from, script);
      held = followOn(held, before);
      expect(held, script).toBe(seq);
      expect(after, script).toEqual([]);
    }
    expect(merge(...changes(client, session).map((event) => event.items))).toEqual(
      await fetchAll(client, session),
    );
  });

  test("a title change between turns does not end the third turn", async () => {
    await start("titles-held");
    const client = await connect();
    const [session = ""] = await startSessions(client);
    await client.client.call("timeline.subscribe", { session });
    expect(await turn(client, session, "usage")).toBe("done");
    expect(await turn(client, session, "usage-many-models")).toBe("done");

    const from = client.events.length;
    writeFileSync(join(home, "release-title"), "");
    const title = await client.waitForEvent(
      (event) =>
        event.name === "directory.changed" &&
        event.data.entities.some(
          (entity) =>
            entity.kind === "session" &&
            entity.id === session &&
            entity.data.title === "Task usage",
        ),
      10_000,
    );
    expect(client.events.slice(from)).toContain(title);

    const script = "usage-bad-model";
    expect(await turn(client, session, script)).toBe("done");
    const { before, after } = turnChanges(client, session, from, script);
    expect(before.flatMap((change) => change.items)).toMatchObject([
      { kind: "user", text: script },
    ]);
    expect(after).toEqual([]);
  });
});

describe("catch-up", () => {
  test("a client that leaves during slow and comes back with its cursor catches up, with no reset", async () => {
    await start();
    const away = await connect();
    const [session = ""] = await startSessions(away);
    const subscribed = await away.client.call("timeline.subscribe", { session });
    await away.client.call("sessions.send", { session, text: "slow" });
    await away.waitForEvent(
      (event) =>
        event.name === "timeline.changed" && event.data.items.some((item) => item.kind === "agent"),
      10_000,
    );
    const heldEvents = changes(away, session);
    const cursor: Cursor = {
      epoch: subscribed.epoch,
      seq: followOn(subscribed.seq, heldEvents),
    };
    const held = merge(...heldEvents.map((event) => event.items));
    away.close();

    const back = await connect();
    await storedPast(back, session, cursor.seq);
    const caught = await back.client.call("timeline.subscribe", { session, cursor });
    expect(caught.reset).toBe(false);
    expect(caught.epoch).toBe(cursor.epoch);
    expect(caught.seq).toBeGreaterThan(cursor.seq);
    expect(caught.items).toHaveLength(1);
    expect(caught.items[0]).toMatchObject({ kind: "agent", streaming: true });
    expect(caught.items[0]?.rev).toBe(caught.seq);
    const from = back.events.length;
    await back.client.call("sessions.stop", { session });
    const events = changes(back, session, from);
    followOn(caught.seq, events);
    expect(merge(held, caught.items, ...events.map((event) => event.items))).toEqual(
      await fetchAll(back, session),
    );
  });

  test("after SIGTERM during slow and a new server, the old cursor gets a reset whose page ends with the interrupted turn end", async () => {
    const server = await start();
    const client = await connect();
    const [session = ""] = await startSessions(client);
    const subscribed = await client.client.call("timeline.subscribe", { session });
    await client.client.call("sessions.send", { session, text: "slow" });
    await client.waitForEvent(
      (event) =>
        event.name === "timeline.changed" && event.data.items.some((item) => item.kind === "agent"),
      10_000,
    );
    const cursor = { epoch: subscribed.epoch, seq: followOn(0, changes(client, session)) };
    server.child.kill("SIGTERM");
    expect((await withTimeout(server.exited, 10_000, "the server to stop")).code).toBe(0);

    await start();
    const again = await connect();
    const result = await again.client.call("timeline.subscribe", { session, cursor });
    expect(result.reset).toBe(true);
    expect(result.epoch).not.toBe(cursor.epoch);
    expect(result.older).toBe(false);
    expect(result.items.map((item) => item.kind)).toEqual(["user", "agent", "turn-end"]);
    expect(result.items.at(-1)).toMatchObject({ kind: "turn-end", outcome: "interrupted" });
    expect(result.items).toEqual(await fetchAll(again, session));
  });
});

describe("ending a subscription", () => {
  test("after timeline.unsubscribe no more events of the session arrive, and the directory's still do", async () => {
    await start();
    const client = await connect();
    const [session = ""] = await startSessions(client);
    await client.client.call("timeline.subscribe", { session });
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text: "slow" });
    await client.waitForEvent(
      (event) =>
        event.name === "timeline.changed" && event.data.items.some((item) => item.kind === "agent"),
      10_000,
    );
    expect(await client.client.call("timeline.unsubscribe", { session })).toEqual({});
    const events = changes(client, session);
    await storedPast(client, session, events.at(-1)?.seq ?? 0);
    await client.client.call("sessions.stop", { session });
    await settled(client, session, from);
    expect(states(client, session, from)).toEqual(["working", "stopped"]);
    expect(changes(client, session)).toHaveLength(events.length);
    expect((await fetchAll(client, session)).at(-1)).toMatchObject({ kind: "turn-end" });
  });

  test("101 subscriptions on one connection: the last fails with too_many_subscriptions", async () => {
    const server = await start();
    const client = await connect();
    const sessions = await startSessions(client, maxTimelineSubscriptions + 1);
    for (const session of sessions.slice(0, maxTimelineSubscriptions)) {
      await client.client.call("timeline.subscribe", { session });
    }
    const last = sessions.at(-1) ?? "";
    const error = await client.client.call("timeline.subscribe", { session: last }).then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(error).toMatchObject({ failure: { kind: "error", code: "too_many_subscriptions" } });
    await server.waitForLog(/^Refused a subscription to the timeline of session /m);
    expect(
      server
        .stderr()
        .split("\n")
        .filter((line) => line.startsWith("Refused a subscription")),
    ).toHaveLength(1);
    const from = client.events.length;
    const first = sessions[0] ?? "";
    await client.client.call("sessions.send", { session: first, text: "silent" });
    await settled(client, first, from);
    expect(changes(client, first, from)).toHaveLength(1);
  });
});

async function stalledClient(sessions: readonly string[]): Promise<ProtocolClient> {
  const client = await connectProtocolClient(socketPath);
  clients.push(client);
  for (const session of sessions) await client.client.call("timeline.subscribe", { session });
  client.socket.pause();
  return client;
}

async function floodUntil(
  reader: ProtocolClient,
  sessions: readonly string[],
  done: () => boolean,
): Promise<number> {
  let slowestPing = 0;
  const turns = new Map<string, number>();
  const started = Date.now();
  while (!done()) {
    if (Date.now() - started > 60_000) throw new Error("The flood did not reach its end in time");
    for (const session of sessions) {
      const from = turns.get(session);
      if (from !== undefined) {
        const seen = states(reader, session, from);
        if (!seen.includes("working") || seen.at(-1) === "working") continue;
      }
      turns.set(session, reader.events.length);
      await reader.client.call("sessions.send", { session, text: "flood" });
    }
    const sent = Date.now();
    expect(await withTimeout(reader.client.call("ping"), 5000, "a ping during the flood")).toEqual(
      {},
    );
    slowestPing = Math.max(slowestPing, Date.now() - sent);
    await sleep(25);
  }
  return slowestPing;
}

function closedLines(server: ServerProcess): string[] {
  return server
    .stderr()
    .split("\n")
    .filter((line) => line.startsWith("Closed a connection"));
}

const largestEvent = maxItemBytes + 64 * 1024;

describe("a client that does not read", () => {
  test("during flood it is closed once its unsent output passes its limit, with one log line, while a reading client is served and the turn ends done", async () => {
    const server = await start("small-output");
    const reader = await connect();
    const [session = ""] = await startSessions(reader);
    const stalled = await stalledClient([session]);
    const slowestPing = await floodUntil(reader, [session], () => closedLines(server).length > 0);
    const lines = closedLines(server);
    expect(lines).toEqual([
      expect.stringMatching(
        /^Closed a connection: its unsent output of \d+ bytes passed 2 MiB; the client is "test-client" version "1\.0\.0" on protocol 1$/,
      ),
    ]);
    const unsent = Number(/output of (\d+) bytes/.exec(lines[0] ?? "")?.[1]);
    expect(unsent).toBeGreaterThan(smallOutputLimits.connection);
    expect(unsent).toBeLessThanOrEqual(smallOutputLimits.connection + largestEvent);
    expect(slowestPing).toBeLessThan(2000);
    stalled.socket.resume();
    await withTimeout(stalled.client.ended, 10_000, "the stalled connection to end");
    await settled(reader, session, 0);
    expect(states(reader, session).at(-1)).toBe("done");
    expect(await reader.client.call("ping")).toEqual({});
    expect(server.child.exitCode).toBeNull();
  });

  test("three stalled clients, each on its own session during flood: the one holding the most is cut each time the total passes its limit, and a reading client is served", async () => {
    const server = await start("small-total-output");
    const reader = await connect();
    const sessions = await startSessions(reader, 3);
    const stalled: ProtocolClient[] = [];
    for (const session of sessions) stalled.push(await stalledClient([session]));
    const slowestPing = await floodUntil(
      reader,
      sessions,
      () => closedLines(server).length >= stalled.length,
    );
    const lines = closedLines(server);
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      const match =
        /^Closed a connection: its unsent output of (\d+) bytes was the most, the next being (\d+) bytes, when the output held for all connections, (\d+) bytes, passed 4 MiB; the client is "test-client" version "1\.0\.0" on protocol 1$/.exec(
          line,
        );
      expect(match, line).not.toBeNull();
      const [held, next, total] = [Number(match?.[1]), Number(match?.[2]), Number(match?.[3])];
      expect(total).toBeGreaterThan(smallOutputLimits.total);
      expect(total).toBeLessThanOrEqual(smallOutputLimits.total + largestEvent);
      expect(held).toBeGreaterThanOrEqual(next);
    }
    expect(slowestPing).toBeLessThan(2000);
    for (const client of stalled) {
      client.socket.resume();
      await withTimeout(client.client.ended, 10_000, "a stalled connection to end");
    }
    await Promise.all(sessions.map((session) => reader.client.call("sessions.stop", { session })));
    for (const session of sessions) await settled(reader, session, 0);
    expect(await reader.client.call("ping")).toEqual({});
    expect(server.child.exitCode).toBeNull();
  });
});
