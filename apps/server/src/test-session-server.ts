import { payloadBytes, missedPing, replyProgress, startCountingPayload } from "./test-load.ts";
import { ChildProcess } from "node:child_process";
import { statSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  maxItemBytes,
  type ClientOptions,
  type ProjectEntity,
  type SessionEntity,
  type SettingsEntity,
  type KnownItem,
  type PermissionMode,
  type ProjectTrust,
  type SessionState,
  type TimelineItem,
} from "@whaleshark/protocol";
import { afterAll, afterEach, beforeAll, beforeEach, expect } from "vite-plus/test";
import { migrations } from "./migrations.ts";
import { openStorage } from "./storage.ts";
import {
  connectProtocolClient,
  killStartedServers,
  removeIsolatedEnvironment,
  startServer,
  startTestServer,
  temporaryFolder,
  withTimeout,
  type ProtocolClient,
  type ServerProcess,
} from "./test-support.ts";

/** The temporary folders of the running test. The bindings change at every test. */
export let root: string;
export let home: string;
export let dataDir: string;
export let socketPath: string;
/** The folder of the project each test starts its sessions in. */
export let folder: string;

let removeRoot: () => Promise<void>;
const clients: ProtocolClient[] = [];

/**
 * Registers the hooks of a test file, or of a `describe`, that starts servers: a fresh set of
 * temporary folders before each test, and after it every client closed, every server killed and
 * the folders removed. With `"all"` the folders, clients and servers last for every test of the
 * block instead, so that its tests can share one server.
 */
export function useSessionServers(scope: "each" | "all" = "each"): void {
  afterAll(removeIsolatedEnvironment);

  const setUp = async () => {
    ({ path: root, remove: removeRoot } = await temporaryFolder());
    root = realpathSync(root);
    home = join(root, "home");
    mkdirSync(home, { mode: 0o700 });
    dataDir = join(root, "data");
    socketPath = join(dataDir, "server.sock");
    folder = join(root, "project");
    mkdirSync(folder);
  };
  const tearDown = async () => {
    for (const client of clients.splice(0)) client.close();
    killStartedServers();
    await removeRoot();
  };

  if (scope === "all") {
    beforeAll(setUp);
    afterAll(tearDown);
  } else {
    beforeEach(setUp);
    afterEach(tearDown);
  }
}

/** The hold of a session whose turn a restart cut off, until it goes on. */
export const goesOn = { reason: "Goes on after a restart" };

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const needsFakePacing = () =>
  expect.getState().testPath?.endsWith("sessions-server.test.ts") === true;

/**
 * Starts a server through the test entry with a setup, or through the production entry, and waits
 * until it listens. `env` is added to the server's environment.
 */
export async function start(
  setup = "sessions",
  env: Record<string, string> = {},
): Promise<ServerProcess> {
  const args = ["run", "--data-dir", dataDir];
  const options = {
    measureMemory: setup === "flood-codex" || setup === "flood-sessions",
    env: {
      HOME: home,
      ...(needsFakePacing() ? {} : { WHALESHARK_FAKE_PACED: "0" }),
      ...env,
    },
  };
  const server =
    setup === "production" ? startServer(args, options) : startTestServer(setup, args, options);
  await server.waitForLog(/^Listening on /m);
  return server;
}

export async function stop(server: ServerProcess): Promise<void> {
  server.child.kill("SIGTERM");
  const { code } = await withTimeout(server.exited, 10_000, "the server to exit");
  expect(code).toBe(0);
}

/** The database, open, that a server which knew only the first `version` migrations leaves. */
export async function databaseAtVersion(version: number): Promise<DatabaseSync> {
  mkdirSync(dataDir, { mode: 0o700 });
  const { db } = await openStorage({
    dataDir,
    uid: process.getuid!(),
    migrations: migrations.slice(0, version),
    stopRequested: () => false,
  });
  expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(version);
  return db;
}

/**
 * A client subscribed to the directory, so that it sees every change to a session. `without` is a
 * feature that it does not announce, as an older app.
 */
export async function connect(
  visualCheck?: ClientOptions["visualCheck"],
  without?: string,
): Promise<ProtocolClient> {
  const client = await connectProtocolClient(
    socketPath,
    undefined,
    undefined,
    visualCheck,
    without,
  );
  clients.push(client);
  await client.client.call("directory.subscribe", {});
  return client;
}

