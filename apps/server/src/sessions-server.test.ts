import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  maxItemBytes,
  type KnownItem,
  type SessionState,
  type TimelineItem,
} from "@whaleshark/protocol";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  closingMessage,
  defaultChanges,
  defaultMessage,
  defaultThinking,
  largeMessageText,
  largeOutputText,
} from "./fake-scripts.ts";
import { latestVersion, migrations } from "./migrations.ts";
import { maxRawLogBytes } from "./raw-log.ts";
import { editorChanges, pagerItems, strayPidFile } from "./test-adapters.ts";
import { fewSessions } from "./test-setups.ts";
import {
  connectProtocolClient,
  killStartedServers,
  removeIsolatedEnvironment,
  residentBytes,
  startServer,
  startTestServer,
  temporaryFolder,
  withTimeout,
  type ProtocolClient,
  type ServerProcess,
} from "./test-support.ts";

// Each test starts a real server process and real agents, which can be slow on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

afterAll(removeIsolatedEnvironment);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The most the server's resident memory may grow while the fake agent floods a command with 64 MiB
 * of output. When this was written it grew by 105 to 122 MiB, most of it text already read and not
 * yet collected, while what the server holds for the session stayed within a few MiB. A server that
 * kept the whole output in memory grew by 295 to 303 MiB, which this bound refuses.
 */
const floodMemoryBound = 192 * 1024 * 1024;

let root: string;
let removeRoot: () => Promise<void>;
let home: string;
let dataDir: string;
let socketPath: string;
/** The folder of the project each test starts its sessions in. */
let folder: string;
const clients: ProtocolClient[] = [];

beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
  root = realpathSync(root);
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

/**
 * Starts a server through the test entry with a setup, or through the production entry, and waits
 * until it listens.
 */
async function start(setup = "sessions"): Promise<ServerProcess> {
  const args = ["run", "--data-dir", dataDir];
  const options = { env: { HOME: home } };
  const server =
    setup === "production" ? startServer(args, options) : startTestServer(setup, args, options);
  await server.waitForLog(/^Listening on /m);
  return server;
}

async function stop(server: ServerProcess): Promise<void> {
  server.child.kill("SIGTERM");
  const { code } = await withTimeout(server.exited, 10_000, "the server to exit");
  expect(code).toBe(0);
}

/** A client subscribed to the directory, so that it sees every change to a session. */
async function connect(): Promise<ProtocolClient> {
  const client = await connectProtocolClient(socketPath);
  clients.push(client);
  await client.client.call("directory.subscribe", {});
  return client;
}

/** The error a call failed with, as its code and message. */
async function refusal(promise: Promise<unknown>): Promise<{ code: string; message: string }> {
  const error = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  const failure = (error as { failure?: { kind: string; code: string; message: string } })?.failure;
  if (failure?.kind !== "error")
    throw new Error(`The call did not fail with an error: ${String(error)}`);
  return { code: failure.code, message: failure.message };
}

/** Adds the test's project folder, and returns the project's id. */
async function addProject(client: ProtocolClient): Promise<string> {
  return (await client.client.call("projects.add", { path: folder })).project.id;
}

/** Starts a session in a new project, or in the given one. */
async function startSession(
  client: ProtocolClient,
  agent = "fake",
  project?: string,
): Promise<string> {
  const id = project ?? (await addProject(client));
  return (await client.client.call("sessions.start", { project: id, agent })).session.id;
}

/** The states a session went through in the directory, as one client saw them. */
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

/** Waits until a session reaches a state, in a change after the client's `from`-th event. */
async function waitForState(
  client: ProtocolClient,
  session: string,
  state: SessionState,
  from = 0,
  timeoutMs = 30_000,
): Promise<void> {
  const start = Date.now();
  while (!states(client, session, from).includes(state)) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(
        `Timed out waiting for ${state}: ${states(client, session, from).join(", ")}`,
      );
    }
    await sleep(20);
  }
}

/** Sends a message and waits until the turn has ended, in any state but `working`. */
async function turn(client: ProtocolClient, session: string, text: string): Promise<SessionState> {
  const from = client.events.length;
  await client.client.call("sessions.send", { session, text });
  const start = Date.now();
  for (;;) {
    const seen = states(client, session, from);
    const last = seen.at(-1);
    if (seen.length >= 2 && last !== "working") return last as SessionState;
    if (Date.now() - start > 30_000) throw new Error(`The turn did not end: ${seen.join(", ")}`);
    await sleep(20);
  }
}

