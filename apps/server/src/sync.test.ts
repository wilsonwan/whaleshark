import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  encodeMessage,
  type Cursor,
  type DirectorySubscribeResult,
  type KnownEvent,
} from "@whaleshark/protocol";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { serverApp } from "./app.ts";
import { maxHeldOutputBytes } from "./connection.ts";
import { ConnectionPool } from "./connections.ts";
import { Directory } from "./directory.ts";
import { detectMachineIcon } from "./machine-icon.ts";
import { machineName, readMachineName } from "./machine.ts";
import { directoryHandlers } from "./methods.ts";
import { listen } from "./socket.ts";
import { setupHandlers } from "./test-connection.ts";
import { hostNameFile } from "./test-setups.ts";
import {
  connectProtocolClient,
  killStartedServers,
  removeIsolatedEnvironment,
  residentBytes,
  startListening,
  startTestServer,
  temporaryFolder,
  withTimeout,
  type ProtocolClient,
  type ServerProcess,
} from "./test-support.ts";

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeIsolatedEnvironment);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let root: string;
let removeRoot: () => Promise<void>;
let dataDir: string;
let socketPath: string;
const clients: ProtocolClient[] = [];

beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
  dataDir = join(root, "data");
  socketPath = join(dataDir, "server.sock");
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  killStartedServers();
  await removeRoot();
});

async function connect(): Promise<ProtocolClient> {
  const client = await connectProtocolClient(socketPath);
  clients.push(client);
  return client;
}

async function subscribe(cursor?: Cursor): Promise<{
  client: ProtocolClient;
  result: DirectorySubscribeResult;
}> {
  const client = await connect();
  const result = await client.client.call("directory.subscribe", cursor ? { cursor } : {});
  return { client, result };
}

const cursorOf = (result: DirectorySubscribeResult): Cursor => ({
  epoch: result.epoch,
  seq: result.seq,
});

function loggedEpoch(server: ServerProcess): string | undefined {
  return /^Started the directory, epoch (\S+)$/m.exec(server.stderr())?.[1];
}

async function stop(server: ServerProcess): Promise<void> {
  server.child.kill("SIGTERM");
  const { code } = await withTimeout(server.exited, 10_000, "the server to exit");
  expect(code).toBe(0);
}

const isChange = (event: KnownEvent) => event.name === "directory.changed";

describe("on the real server", () => {
  test("a subscription with no cursor gives a reset with the machine and its host name", async () => {
    const server = await startListening(dataDir);
    const { result } = await subscribe();
    expect(result.reset).toBe(true);
    expect(result.epoch).toBe(loggedEpoch(server));
    expect(result.seq).toBeGreaterThanOrEqual(1);
    expect(result.entities).toEqual([
      {
        kind: "machine",
        id: expect.any(String) as string,
        seq: expect.any(Number) as number,
        data: {
          name: machineName(readMachineName()),
          hostName: machineName(readMachineName()),
          icon: "",
          ...(detectMachineIcon() && { detectedIcon: detectMachineIcon() }),
          archivedSessions: 0,
        },
      },
      {
        kind: "settings",
        id: "machine",
        seq: expect.any(Number) as number,
        data: {
          defaultPermissionMode: "full-access",
          defaultProjectTrust: "ask",
          newSessionAgent: null,
          worktreeFolder: null,
          branchPrefix: "ws/",
          branchNaming: "prefix",
          branchInstructions: "",
          subagentDepth: 4,
          subagentsRunning: 4,
          subagentFailures: 3,
          continueAfterLimit: false,
          snoozeUntilLimit: false,
          worktreeSweep: false,
          worktreeIdleDays: 14,
          allowPortForwardStreams: true,
          agentSettingsAccess: "default",
          agentAnswerScope: "started",
          agentPreferences: {},
          promptSuggestions: true,
        },
      },
      {
        kind: "mcp",
        id: "machine",
        seq: expect.any(Number) as number,
        data: { servers: [], switches: [] },
      },
      {
        kind: "favorites",
        id: "machine",
        seq: expect.any(Number) as number,
        data: { models: [] },
      },
    ]);
    expect(server.stderr().match(/directory/g)).toHaveLength(1);
  });

  test("a second connection with the first's cursor gets no reset and no entities", async () => {
    await startListening(dataDir);
    const first = await subscribe();
    const second = await subscribe(cursorOf(first.result));
    expect(second.result).toEqual({ ...cursorOf(first.result), reset: false, entities: [] });
  });

  test("after a restart the old cursor gets a reset and a new epoch", async () => {
    const server = await startListening(dataDir);
    const before = await subscribe();
    server.child.kill("SIGTERM");
    await server.exited;
    expect(before.client.client.end).toMatchObject({ kind: "bye", bye: { reason: "stopping" } });
    const restarted = await startListening(dataDir);
    const after = await subscribe(cursorOf(before.result));
    expect(after.result.reset).toBe(true);
    expect(after.result.epoch).not.toBe(before.result.epoch);
    expect(after.result.epoch).toBe(loggedEpoch(restarted));
    expect(after.result.entities).toHaveLength(4);
    expect(after.result.entities[0]?.id).not.toBe(before.result.entities[0]?.id);
  });

  test("a cursor with the current epoch and a seq 100 ahead gets a reset", async () => {
    await startListening(dataDir);
    const first = await subscribe();
    const ahead = await subscribe({ epoch: first.result.epoch, seq: first.result.seq + 100 });
    expect(ahead.result).toEqual({ ...first.result, reset: true });
  });

  test("an invalid cursor gets invalid_params, and the connection stays open", async () => {
    await startListening(dataDir);
    const client = await connect();
    const failure = await client.client
      .call("directory.subscribe", { cursor: { epoch: "e".repeat(500), seq: 1 } })
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ failure: { kind: "error", code: "invalid_params" } });
    expect(await client.client.call("ping")).toEqual({});
  });
});