/** Lets Usage read what these agents did outside Whaleshark, and their plan limits. */
export async function allowUsage({ client }: ProtocolClient, ...agents: string[]): Promise<void> {
  await client.call("settings.update", {
    usageSources: Object.fromEntries(agents.map((agent) => [agent, true])),
    changed: { usageSources: agents },
  });
}

export async function refusal(
  promise: Promise<unknown>,
): Promise<{ code: string; message: string }> {
  const error = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  const failure = (error as { failure?: { kind: string; code: string; message: string } })?.failure;
  if (failure?.kind !== "error")
    throw new Error(`The call did not fail with an error: ${String(error)}`);
  return { code: failure.code, message: failure.message };
}

export async function addProject(
  client: ProtocolClient,
  trust: ProjectTrust = "trusted",
): Promise<string> {
  const { id } = (await client.client.call("projects.add", { path: folder })).project;
  if (trust === "ask") writeFileSync(join(folder, "CLAUDE.md"), "Whistle while you work.");
  else await client.client.call("projects.setTrust", { project: id, trust });
  return id;
}

/** Starts a session in a new project, or in the given one. */
export async function startSession(
  client: ProtocolClient,
  agent = "fake",
  project?: string,
  mode?: PermissionMode,
): Promise<string> {
  const id = project ?? (await addProject(client));
  const params = mode === undefined ? { project: id, agent } : { project: id, agent, mode };
  return (await client.client.call("sessions.start", params)).session.id;
}

export function withoutTextChanges(client: ProtocolClient, from: number) {
  const last = new Map<string, SessionEntity["data"]>();
  return client.events.filter((event, index) => {
    const entity =
      event.name === "directory.changed" && event.data.entities.length === 1
        ? event.data.entities[0]
        : undefined;
    if (entity?.kind !== "session") return index >= from;
    const previous = last.get(entity.id);
    last.set(entity.id, entity.data);
    if (index < from) return false;
    if (!previous) return true;
    const { title, suggestion, line, ...rest } = entity.data;
    const { title: oldTitle, suggestion: oldSuggestion, line: oldLine, ...before } = previous;
    const sameTexts = isDeepStrictEqual(
      [oldTitle, oldSuggestion, oldLine],
      [title, suggestion, line],
    );
    return sameTexts || !isDeepStrictEqual(before, rest);
  });
}

/** The states a session went through in the directory, as one client saw them. */
export function states(client: ProtocolClient, session: string, from = 0): SessionState[] {
  return withoutTextChanges(client, from).flatMap((event) =>
    event.name === "directory.changed"
      ? event.data.entities.flatMap((entity) =>
          entity.kind === "session" && entity.id === session ? [entity.data.state] : [],
        )
      : [],
  );
}

/** Waits until a session reaches a state, in a change after the client's `from`-th event. */
export async function waitForState(
  client: ProtocolClient,
  session: string,
  state: SessionState,
  from = 0,
  timeoutMs = 30_000,
): Promise<void> {
  await client.waitForChange(
    () => (states(client, session, from).includes(state) ? true : undefined),
    timeoutMs,
    () => `Timed out waiting for ${state}: ${states(client, session, from).join(", ")}`,
  );
}

/** Sends a message and waits until the turn has ended, in any state but `working`. */
export async function turn(
  client: ProtocolClient,
  session: string,
  text: string,
): Promise<SessionState> {
  const from = client.events.length;
  await client.client.call("sessions.send", { session, text });
  return client.waitForChange(
    () => {
      const seen = states(client, session, from);
      const last = seen.at(-1);
      return seen.length >= 2 && last !== "working" ? (last as SessionState) : undefined;
    },
    30_000,
    () => `The turn did not end: ${states(client, session, from).join(", ")}`,
  );
}