/** Every item of a session's timeline, read page by page. */
async function timeline(client: ProtocolClient, session: string): Promise<TimelineItem[]> {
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

const known = (items: TimelineItem[]) => items as KnownItem[];
const kinds = (items: TimelineItem[]) =>
  known(items).map((item) => (item.kind === "tool" ? `tool:${item.tool.kind}` : item.kind));

/** The pids of the agent processes started for a session, from the server's log. */
function agentPids(server: ServerProcess, session: string): number[] {
  const pattern = new RegExp(`^Started the agent process (\\d+) for session ${session}$`, "gm");
  return [...server.stderr().matchAll(pattern)].map((match) => Number(match[1]));
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntilGone(pid: number, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (isRunning(pid)) {
    if (Date.now() - start > timeoutMs) throw new Error(`The process ${pid} is still running`);
    await sleep(20);
  }
}

async function waitForAgentItem(client: ProtocolClient, session: string): Promise<void> {
  const start = Date.now();
  while (
    !kinds((await client.client.call("timeline.fetch", { session })).items).includes("agent")
  ) {
    if (Date.now() - start > 10_000) throw new Error("No agent message arrived");
    await sleep(50);
  }
}

function checkOrder(items: TimelineItem[]): void {
  items.forEach((item, index) => {
    expect(item.rev).toBeGreaterThanOrEqual(item.seq);
    if (index > 0) expect(item.seq).toBeGreaterThan((items[index - 1] as TimelineItem).seq);
    expect(Buffer.byteLength(JSON.stringify(item))).toBeLessThanOrEqual(maxItemBytes);
  });
}

describe("a turn", () => {
  test("default goes working then done, and the timeline holds every item in its final version", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client);
    expect(states(client, session)).toEqual(["idle"]);

    expect(await turn(client, session, "default")).toBe("done");
    expect(states(client, session)).toEqual(["idle", "working", "done"]);
    const items = await timeline(client, session);
    checkOrder(items);
    expect(kinds(items)).toEqual([
      "user",
      "thinking",
      "agent",
      "tool:command",
      "tool:read",
      "tool:search",
      "tool:fetch",
      "tool:other",
      "tool:edit",
      "agent",
    ]);
    const [user, thinking, message, command, read, search, fetch, other, edit, closing] =
      known(items);
    expect(user).toMatchObject({ kind: "user", text: "default" });
    expect(thinking).toMatchObject({ text: defaultThinking.join(""), streaming: false });
    expect(message).toMatchObject({
      author: "Fake agent",
      model: "scripted",
      text: defaultMessage.join(""),
      streaming: false,
    });
    expect(command).toMatchObject({
      status: "done",
      tool: {
        command: "pnpm test",
        output: Array.from({ length: 10 }, (_, index) => `✓ test ${index + 1} passed\n`).join(""),
        outputTruncated: false,
        exitCode: 0,
      },
    });
    // The fake gave no duration, so the server filled it from when the command was added to when
    // it was done, which is before the read was added. The fake's output takes about a second;
    // the floor leaves room for a busy machine that reads the command's first event late.
    const ran = (command as KnownItem & { kind: "tool" }).duration ?? 0;
    expect(ran).toBeGreaterThanOrEqual(500);
    expect((command?.time ?? 0) + ran).toBeLessThanOrEqual(read?.time ?? 0);
    expect(read).toMatchObject({ status: "done", tool: { lines: { first: 10, last: 42 } } });
    expect(search).toMatchObject({
      status: "done",
      tool: { results: 2, output: expect.any(String) },
    });
    expect(fetch).toMatchObject({ status: "done", tool: { output: expect.any(String) } });
    expect(other).toMatchObject({
      status: "done",
      tool: { input: '{"number":36}', output: '{"state":"open"}' },
    });
    expect(edit).toMatchObject({
      status: "done",
      tool: { changes: defaultChanges, changesOmitted: 0 },
    });
    expect(closing).toMatchObject({ text: closingMessage, streaming: false });
    expect(server.stderr()).toMatch(
      new RegExp(`^Started the session ${session} in the project \\S+ with the agent fake$`, "m"),
    );

    // The same message gives the same items, with the same content.
    expect(await turn(client, session, "default")).toBe("done");
    const again = (await timeline(client, session)).slice(items.length);
    const content = (list: TimelineItem[]) =>
      list.map(({ id: _id, seq: _seq, rev: _rev, time: _time, ...rest }) =>
        rest.kind === "tool" ? { ...rest, duration: null } : rest,
      );
    expect(content(again)).toEqual(content(items));

    // The raw log holds the session's lines, in a private file in a private folder.
    const logs = join(dataDir, "logs");
    expect(statSync(logs).mode & 0o777).toBe(0o700);
    expect(statSync(join(logs, "agents.log")).mode & 0o777).toBe(0o600);
    const raw = readFileSync(join(logs, "agents.log"), "utf8");
    expect(raw).toMatch(new RegExp(`^\\S+ ${session} \\{"type":"item-added"`, "m"));
    // No message text or item content reaches the server's log.
    expect(server.stderr()).not.toContain("Here is the plan");
  });
});