describe("a changed host name", () => {
  test("reaches a subscriber within the interval, and a client that was away catches up", async () => {
    writeFileSync(hostNameFile(dataDir), "first-name\n");
    const server = startTestServer("host-name-file", ["run", "--data-dir", dataDir]);
    await server.waitForLog(/^Listening on /m);
    const watching = await subscribe();
    expect(watching.result.entities).toMatchObject([
      { kind: "machine", data: { name: "first-name" } },
      { kind: "settings" },
      { kind: "mcp" },
      { kind: "favorites" },
    ]);
    const away = await subscribe();
    away.client.close();

    const changedAt = Date.now();
    writeFileSync(hostNameFile(dataDir), "second-name");
    const event = await watching.client.waitForEvent(isChange, 2000);
    expect(Date.now() - changedAt).toBeLessThan(1000);
    const machine = watching.result.entities[0];
    expect(event).toEqual({
      name: "directory.changed",
      data: {
        epoch: watching.result.epoch,
        previous: watching.result.seq,
        seq: watching.result.seq + 1,
        entities: [
          {
            kind: "machine",
            id: machine?.id,
            seq: watching.result.seq + 1,
            data: { name: "second-name", hostName: "second-name", icon: "", archivedSessions: 0 },
          },
        ],
      },
    });
    expect(server.stderr()).toContain(
      `The machine's host name changed from "first-name" to "second-name"`,
    );

    const back = await subscribe(cursorOf(away.result));
    expect(back.result).toEqual({
      epoch: away.result.epoch,
      seq: away.result.seq + 1,
      reset: false,
      entities: [
        {
          kind: "machine",
          id: machine?.id,
          seq: away.result.seq + 1,
          data: { name: "second-name", hostName: "second-name", icon: "", archivedSessions: 0 },
        },
      ],
    });
    await sleep(300);
    expect(watching.client.events).toHaveLength(1);
  });
});

describe("a display name", () => {
  const named = (name: string, hostName: string) => ({
    kind: "machine",
    data: { name, hostName },
  });

  const machineOf = (result: DirectorySubscribeResult) =>
    result.entities.find((entity) => entity.kind === "machine");

  test("reaches every client, outlives a host name check and a restart, and clears", async () => {
    writeFileSync(hostNameFile(dataDir), "box");
    const start = async () => {
      const server = startTestServer("host-name-file", ["run", "--data-dir", dataDir]);
      await server.waitForLog(/^Listening on /m);
      return server;
    };
    const server = await start();
    const person = await subscribe();
    const other = await subscribe();
    expect(await person.client.client.call("settings.update", { displayName: "Studio" })).toEqual(
      {},
    );
    const event = await other.client.waitForEvent(isChange, 2000);
    expect(event).toMatchObject({ data: { entities: [named("Studio", "box")] } });

    writeFileSync(hostNameFile(dataDir), "second-box");
    await server.waitForLog(/host name changed from "box" to "second-box"/);
    expect(machineOf((await subscribe()).result)).toMatchObject(named("Studio", "second-box"));
    expect(server.stderr()).not.toContain("Studio");
    await stop(server);

    await start();
    const again = await subscribe();
    expect(machineOf(again.result)).toMatchObject(named("Studio", "second-box"));
    await again.client.client.call("settings.update", { displayName: "" });
    expect(await again.client.waitForEvent(isChange, 2000)).toMatchObject({
      data: { entities: [named("second-box", "second-box")] },
    });
  });

  test("an icon goes with it in one change, outlives a restart, and clears", async () => {
    writeFileSync(hostNameFile(dataDir), "box");
    const start = async () => {
      const server = startTestServer("host-name-file", ["run", "--data-dir", dataDir]);
      await server.waitForLog(/^Listening on /m);
      return server;
    };
    const server = await start();
    const person = await subscribe();
    const other = await subscribe();
    const before = machineOf(person.result);
    expect(before).toMatchObject({ data: { icon: "" } });
    await person.client.client.call("settings.update", {
      displayName: "Studio",
      displayIcon: "laptop",
    });
    expect(await other.client.waitForEvent(isChange, 2000)).toMatchObject({
      data: { entities: [{ kind: "machine", data: { name: "Studio", icon: "laptop" } }] },
    });
    const refused = await person.client.client
      .call("settings.update", { displayIcon: "toaster" } as never)
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({ failure: { code: "invalid_params" } });
    await stop(server);

    await start();
    const again = await subscribe();
    expect(machineOf(again.result)).toMatchObject({ data: { name: "Studio", icon: "laptop" } });
    await again.client.client.call("settings.update", { displayIcon: "" });
    expect(await again.client.waitForEvent(isChange, 2000)).toMatchObject({
      data: { entities: [{ kind: "machine", data: { name: "Studio", icon: "" } }] },
    });
  });

  test.each(["x".repeat(65), "a\u0000b", "a\nb", " Studio", "Studio "])(
    "refuses %j and keeps the host name",
    async (displayName) => {
      await startListening(dataDir);
      const { client, result } = await subscribe();
      const failure = await client.client
        .call("settings.update", { displayName })
        .catch((error: unknown) => error);
      expect(failure).toMatchObject({ failure: { code: "invalid_params" } });
      expect((await subscribe()).result.entities[0]).toEqual(result.entities[0]);
    },
  );
});

