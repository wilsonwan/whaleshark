import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  maxTimelineEventBytes,
  maxTimelineSubscriptions,
  type Cursor,
  type KnownEvent,
  type TimelineChanged,
  type TimelineItem,
  type TimelineSubscribeResult,
} from "@whaleshark/protocol";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { states, turn, withoutTitleChanges } from "./test-session-server.ts";
import { maxHeldOutputBytes } from "./connection.ts";
import { maxTotalHeldBytes } from "./connections.ts";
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

async function start(setup = "sessions"): Promise<ServerProcess> {
  const server = startTestServer(setup, ["run", "--data-dir", dataDir], {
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

async function settledAnswering(
  client: ProtocolClient,
  session: string,
  from: number,
): Promise<void> {
  const started = Date.now();
  for (;;) {
    const last = states(client, session, from).at(-1);
    if (last !== undefined && last !== "working" && last !== "needs-you") return;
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
    if (Date.now() - started > 60_000) throw new Error(`The turn did not end: ${String(last)}`);
    await sleep(20);
  }
}

function timelineChanges(events: KnownEvent[], session: string): TimelineChanged[] {
  return events.flatMap((event) =>
    event.name === "timeline.changed" && event.data.session === session ? [event.data] : [],
  );
}

function changes(client: ProtocolClient, session: string, from = 0): TimelineChanged[] {
  return timelineChanges(client.events.slice(from), session);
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
  function turnChanges(client: ProtocolClient, session: string, from: number, script: string) {
    const events = withoutTitleChanges(client, from);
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

  test("for every turn in the scripts, its last items arrive before the directory change of its state", async () => {
    await start();
    const client = await connect();
    const [session = ""] = await startSessions(client);
    const subscribed = await client.client.call("timeline.subscribe", { session });
    let held = subscribed.seq;
    for (const script of Object.keys(scripts)) {
      const from = client.events.length;
      await client.client.call("sessions.send", { session, text: script });
      if (
        script === "slow" ||
        script === "deaf" ||
        script === "switch-exit" ||
        script === "late-steer" ||
        script === "compact-slow"
      ) {
        await client.waitForEvent(
          (event) =>
            event.name === "timeline.changed" &&
            event.data.items.some((item) => item.kind === "agent" || item.kind === "compaction"),
          10_000,
        );
        await client.client.call("sessions.stop", { session });
      }
      if (script === "own-subagent-stop") {
        await client.waitForEvent(
          (event) =>
            event.name === "timeline.changed" &&
            event.data.items.some((item) => item.kind === "subagent" && item.status === "running"),
          10_000,
        );
        const running = changes(client, session, from)
          .flatMap((change) => change.items)
          .find((item) => item.kind === "subagent" && item.status === "running");
        if (!running) throw new Error("The running subagent was missing");
        await client.client.call("sessions.stopSubagent", { session, item: running.id });
      }
      await settledAnswering(client, session, from);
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
    if (Date.now() - started > 240_000) throw new Error("The flood did not reach its end in time");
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
 * In seven runs of this test alone it grew by 203 to 289 MiB, with a median of 266 MiB.
 * With the per-connection limit raised to 256 MiB it grew by 380 to 452 MiB, which this
 * bound refuses.
 */
const slowClientMemoryBound = 320 * mib;

/**
 * The most the server's resident memory may grow while twenty sessions flood and twenty clients,
 * one on each, stall. When this was written it grew by 534 to 551 MiB: twenty floods' own text
 * read and not yet collected, and the 256 MiB the stalled clients may hold together. With the
 * total limit doubled to 512 MiB it grew by 783 to 797 MiB, which this bound refuses.
 */
const manySlowClientsMemoryBound = 672 * mib;

/**
 * The most the server's resident memory may grow while 200 clients read one session that runs
 * `large`. When this was written it grew by 70 to 76 MiB. With each event encoded for each
 * connection, and the total limit raised so that none was cut, it grew by 962 to 1001 MiB, which
 * this bound refuses.
 */
const manyReadersMemoryBound = 200 * mib;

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
    expect(peak - before).toBeLessThan(slowClientMemoryBound);
    expect(slowestPing).toBeLessThan(2000);
    // The stalled client's connection is gone, and the sessions go on to the end of their turns.
    stalled.socket.resume();
    await withTimeout(stalled.client.ended, 10_000, "the stalled connection to end");
    for (const session of sessions) await settled(reader, session, 0);
    expect(await reader.client.call("ping")).toEqual({});
    expect(server.child.exitCode).toBeNull();
  });

  test("twenty stalled clients, each on its own session during flood: the one holding the most is cut each time the total passes 256 MiB, memory stays bounded, and a reading client is served", async () => {
    const server = await start();
    const reader = await connect();
    const sessions = await startSessions(reader, 20);
    const before = residentBytes(server.child.pid as number);
    const stalled: ProtocolClient[] = [];
    for (const session of sessions) stalled.push(await stalledClient([session]));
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
        /^Closed a connection: its unsent output of (\d+) bytes was the most, the next being (\d+) bytes, when the output held for all connections, (\d+) bytes, passed 256 MiB; the client is "test-client" version "1\.0\.0" on protocol 1$/.exec(
          line,
        );
      return match
        ? [{ held: Number(match[1]), next: Number(match[2]), total: Number(match[3]) }]
        : [];
    });
    const byOwn = lines.flatMap((line) => {
      const match = /^Closed a connection: its unsent output of (\d+) bytes passed 32 MiB;/.exec(
        line,
      );
      return match ? [Number(match[1])] : [];
    });
    expect(byTotal.length + byOwn.length).toBe(20);
    expect(maxTotalHeldBytes).toBe(256 * mib);
    // The total limit cut some of them, each as soon as the total passed 256 MiB, so the bytes
    // held never stayed above it; each time the one cut was the one that held the most.
    expect(byTotal.length).toBeGreaterThan(0);
    for (const { held, next, total } of byTotal) {
      expect(total).toBeGreaterThan(maxTotalHeldBytes);
      expect(total).toBeLessThanOrEqual(maxTotalHeldBytes + largestEvent);
      expect(held).toBeGreaterThanOrEqual(next);
      expect(held).toBeLessThanOrEqual(maxHeldOutputBytes + largestEvent);
    }
    // The rest were cut by their own limit, each just past 32 MiB, which a doubled limit of its
    // own would break.
    expect(byOwn.length).toBeGreaterThan(0);
    for (const held of byOwn) {
      expect(held).toBeGreaterThan(maxHeldOutputBytes);
      expect(held).toBeLessThanOrEqual(maxHeldOutputBytes + largestEvent);
    }
    // A doubled total would break this bound.
    expect(peak - before).toBeLessThan(manySlowClientsMemoryBound);
    expect(slowestPing).toBeLessThan(2000);
    // The floods still running are stopped rather than waited for: twenty at once take long on a
    // slow machine. Each stop replies once its turn has settled.
    await Promise.all(sessions.map((session) => reader.client.call("sessions.stop", { session })));
    for (const session of sessions) await settled(reader, session, 0);
    expect(await reader.client.call("ping")).toEqual({});
    expect(server.child.exitCode).toBeNull();
    // Twenty floods take a minute or more to fill twenty clients.
  }, 300_000);
});

describe("many readers", () => {
  test("200 clients that read one session during large: none is closed, each ends with the timeline fetch gives, and memory stays bounded", async () => {
    const server = await start();
    const control = await connect();
    const [session = ""] = await startSessions(control);
    const readers: { reader: ProtocolClient; subscribed: TimelineSubscribeResult }[] = [];
    for (let index = 0; index < 200; index++) {
      const reader = await connectProtocolClient(socketPath);
      clients.push(reader);
      readers.push({
        reader,
        subscribed: await reader.client.call("timeline.subscribe", { session }),
      });
    }
    const pid = server.child.pid as number;
    const before = residentBytes(pid);
    let peak = before;
    const from = control.events.length;
    await control.client.call("sessions.send", { session, text: "large" });
    const sampling = setInterval(() => {
      peak = Math.max(peak, residentBytes(pid));
    }, 10);
    try {
      await settled(control, session, from);
    } finally {
      clearInterval(sampling);
    }
    // Each reader has every event once the turn has settled and a ping sent after it is answered.
    for (const { reader } of readers) await reader.client.call("ping");
    expect(closedLines(server)).toEqual([]);
    const truth = await fetchAll(control, session);
    for (const { reader, subscribed } of readers) {
      const events = changes(reader, session);
      followOn(subscribed.seq, events);
      expect(merge(subscribed.items, ...events.map((event) => event.items))).toEqual(truth);
    }
    // Each event is encoded once and held once, however many readers wait for it.
    expect(peak - before).toBeLessThan(manyReadersMemoryBound);
    expect(server.child.exitCode).toBeNull();
  });
});