/** Every item of a session's timeline, read page by page. */
export async function timeline(client: ProtocolClient, session: string): Promise<TimelineItem[]> {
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

export const known = (items: TimelineItem[]) => items as KnownItem[];
export const kinds = (items: TimelineItem[]) =>
  known(items).map((item) => (item.kind === "tool" ? `tool:${item.tool.kind}` : item.kind));

const startedLine = (session: string, flags: string) =>
  new RegExp(`^Started the agent process (\\d+) for session ${session}$`, flags);

/** The pids of the agent processes started for a session, from the server's log. */
export function agentPids(server: ServerProcess, session: string): number[] {
  return [...server.stderr().matchAll(startedLine(session, "gm"))].map((match) => Number(match[1]));
}

/** Waits until the server's log shows the first agent process of a session. */
export async function firstAgentPid(server: ServerProcess, session: string): Promise<number> {
  await server.waitForLog(startedLine(session, "m"));
  return agentPids(server, session)[0] as number;
}

export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function waitUntilGone(pid: number, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (isRunning(pid)) {
    if (Date.now() - start > timeoutMs) throw new Error(`The process ${pid} is still running`);
    await sleep(20);
  }
}

export async function waitForTimeline<T>(
  session: string,
  read: () => Promise<T | undefined>,
  timeoutMs: number,
  describe: () => string,
  path = socketPath,
): Promise<T> {
  const initial = await read();
  if (initial !== undefined) return initial;
  const watcher = await connectProtocolClient(path);
  try {
    await watcher.client.call("timeline.subscribe", { session });
    return await waitForUpdate(watcher, read, timeoutMs, describe);
  } finally {
    watcher.close();
  }
}

export async function waitForAgentItem(client: ProtocolClient, session: string): Promise<void> {
  await waitForTimeline(
    session,
    async () =>
      kinds((await client.client.call("timeline.fetch", { session })).items).includes("agent")
        ? true
        : undefined,
    10_000,
    () => "No agent message arrived",
  );
}

export type RequestItem = Extract<KnownItem, { kind: "request" }>;

export async function waitForOpenRequests(
  client: ProtocolClient,
  session: string,
  count = 1,
  timeoutMs = 30_000,
): Promise<RequestItem[]> {
  let latest = 0;
  return waitForTimeline(
    session,
    async () => {
      const open = known(await timeline(client, session)).filter(
        (item): item is RequestItem => item.kind === "request" && item.outcome === "open",
      );
      latest = open.length;
      return open.length >= count ? open : undefined;
    },
    timeoutMs,
    () => `${latest} of ${count} requests open in session ${session}`,
  );
}

interface EntityData {
  session: SessionEntity["data"];
  project: Exclude<ProjectEntity["data"], { removed: true }>;
  settings: SettingsEntity["data"];
}

export async function entityData<K extends keyof EntityData>(
  client: ProtocolClient,
  kind: K,
  id: string,
): Promise<EntityData[K]> {
  const { entities } = await client.client.call("directory.subscribe", {});
  const entity = entities.find((each) => each.kind === kind && each.id === id);
  if (entity === undefined) throw new Error(`The directory has no ${kind} ${id}`);
  return entity.data as EntityData[K];
}

/**
 * The directory changes a client saw from its `from`-th event on, as `project:<trust>`,
 * `session:<state>` and `settings` labels, in the order they came.
 */
export function directoryChanges(
  client: ProtocolClient,
  from: number,
  sessions: readonly string[] = [],
): string[] {
  return withoutTextChanges(client, from).flatMap((event) => {
    if (event.name !== "directory.changed") return [];
    return event.data.entities.flatMap((entity) => {
      if (entity.kind === "project")
        return ["removed" in entity.data ? "project:removed" : `project:${entity.data.trust}`];
      if (entity.kind === "settings") return ["settings"];
      if (entity.kind === "session" && sessions.includes(entity.id)) {
        return [`${entity.id === sessions[0] ? "session" : "other"}:${entity.data.state}`];
      }
      return [];
    });
  });
}

export function checkOrder(items: TimelineItem[]): void {
  items.forEach((item, index) => {
    expect(item.rev).toBeGreaterThanOrEqual(item.seq);
    if (index > 0) expect(item.seq).toBeGreaterThan((items[index - 1] as TimelineItem).seq);
    expect(Buffer.byteLength(JSON.stringify(item))).toBeLessThanOrEqual(maxItemBytes);
  });
}

export async function waitForSession(
  client: ProtocolClient,
  session: string,
  match: (data: SessionEntity["data"]) => boolean,
  what: string,
) {
  let seen = client.events.length;
  const initial = await entityData(client, "session", session);
  if (match(initial)) return initial;
  return client.waitForChange(
    () => {
      for (; seen < client.events.length; seen++) {
        const event = client.events[seen];
        if (event?.name !== "directory.changed") continue;
        for (const entity of event.data.entities) {
          if (entity.kind === "session" && entity.id === session && match(entity.data))
            return entity.data;
        }
      }
      return undefined;
    },
    60000,
    () => `Timed out waiting for ${what}`,
  );
}

export function waitForEmptyQueue(
  client: ProtocolClient,
  session: string,
  state: SessionState = "done",
) {
  return waitForSession(
    client,
    session,
    (data) => data.state === state && data.queue?.count === 0,
    `session ${session} to be ${state} with an empty queue`,
  );
}

export async function waitForUpdate<T>(
  client: ProtocolClient,
  read: () => Promise<T | undefined>,
  timeoutMs: number,
  describe: () => string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const seen = client.events.length;
    const value = await read();
    if (value !== undefined) return value;
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(describe());
    await client.waitForChange(
      () => (client.events.length > seen ? true : undefined),
      remaining,
      describe,
    );
  }
}

