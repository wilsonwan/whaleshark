import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import {
  maxTimelineEventBytes,
  maxTimelineSubscriptions,
  type Cursor,
  type SessionState,
  type TimelineChanged,
  type TimelineItem,
} from "@whaleshark/protocol";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { maxHeldOutputBytes } from "./connection.ts";
import { maxTotalUnsentBytes } from "./connections.ts";
import { largeMessageText, scripts } from "./fake-scripts.ts";
import {
  connectProtocolClient,
  killStartedServers,
  removeIsolatedEnvironment,
  residentBytes,
  startTestServer,
  temporaryFolder,
  withTimeout,
  type ProtocolClient,
  type ServerProcess,
} from "./test-support.ts";

// Each test starts a real server process and real agents, which can be slow on a busy machine.
vi.setConfig({ testTimeout: 120_000 });

afterAll(removeIsolatedEnvironment);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const mib = 1024 * 1024;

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

/** Starts a server through the test entry, with the fake agent, and waits until it listens. */
async function start(): Promise<ServerProcess> {
  const server = startTestServer("sessions", ["run", "--data-dir", dataDir], {
    env: { HOME: home },
  });
  await server.waitForLog(/^Listening on /m);
  return server;
}

/** A client subscribed to the directory, so that it sees every change of a session's state. */
async function connect(): Promise<ProtocolClient> {
  const client = await connectProtocolClient(socketPath);
  clients.push(client);
  await client.client.call("directory.subscribe", {});
  return client;
}

/** Adds the test's project folder once, and starts `count` sessions in it. */
async function startSessions(client: ProtocolClient, count = 1): Promise<string[]> {
  const project = (await client.client.call("projects.add", { path: folder })).project.id;
  const sessions: string[] = [];
  for (let index = 0; index < count; index++) {
    sessions.push(
      (await client.client.call("sessions.start", { project, agent: "fake" })).session.id,
    );
  }
  return sessions;
}

/** The states a session went through in the directory, from the client's `from`-th event on. */
function states(client: ProtocolClient, session: string, from = 0): SessionState[] {
  return client.events
    .slice(from)
    .flatMap((event) =>
      event.name === "directory.changed"
        ? event.data.entities.flatMap((entity) =>
            entity.kind === "session" && entity.id === session ? [entity.data.state] : [],
          )
        : [],
    );
}

/** Waits until a session leaves `working`, after the client's `from`-th event. */
async function settled(client: ProtocolClient, session: string, from: number): Promise<void> {
  const started = Date.now();
  for (;;) {
    const seen = states(client, session, from);
    if (seen.includes("working") && seen.at(-1) !== "working") return;
    if (Date.now() - started > 60_000) throw new Error(`The turn did not end: ${seen.join(", ")}`);
    await sleep(20);
  }
}

/** The `timeline.changed` events of a session a client received, from its `from`-th event on. */
function changes(client: ProtocolClient, session: string, from = 0): TimelineChanged[] {
  return client.events
    .slice(from)
    .flatMap((event) =>
      event.name === "timeline.changed" && event.data.session === session ? [event.data] : [],
    );
}

/** Every item of a session's timeline, read page by page: the truth. */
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

/** Waits until the session's stored timeline holds a version with a `rev` above `seq`. */
async function storedPast(client: ProtocolClient, session: string, seq: number): Promise<void> {
  const started = Date.now();
  for (;;) {
    const page = await client.client.call("timeline.fetch", { session });
    if (page.items.some((item) => item.rev > seq)) return;
    if (Date.now() - started > 30_000) throw new Error(`No version came after ${seq}`);
    await sleep(20);
  }
}

/** Merges items by id, keeping the version with the highest `rev`, in `seq` order. */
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

/** Checks that events follow on from `seq`, each from the one before, and returns the last seq. */
function followOn(seq: number, events: readonly TimelineChanged[]): number {
  let held = seq;
  for (const event of events) {
    expect(event.previous).toBe(held);
    held = event.seq;
  }
  return held;
}

/** The bytes of an event's items, counted as the server counts them. */
function itemBytes(event: TimelineChanged): number {
  return event.items.reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify(item)) + 1, 0);
}

/** The text an item carries, for the check that streamed text only grows. */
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
    // Every version of an item is whole, and its text only grows from one version to the next.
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

  test("two connections on one session receive the same events", async () => {
    await start();
    const one = await connect();
    const two = await connect();
    const [session = ""] = await startSessions(one);
    await one.client.call("timeline.subscribe", { session });
    await two.client.call("timeline.subscribe", { session });
    const from = one.events.length;
    await one.client.call("sessions.send", { session, text: "default" });
    await settled(one, session, from);
    await settled(two, session, 0);
    const events = changes(one, session);
    expect(events.length).toBeGreaterThan(5);
    expect(changes(two, session)).toEqual(events);
  });

  test("one connection on two running sessions: each event names its session, and each follows on by its own seq", async () => {
    await start();
    const client = await connect();
    const sessions = await startSessions(client, 2);
    for (const session of sessions) await client.client.call("timeline.subscribe", { session });
    const from = client.events.length;
    for (const session of sessions) {
      await client.client.call("sessions.send", { session, text: "default" });
    }
    for (const session of sessions) await settled(client, session, from);
    for (const session of sessions) {
      const events = changes(client, session);
      followOn(0, events);
      expect(merge(...events.map((event) => event.items))).toEqual(await fetchAll(client, session));
    }
  });
});