describe("scripts", () => {
  test("tools: a failed command, a search with no results and a failed other tool", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "tools please")).toBe("done");
    const [, command, search, other] = known(await timeline(client, session));
    expect(command).toMatchObject({
      status: "failed",
      tool: { exitCode: 2, output: expect.stringContaining("error") },
    });
    expect(search).toMatchObject({ status: "done", tool: { results: 0, output: null } });
    expect(other).toMatchObject({
      status: "failed",
      tool: { output: "The preview is not set up" },
    });
  });

  test("fail: part of a message, then a failed turn end with the error", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "fail")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "turn-end"]);
    expect(items[1]).toMatchObject({
      text: "I started on it, but something went wrong.",
      streaming: false,
    });
    expect(items[2]).toMatchObject({
      outcome: "failed",
      error: "The fake agent failed on purpose",
    });
  });

  test("crash: the command is cancelled, the turn failed, the server serves on, and the next send starts a new process", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "crash")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "tool:command", "turn-end"]);
    expect(items[1]).toMatchObject({ text: "Starting the build", streaming: false });
    expect(items[2]).toMatchObject({ status: "cancelled", tool: { output: "Compiling...\n" } });
    expect((items[2] as KnownItem & { kind: "tool" }).duration).toEqual(expect.any(Number));
    expect(items[3]).toEqual(
      expect.objectContaining({
        outcome: "failed",
        error: "The agent stopped unexpectedly with exit code 1",
      }),
    );
    expect(await client.client.call("ping", {})).toEqual({});

    expect(await turn(client, session, "silent")).toBe("done");
    expect(new Set(agentPids(server, session)).size).toBe(2);
  });

  test("exit: the session is done, one log line and no item, and the next send starts a new process", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "exit")).toBe("done");
    const [pid] = agentPids(server, session);
    await server.waitForLog(
      new RegExp(`^The agent process ${pid} of session ${session} ended with exit code 0$`, "m"),
    );
    // The next turn comes after the exit, so whatever the exit added would be before it.
    expect(await turn(client, session, "silent")).toBe("done");
    expect(new Set(agentPids(server, session)).size).toBe(2);
    expect(kinds(await timeline(client, session))).toEqual(["user", "agent", "user"]);
    expect(states(client, session)).toEqual(["idle", "working", "done", "working", "done"]);
    expect(server.stderr()).not.toContain(`Dropped an event of session ${session}`);
  });

  test("large: the message goes on in a second item, the output keeps its end, and the edit drops lines", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "large")).toBe("done");
    const items = known(await timeline(client, session));
    checkOrder(items);
    expect(kinds(items)).toEqual(["user", "agent", "agent", "tool:command", "tool:edit"]);
    const [, first, second, command, edit] = items;
    expect(first).toMatchObject({ streaming: false });
    expect(second).toMatchObject({ streaming: false, author: "Fake agent", model: "scripted" });
    const texts = [first, second].map((item) => (item as KnownItem & { kind: "agent" }).text);
    expect(texts.join("")).toBe(largeMessageText());
    if (command?.kind !== "tool" || command.tool.kind !== "command")
      throw new Error("expected a command");
    expect(command.status).toBe("done");
    expect(command.tool.outputTruncated).toBe(true);
    expect(largeOutputText().endsWith(command.tool.output ?? "")).toBe(true);
    expect(command.tool.output?.length).toBeGreaterThan(1_000_000);
    if (edit?.kind !== "tool" || edit.tool.kind !== "edit") throw new Error("expected an edit");
    expect(edit.status).toBe("done");
    expect(edit.tool.changes.some((change) => change.linesOmitted > 0)).toBe(true);
  });

  test("flood: memory stays bounded, another connection is served, and the output ends truncated", async () => {
    const server = await start();
    const pid = server.child.pid as number;
    const client = await connect();
    const other = await connect();
    const session = await startSession(client);
    const before = residentBytes(pid);
    let peak = before;
    let slowestPing = 0;
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text: "flood" });
    while (states(client, session, from).at(-1) !== "done") {
      const sent = Date.now();
      await withTimeout(other.client.call("ping", {}), 5000, "a ping during the flood");
      slowestPing = Math.max(slowestPing, Date.now() - sent);
      peak = Math.max(peak, residentBytes(pid));
      await sleep(50);
    }
    expect(peak - before).toBeLessThan(floodMemoryBound);
    expect(slowestPing).toBeLessThan(2000);
    const [, command] = known(await timeline(client, session));
    if (command?.kind !== "tool" || command.tool.kind !== "command")
      throw new Error("expected a command");
    expect(command.status).toBe("done");
    expect(command.tool.outputTruncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(command))).toBeLessThanOrEqual(maxItemBytes);
  });

  test("silent: the turn ends normally with no item", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "silent")).toBe("done");
    expect(kinds(await timeline(client, session))).toEqual(["user"]);
  });

  test("bad: three log lines, and the timeline holds only the valid message", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "bad")).toBe("done");
    await server.waitForLog(/an item event while no turn runs/);
    const dropped = server
      .stderr()
      .match(new RegExp(`^Dropped an event of session ${session}: .*$`, "gm"));
    expect(dropped).toEqual([
      `Dropped an event of session ${session}: an item that fails its schema`,
      `Dropped an event of session ${session}: a change for a key it does not know`,
      `Dropped an event of session ${session}: an item event while no turn runs`,
    ]);
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent"]);
    expect(items[1]).toMatchObject({ text: "Only this message is valid." });
  });

  test("an agent that cannot be started gives a failed turn end with the reason", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, "missing");
    expect(await turn(client, session, "hello")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({
      outcome: "failed",
      error: expect.stringContaining("Cannot start the agent whaleshark-test-agent"),
    });
  });
});