function retainedBytes(server: ServerProcess): Promise<number> {
  if (!(server.child instanceof ChildProcess))
    throw new Error("Measuring memory needs an IPC channel");
  const child: ChildProcess = server.child;
  return new Promise((resolve, reject) => {
    function disconnect() {
      child.off("message", measured);
      reject(new Error("The server disconnected before reporting retained bytes"));
    }
    function measured(bytes: unknown) {
      child.off("disconnect", disconnect);
      if (typeof bytes === "number") resolve(bytes);
      else reject(new Error("Expected a retained byte count"));
    }
    if (!child.connected) return disconnect();
    child.once("disconnect", disconnect);
    child.once("message", measured);
    child.send("retainedBytes", (error) => {
      if (error) {
        child.off("message", measured);
        child.off("disconnect", disconnect);
        reject(error);
      }
    });
  });
}

/** Returns the growth in live heap and external bytes since the first full collection. */
export async function measureRetention(server: ServerProcess) {
  const before = await retainedBytes(server);
  return async () => (await retainedBytes(server)) - before;
}

export async function checkFlood(
  server: ServerProcess,
  client: ProtocolClient,
  other: ProtocolClient,
  session: string,
  bytes: number,
) {
  const growth = await measureRetention(server);
  const from = client.events.length;
  const ping = await pingDuringLoad(other);
  await client.client.call("sessions.send", { session, text: "flood" });
  let sampled = false;
  do {
    const written = await ping();
    if (!sampled && written >= (3 * bytes) / 4) {
      sampled = true;
      expect(await growth(), "bytes retained during the flood").toBeLessThan(bytes / 2);
    }
  } while (states(client, session, from).at(-1) !== "done");
  expect(await ping()).toBe(bytes);
  expect(await growth(), "bytes retained after the flood").toBeLessThan(bytes / 4);
}

function measurePings(
  client: ProtocolClient,
  directory: string,
  progress: () => number,
  limit: number,
  description: string,
) {
  return async () => {
    const previous = progress();
    expect(await client.client.call("ping")).toEqual({});
    const current = replyProgress(directory);

    expect(current - previous, description).toBeLessThanOrEqual(limit);
    return current;
  };
}

export async function pingDuringLoad(
  client: ProtocolClient,
  directory = home,
  limit = 32 * 1024 * 1024,
) {
  startCountingPayload(directory);
  const ping = measurePings(
    client,
    directory,
    () => payloadBytes(directory),
    limit,
    "payload bytes written while a ping was outstanding",
  );
  expect(await ping()).toBe(0);
  return async () => {
    const total = await ping();
    expect(
      missedPing(directory),
      "a producer wrote over half its flood with a ping outstanding",
    ).toBe(false);
    return total;
  };
}

export function pingDuringReads(client: ProtocolClient, directory = home) {
  const finished = join(directory, "finished");
  return measurePings(
    client,
    directory,
    () => statSync(finished, { throwIfNoEntry: false })?.size ?? 0,
    24,
    "completed reads while a ping was outstanding",
  );
}