describe("before the state", () => {
  test("for every turn in the scripts, its last items arrive before the directory change of its state", async () => {
    await start();
    const client = await connect();
    const [session = ""] = await startSessions(client);
    const subscribed = await client.client.call("timeline.subscribe", { session });
    let held = subscribed.seq;
    for (const script of Object.keys(scripts)) {
      const from = client.events.length;
      await client.client.call("sessions.send", { session, text: script });
      if (script === "slow" || script === "deaf") {
        await client.waitForEvent(
          (event) =>
            event.name === "timeline.changed" &&
            event.data.items.some((item) => item.kind === "agent"),
          10_000,
        );
        await client.client.call("sessions.stop", { session });
      }
      await settled(client, session, from);
      const final = await fetchAll(client, session);
      const seq = Math.max(...final.map((item) => item.rev));
      // The index, among this turn's events, of the change that ended the turn's `working`.
      const turnEvents = client.events.slice(from);
      const ended = turnEvents.findIndex(
        (event) =>
          event.name === "directory.changed" &&
          event.data.entities.some(
            (entity) =>
              entity.kind === "session" && entity.id === session && entity.data.state !== "working",
          ),
      );
      expect(ended, script).toBeGreaterThan(-1);
      const before = turnEvents
        .slice(0, ended)
        .flatMap((event) =>
          event.name === "timeline.changed" && event.data.session === session ? [event.data] : [],
        );
      held = followOn(held, before);
      expect(held, script).toBe(seq);
      // Nothing of the turn arrives after its state.
      expect(changes(client, session, from + ended + 1), script).toEqual([]);
    }
    expect(merge(...changes(client, session).map((event) => event.items))).toEqual(
      await fetchAll(client, session),
    );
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

    // The message streams on while the client is away: it comes back once a newer version of it
    // is stored.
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
    // The stop replies once the turn has been settled, and its items sent.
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
    // Pieces of the message are written meanwhile: wait until one is stored past the last event.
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
    // The others stay: an earlier session's turn still reaches the connection.
    const from = client.events.length;
    const first = sessions[0] ?? "";
    await client.client.call("sessions.send", { session: first, text: "silent" });
    await settled(client, first, from);
    expect(changes(client, first, from)).toHaveLength(1);
  });
});

/** A client that subscribes to the sessions' timelines and then never reads again. */
async function stalledClient(sessions: readonly string[]): Promise<ProtocolClient> {
  const client = await connectProtocolClient(socketPath);
  clients.push(client);
  for (const session of sessions) await client.client.call("timeline.subscribe", { session });
  client.socket.pause();
  return client;
}

/**
 * Runs `flood` on every session, again and again, until `done` says so. Meanwhile a reading
 * client pings, and the server's resident memory is sampled. Returns the peak and the slowest ping.
 */
async function floodUntil(
  server: ServerProcess,
  reader: ProtocolClient,
  sessions: readonly string[],
  done: () => boolean,
): Promise<{ peak: number; slowestPing: number }> {
  const pid = server.child.pid as number;
  let peak = residentBytes(pid);
  let slowestPing = 0;
  const turns = new Map<string, number>();
  const started = Date.now();
  while (!done()) {
    if (Date.now() - started > 100_000) throw new Error("The flood did not reach its end in time");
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
    await withTimeout(reader.client.call("ping"), 5000, "a ping during the flood");
    slowestPing = Math.max(slowestPing, Date.now() - sent);
    peak = Math.max(peak, residentBytes(pid));
    await sleep(25);
  }
  return { peak, slowestPing };
}

/** The lines the server logged for connections it closed. */
function closedLines(server: ServerProcess): string[] {
  return server
    .stderr()
    .split("\n")
    .filter((line) => line.startsWith("Closed a connection"));
}

/**
 * The most the server's resident memory may grow while four sessions flood and one client stalls.
 * When this was written it grew by 183 to 204 MiB.
 */
const slowClientMemoryBound = 256 * mib;

/**
 * The most the server's resident memory may grow while four sessions flood and twenty clients
 * stall. When this was written it grew by 439 to 476 MiB: the flood's own 140 MiB or so, and the
 * 256 MiB the stalled clients may hold together, with the copies made to join their writes. With
 * the total limit doubled to 512 MiB it grew by 704 to 764 MiB, which this bound refuses.
 */