describe("stop", () => {
  test("slow, stopped, ends as stopped within 6 seconds", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    await client.client.call("sessions.send", { session, text: "slow" });
    await waitForAgentItem(client, session);
    const from = client.events.length;
    const asked = Date.now();
    expect(await client.client.call("sessions.stop", { session })).toEqual({});
    expect(Date.now() - asked).toBeLessThan(6000);
    // The change came before the reply.
    expect(states(client, session, from)).toEqual(["stopped"]);
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "turn-end"]);
    expect(items[1]).toMatchObject({ streaming: false, text: expect.stringMatching(/^Working/) });
    expect(items[2]).toEqual(expect.objectContaining({ outcome: "stopped" }));
    expect(items[2]).not.toHaveProperty("error");
  });

  test("deaf, stopped, is closed after 5 seconds, ends as stopped, and its process is gone", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client);
    await client.client.call("sessions.send", { session, text: "deaf" });
    await waitForAgentItem(client, session);
    const asked = Date.now();
    await client.client.call("sessions.stop", { session });
    const took = Date.now() - asked;
    expect(took).toBeGreaterThanOrEqual(4900);
    expect(took).toBeLessThan(6000);
    expect(states(client, session).at(-1)).toBe("stopped");
    expect(server.stderr()).toContain(
      `Closed the agent of session ${session}: it did not end its turn within 5 seconds of the stop`,
    );
    const items = known(await timeline(client, session));
    expect(items[1]).toMatchObject({ kind: "agent", streaming: false });
    expect(items.at(-1)).toEqual(expect.objectContaining({ outcome: "stopped" }));
    const [pid] = agentPids(server, session);
    await waitUntilGone(pid as number);
  });

  test("a stop sent before the fake reported anything ends the turn as stopped, with no agent message", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    const sent = client.client.call("sessions.send", { session, text: "default" });
    const stopped = client.client.call("sessions.stop", { session });
    await sent;
    await stopped;
    expect(states(client, session).at(-1)).toBe("stopped");
    const items = known(await timeline(client, session));
    expect(kinds(items)).not.toContain("agent");
    expect(items.at(-1)).toEqual(expect.objectContaining({ kind: "turn-end", outcome: "stopped" }));
  });

  test("a stop on a session that is not working succeeds and changes nothing", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    const stopAndCheck = async (state: SessionState) => {
      const from = client.events.length;
      expect(await client.client.call("sessions.stop", { session })).toEqual({});
      // A change the stop made would come before its reply, and so before this ping's.
      await client.client.call("ping", {});
      expect(states(client, session, from)).toEqual([]);
      expect(states(client, session).at(-1)).toBe(state);
    };
    await stopAndCheck("idle");
    await turn(client, session, "silent");
    await stopAndCheck("done");
    await turn(client, session, "fail");
    await stopAndCheck("error");
    await client.client.call("sessions.send", { session, text: "slow" });
    await client.client.call("sessions.stop", { session });
    const items = (await timeline(client, session)).length;
    await stopAndCheck("stopped");
    expect(await timeline(client, session)).toHaveLength(items);
  });

  test("two sessions run slow at once with their own items and seq, and stopping one leaves the other", async () => {
    await start();
    const client = await connect();
    const project = await addProject(client);
    const one = await startSession(client, "fake", project);
    const two = await startSession(client, "fake", project);
    await client.client.call("sessions.send", { session: one, text: "slow" });
    await client.client.call("sessions.send", { session: two, text: "slow" });
    await waitForAgentItem(client, one);
    await waitForAgentItem(client, two);
    await client.client.call("sessions.stop", { session: one });
    expect(states(client, one).at(-1)).toBe("stopped");
    expect(states(client, two).at(-1)).toBe("working");
    const first = await timeline(client, one);
    const second = await timeline(client, two);
    expect(first.map((item) => item.seq).slice(0, 2)).toEqual([1, 2]);
    expect(second.map((item) => item.seq).slice(0, 2)).toEqual([1, 2]);
    expect(new Set([...first, ...second].map((item) => item.id)).size).toBe(
      first.length + second.length,
    );
    // The other session's message goes on growing after the stop.
    const textOf = async () =>
      (known(await timeline(client, two))[1] as KnownItem & { kind: "agent" }).text;
    const atStop = await textOf();
    const stoppedAt = Date.now();
    let grown = atStop;
    while (grown === atStop) {
      if (Date.now() - stoppedAt > 10_000) throw new Error("The other session's message stopped");
      await sleep(50);
      grown = await textOf();
    }
    expect(grown.startsWith(atStop)).toBe(true);
    expect(states(client, two).at(-1)).toBe("working");
    await client.client.call("sessions.stop", { session: two });
    expect(states(client, two).at(-1)).toBe("stopped");
  });
});