describe("a client that does not read", () => {
  test("is closed once its unsent output passes 32 MiB, while memory stays bounded and another client is served", async () => {
    const directory = new Directory();
    directory.put({ kind: "machine", id: "m1", data: { name: "initial", archivedSessions: 0 } });
    const logs: string[] = [];
    const pool = new ConnectionPool({
      app: serverApp,
      log: (line) => logs.push(line),
      handlers: { ...setupHandlers(), ...directoryHandlers(directory) },
    });
    const poolSocket = join(root, "pool.sock");
    const listener = await listen(poolSocket, (socket) => pool.accept(socket));
    try {
      const other = await connectProtocolClient(poolSocket);
      clients.push(other);
      const stalled = await connectProtocolClient(poolSocket);
      clients.push(stalled);
      expect(await other.client.call("ping")).toEqual({});
      const subscribed = await stalled.client.call("directory.subscribe", {});
      stalled.socket.pause();

      const start = residentBytes(process.pid);
      let peak = start;
      let slowestPing = 0;
      const prefix = "🐋".repeat(245);
      let reads = 0;
      const closed = () => logs.some((line) => line.startsWith("Closed a connection:"));
      while (!closed()) {
        for (let batch = 0; batch < 250 && !closed(); batch++) {
          directory.put({
            kind: "machine",
            id: "m1",
            data: { name: `${prefix}${String(reads++).padStart(10, "0")}`, archivedSessions: 0 },
          });
        }
        const sentAt = Date.now();
        expect(await withTimeout(other.client.call("ping"), 2000, "a ping")).toEqual({});
        slowestPing = Math.max(slowestPing, Date.now() - sentAt);
        peak = Math.max(peak, residentBytes(process.pid));
        expect(reads).toBeLessThan(100_000);
      }

      const closedLines = logs.filter((line) => line.startsWith("Closed a connection"));
      expect(closedLines).toEqual([
        expect.stringMatching(
          /^Closed a connection: its unsent output of \d+ bytes passed 32 MiB; the client is "test-client" version "1\.0\.0" on protocol 1$/,
        ),
      ]);
      const unsent = Number(/output of (\d+) bytes/.exec(closedLines[0] ?? "")?.[1]);
      const largestEvent = encodeMessage({
        type: "event",
        name: "directory.changed",
        data: {
          epoch: subscribed.epoch,
          previous: Number.MAX_SAFE_INTEGER - 1,
          seq: Number.MAX_SAFE_INTEGER,
          entities: [
            {
              kind: "machine",
              id: "m1",
              seq: Number.MAX_SAFE_INTEGER,
              data: { name: "🐋".repeat(255), archivedSessions: Number.MAX_SAFE_INTEGER },
            },
          ],
        },
      }).length;
      expect(unsent).toBeGreaterThan(maxHeldOutputBytes);
      expect(unsent).toBeLessThanOrEqual(maxHeldOutputBytes + largestEvent);
      expect(maxHeldOutputBytes).toBe(32 * 1024 * 1024);
      expect(peak - start).toBeLessThan(128 * 1024 * 1024);
      expect(slowestPing).toBeLessThan(2000);

      stalled.socket.resume();
      await withTimeout(stalled.client.ended, 10_000, "the stalled connection to end");
      expect(await other.client.call("ping")).toEqual({});
      expect(directory.subscribers).toBe(0);
    } finally {
      pool.stop();
      await new Promise<void>((resolve) => listener.server.close(() => resolve()));
    }
  });
});