const manySlowClientsMemoryBound = 600 * mib;

/** The largest frame a timeline event can take: 8 MiB of items and its envelope. */
const largestEvent = maxTimelineEventBytes + 64 * 1024;

describe("a client that does not read", () => {
  test("during flood it is closed once its unsent output passes 32 MiB, with one log line, and the sessions go on", async () => {
    const server = await start();
    const reader = await connect();
    const sessions = await startSessions(reader, 4);
    const before = residentBytes(server.child.pid as number);
    const stalled = await stalledClient(sessions);
    const { peak, slowestPing } = await floodUntil(
      server,
      reader,
      sessions,
      () => closedLines(server).length > 0,
    );
    const lines = closedLines(server);
    expect(lines).toEqual([
      expect.stringMatching(
        /^Closed a connection: its unsent output of \d+ bytes passed 32 MiB; the client is "test-client" version "1\.0\.0" on protocol 1$/,
      ),
    ]);
    const unsent = Number(/output of (\d+) bytes/.exec(lines[0] ?? "")?.[1]);
    expect(unsent).toBeGreaterThan(maxHeldOutputBytes);
    expect(unsent).toBeLessThanOrEqual(maxHeldOutputBytes + largestEvent);
    // Four floods at once grow the server by about 140 MiB, most of it text already read and not
    // yet collected; the stalled client adds its 32 MiB and the copies made to join its writes.
    // When this was written the growth was 183 to 204 MiB.
    expect(peak - before).toBeLessThan(slowClientMemoryBound);
    expect(slowestPing).toBeLessThan(2000);
    // The stalled client's connection is gone, and the sessions go on to the end of their turns.
    stalled.socket.resume();
    await withTimeout(stalled.client.ended, 10_000, "the stalled connection to end");
    for (const session of sessions) await settled(reader, session, 0);
    expect(await reader.client.call("ping")).toEqual({});
    expect(server.child.exitCode).toBeNull();
  });

  test("twenty stalled clients during flood: the total stays within 256 MiB, memory stays bounded, and a reading client is served", async () => {
    const server = await start();
    const reader = await connect();
    const sessions = await startSessions(reader, 4);
    for (const session of sessions) await reader.client.call("timeline.subscribe", { session });
    const before = residentBytes(server.child.pid as number);
    const stalled: ProtocolClient[] = [];
    for (let index = 0; index < 20; index++) stalled.push(await stalledClient(sessions));
    const { peak, slowestPing } = await floodUntil(
      server,
      reader,
      sessions,
      () => closedLines(server).length >= stalled.length,
    );
    const lines = closedLines(server);
    expect(lines).toHaveLength(20);
    const byTotal = lines.flatMap((line) => {
      const match =
        /^Closed a connection: its unsent output of (\d+) bytes was the most when the unsent output of all connections, (\d+) bytes, passed 256 MiB; the client is "test-client" version "1\.0\.0" on protocol 1$/.exec(
          line,
        );
      return match ? [{ held: Number(match[1]), total: Number(match[2]) }] : [];
    });
    const byOwn = lines.flatMap((line) => {
      const match = /^Closed a connection: its unsent output of (\d+) bytes passed 32 MiB;/.exec(
        line,
      );
      return match ? [Number(match[1])] : [];
    });
    expect(byTotal.length + byOwn.length).toBe(20);
    // The total limit cut some of them, each as soon as the total passed 256 MiB.
    expect(byTotal.length).toBeGreaterThan(0);
    for (const { held, total } of byTotal) {
      expect(total).toBeGreaterThan(maxTotalUnsentBytes);
      expect(total).toBeLessThanOrEqual(maxTotalUnsentBytes + largestEvent);
      expect(held).toBeLessThanOrEqual(maxHeldOutputBytes + largestEvent);
    }
    for (const held of byOwn) expect(held).toBeLessThanOrEqual(maxHeldOutputBytes + largestEvent);
    expect(maxTotalUnsentBytes).toBe(256 * mib);
    // Every cut by a connection's own limit came just past 32 MiB, which a doubled limit of its own
    // would break; a doubled total would break the memory bound below.
    expect(byOwn.length).toBeGreaterThan(0);
    expect(peak - before).toBeLessThan(manySlowClientsMemoryBound);

    expect(slowestPing).toBeLessThan(2000);
    // The reader was served throughout: it holds every version, merged, as fetch gives them.
    for (const session of sessions) await settled(reader, session, 0);
    for (const session of sessions) {
      const events = changes(reader, session);
      followOn(0, events);
      expect(merge(...events.map((event) => event.items))).toEqual(await fetchAll(reader, session));
    }
    expect(server.child.exitCode).toBeNull();
  });
});