describe("busy", () => {
  test("a send during slow gets session_busy, and two sends at once give one turn", async () => {
    await start();
    const client = await connect();
    const project = await addProject(client);
    const session = await startSession(client, "fake", project);
    await client.client.call("sessions.send", { session, text: "slow" });
    expect(
      await refusal(client.client.call("sessions.send", { session, text: "default" })),
    ).toEqual({
      code: "session_busy",
      message: "The session is working on a turn, so it cannot take a message",
    });
    await client.client.call("sessions.stop", { session });

    const other = await startSession(client, "fake", project);
    const outcomes = await Promise.allSettled([
      client.client.call("sessions.send", { session: other, text: "silent" }),
      client.client.call("sessions.send", { session: other, text: "silent" }),
    ]);
    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(["fulfilled", "rejected"]);
    const rejected = outcomes.find((outcome) => outcome.status === "rejected");
    expect(await refusal(Promise.reject(rejected?.reason))).toMatchObject({ code: "session_busy" });
    await waitForState(client, other, "done");
    expect(kinds(await timeline(client, other))).toEqual(["user"]);
  });
});

describe("restart", () => {
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    test(`${signal} during slow: the next start records the turn as interrupted, and a send plays a new turn`, async () => {
      const server = await start();
      const client = await connect();
      const session = await startSession(client);
      await client.client.call("sessions.send", { session, text: "slow" });
      await waitForAgentItem(client, session);
      const [pid] = agentPids(server, session);
      const asked = Date.now();
      server.child.kill(signal);
      const { code } = await withTimeout(server.exited, 10_000, "the server to exit");
      if (signal === "SIGTERM") {
        expect(code).toBe(0);
        expect(Date.now() - asked).toBeLessThan(5000);
      }
      // The fake ends when the server closes it, or when its input closes.
      await waitUntilGone(pid as number);
      const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
      expect(db.prepare("SELECT state FROM sessions").get()?.state).toBe("working");
      db.close();

      const next = await start();
      expect(next.stderr()).toContain(`Recorded the turn of session ${session} as interrupted`);
      const again = await connect();
      expect(states(again, session)).toEqual([]);
      const snapshot = await again.client.call("directory.subscribe", {});
      const entity = snapshot.entities.find(
        (each) => each.kind === "session" && each.id === session,
      );
      expect(entity?.data).toMatchObject({ state: "stopped" });
      const items = known(await timeline(again, session));
      expect(kinds(items)).toEqual(["user", "agent", "turn-end"]);
      expect(items[1]).toMatchObject({ streaming: false });
      expect(items.at(-1)).toEqual(expect.objectContaining({ outcome: "interrupted" }));
      checkOrder(items);

      expect(await turn(again, session, "silent")).toBe("done");
      expect(kinds(await timeline(again, session))).toEqual(["user", "agent", "turn-end", "user"]);
    });
  }

  test("a stop of the server closes every agent and exits within 5 seconds", async () => {
    const server = await start();
    const client = await connect();
    const project = await addProject(client);
    const sessions = [
      await startSession(client, "fake", project),
      await startSession(client, "fake", project),
    ];
    for (const session of sessions) {
      await client.client.call("sessions.send", { session, text: "deaf" });
      await waitForAgentItem(client, session);
    }
    const asked = Date.now();
    await stop(server);
    expect(Date.now() - asked).toBeLessThan(5000);
    for (const session of sessions)
      await waitUntilGone(agentPids(server, session)[0] as number, 100);
  });
});

describe("left behind", () => {
  /** Waits for the pid the stray agent wrote for this turn, and then until that process is gone. */
  async function strayGone(previous?: number): Promise<number> {
    const path = join(folder, strayPidFile);
    const began = Date.now();
    let pid: number | undefined;
    while (pid === undefined || pid === previous) {
      if (Date.now() - began > 10_000) throw new Error("The stray agent wrote no pid");
      if (existsSync(path)) pid = Number(readFileSync(path, "utf8")) || undefined;
      await sleep(20);
    }
    await waitUntilGone(pid, 3000);
    return pid;
  }

  test("what an agent started in its group ends when the agent exits, in a turn or between turns", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, "stray");
    // In a turn: the agent exits with code 1, and the turn ends as for crash.
    expect(await turn(client, session, "crash")).toBe("error");
    const first = await strayGone();
    expect(known(await timeline(client, session)).at(-1)).toEqual(
      expect.objectContaining({
        outcome: "failed",
        error: "The agent stopped unexpectedly with exit code 1",
      }),
    );
    // Between turns: the turn ends normally, then the agent exits with code 0.
    expect(await turn(client, session, "exit")).toBe("done");
    await strayGone(first);
    expect(kinds(await timeline(client, session))).toEqual(["user", "turn-end", "user"]);
  });
});

describe("a large edit", () => {
  test("an edit of 70,000 changes is fitted, and another connection is served meanwhile", async () => {
    await start();
    const client = await connect();
    const other = await connect();
    const session = await startSession(client, "editor");
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text: "go" });
    let slowestPing = 0;
    while (states(client, session, from).at(-1) !== "done") {
      const sent = Date.now();
      await withTimeout(other.client.call("ping", {}), 5000, "a ping during the edit");
      slowestPing = Math.max(slowestPing, Date.now() - sent);
      await sleep(10);
    }
    expect(slowestPing).toBeLessThan(2000);
    const [, edit] = known(await timeline(client, session));
    if (edit?.kind !== "tool" || edit.tool.kind !== "edit") throw new Error("expected an edit");
    expect(Buffer.byteLength(JSON.stringify(edit))).toBeLessThanOrEqual(maxItemBytes);
    expect(edit.tool.changes.length + edit.tool.changesOmitted).toBe(editorChanges);
    expect(edit.tool.changesOmitted).toBeGreaterThan(0);
  });
});

describe("a full disk", () => {
  test("a turn that cannot be written ends the server with code 4 and the reason", async () => {
    const server = await start("full-disk");
    const client = await connect();
    const session = await startSession(client);
    await client.client.call("sessions.send", { session, text: "large" });
    const { code } = await withTimeout(server.exited, 30_000, "the server to exit");
    expect(code).toBe(4);
    expect(server.stderr()).toMatch(/^Cannot use the database .*: database or disk is full$/m);
    expect(server.stderr()).toMatch(/^Exiting with code 4$/m);
    expect(server.stderr()).not.toContain("Unexpected error");
  });
});

describe("paging", () => {
  test("120 items come in pages of 50, 50 and 20, with older right on each", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, "pager");
    expect(await turn(client, session, "go")).toBe("done");
    const newest = await client.client.call("timeline.fetch", { session });
    expect(newest.items).toHaveLength(50);
    expect(newest.older).toBe(true);
    const middle = await client.client.call("timeline.fetch", {
      session,
      before: newest.items[0]?.seq,
    });
    expect(middle.items).toHaveLength(50);
    expect(middle.older).toBe(true);
    const oldest = await client.client.call("timeline.fetch", {
      session,
      before: middle.items[0]?.seq,
    });
    expect(oldest.items).toHaveLength(20);
    expect(oldest.older).toBe(false);
    const all = [...oldest.items, ...middle.items, ...newest.items];
    expect(all).toHaveLength(pagerItems + 1);
    expect(all.map((item) => item.seq)).toEqual(
      Array.from({ length: 120 }, (_, index) => index + 1),
    );
    expect(all[0]).toMatchObject({ kind: "user", text: "go" });
  });

  test("a session with no items gives an empty page, with or without before", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await client.client.call("timeline.fetch", { session })).toEqual({
      items: [],
      older: false,
    });
    expect(await client.client.call("timeline.fetch", { session, before: 1 })).toEqual({
      items: [],
      older: false,
    });
  });
});

describe("the raw log", () => {
  test("past 16 MiB it rotates to agents.log.1", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, "loud");
    expect(await turn(client, session, "go")).toBe("done");
    const logs = join(dataDir, "logs");
    expect(readdirSync(logs).sort()).toEqual(["agents.log", "agents.log.1"]);
    const rotated = statSync(join(logs, "agents.log.1"));
    expect(rotated.size).toBeGreaterThan(maxRawLogBytes);
    expect(rotated.size).toBeLessThan(maxRawLogBytes + 128 * 1024);
    expect(rotated.mode & 0o777).toBe(0o600);
    expect(statSync(join(logs, "agents.log")).mode & 0o777).toBe(0o600);
    expect(statSync(join(logs, "agents.log")).size).toBeLessThan(maxRawLogBytes);
  });
});

describe("refusals", () => {
  test("unknown projects, agents and sessions, and invalid messages", async () => {
    await start();
    const client = await connect();
    const project = await addProject(client);
    const unknownId = "3b9e1f4a-0000-4000-8000-000000000000";
    expect(
      await refusal(client.client.call("sessions.start", { project: unknownId, agent: "fake" })),
    ).toEqual({
      code: "not_found",
      message: `No project has the id "${unknownId}"`,
    });
    expect(
      await refusal(client.client.call("sessions.start", { project, agent: "claude" })),
    ).toEqual({
      code: "unknown_agent",
      message: 'This server has no agent with the id "claude"',
    });
    for (const call of [
      () => client.client.call("sessions.send", { session: unknownId, text: "hi" }),
      () => client.client.call("sessions.stop", { session: unknownId }),
      () => client.client.call("timeline.fetch", { session: unknownId }),
    ]) {
      expect(await refusal(call())).toEqual({
        code: "not_found",
        message: `No session has the id "${unknownId}"`,
      });
    }
    const session = await startSession(client, "fake", project);
    for (const text of ["   ", "a".repeat(100_001)]) {
      expect(await refusal(client.client.call("sessions.send", { session, text }))).toMatchObject({
        code: "invalid_params",
      });
    }
    expect(await timeline(client, session)).toEqual([]);
  });

  test("the session limit refuses one more start with too_many_sessions", async () => {
    await start("few-sessions");
    const client = await connect();
    const project = await addProject(client);
    for (let index = 0; index < fewSessions; index++) await startSession(client, "fake", project);
    expect(await refusal(client.client.call("sessions.start", { project, agent: "fake" }))).toEqual(
      {
        code: "too_many_sessions",
        message: `The server already holds ${fewSessions} sessions, its most, so no session can be started`,
      },
    );
  });
});

describe("the production entry", () => {
  test("it offers no agent, and a stored fake session gets unknown_agent with nothing added", async () => {
    const test = await start();
    let client = await connect();
    const project = await addProject(client);
    const session = await startSession(client, "fake", project);
    expect(await turn(client, session, "silent")).toBe("done");
    client.close();
    await stop(test);

    await start("production");
    client = await connect();
    expect(await refusal(client.client.call("sessions.start", { project, agent: "fake" }))).toEqual(
      {
        code: "unknown_agent",
        message: 'This server has no agent with the id "fake"',
      },
    );
    const before = await timeline(client, session);
    expect(
      await refusal(client.client.call("sessions.send", { session, text: "silent" })),
    ).toMatchObject({
      code: "unknown_agent",
    });
    expect(await timeline(client, session)).toEqual(before);
    expect(states(client, session)).toEqual([]);
  });

  test("the production entry imports neither the fake agent nor the test adapters", () => {
    const seen = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const source = readFileSync(join(import.meta.dirname, file), "utf8");
      for (const match of source.matchAll(/^import [^;]*? from "\.\/([^"]+)";$/gms))
        visit(match[1] as string);
    };
    visit("main.ts");
    expect(seen.has("cli.ts")).toBe(true);
    expect(seen.has("sessions.ts")).toBe(true);
    for (const file of ["fake-agent.ts", "fake-scripts.ts", "test-adapters.ts", "test-setups.ts"]) {
      expect(seen.has(file), file).toBe(false);
    }
  });
});

describe("migrations 3 and 4", () => {
  test("a database at version 2 is backed up and migrated, its projects remain, and a session can start", async () => {
    const old = await start("two");
    let client = await connect();
    const project = await addProject(client);
    client.close();
    await stop(old);
    const version = (path: string) => {
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        return db.prepare("PRAGMA user_version").get()?.user_version;
      } finally {
        db.close();
      }
    };
    const dbPath = join(dataDir, "server.db");
    expect(version(dbPath)).toBe(2);

    const server = await start();
    expect(version(dbPath)).toBe(latestVersion(migrations));
    expect(latestVersion(migrations)).toBe(4);
    const backups = readdirSync(join(dataDir, "backups"));
    expect(backups).toEqual([expect.stringMatching(/^server-v2-\d{8}T\d{6}Z\.db$/)]);
    expect(version(join(dataDir, "backups", backups[0] ?? ""))).toBe(2);
    expect(server.stderr()).toContain("Running migration 3: add the sessions and timeline tables");
    expect(server.stderr()).toContain("Running migration 4: index the timeline by rev");
    const db = new DatabaseSync(dbPath, { readOnly: true });
    expect(
      db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'timeline_items_rev'").get()?.sql,
    ).toBe("CREATE INDEX timeline_items_rev ON timeline_items (session_id, rev)");
    db.close();
    client = await connect();
    const snapshot = await client.client.call("directory.subscribe", {});
    expect(snapshot.entities).toContainEqual(
      expect.objectContaining({
        kind: "project",
        id: project,
        data: { name: "project", path: folder },
      }),
    );
    const session = await startSession(client, "fake", project);
    expect(await turn(client, session, "silent")).toBe("done");
    expect(existsSync(join(folder, ".whaleshark"))).toBe(false);
  });
});
