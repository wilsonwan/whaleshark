import { writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import type { Cursor, DirectorySubscribeResult, KnownEvent } from "@whaleshark/protocol";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { machineName } from "./machine.ts";
import { hostNameFile } from "./test-setups.ts";
import {
  connectProtocolClient,
  killStartedServers,
  removeIsolatedEnvironment,
  startListening,
  startTestServer,
  temporaryFolder,
  withTimeout,
  type ProtocolClient,
  type ServerProcess,
} from "./test-support.ts";

// Each test starts a real server process, which can be slow on a busy machine.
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

/** Connects, subscribes with a cursor and returns the reply. */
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

/** The epoch the server logged when it started its directory. */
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
        data: { name: machineName(hostname()), archivedSessions: 0 },
      },
      {
        kind: "settings",
        id: "machine",
        seq: expect.any(Number) as number,
        data: {
          defaultPermissionMode: "full-access",
          defaultProjectTrust: "ask",
          worktreeFolder: null,
          branchPrefix: "ws/",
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
        },
      },
      {
        kind: "mcp",
        id: "machine",
        seq: expect.any(Number) as number,
        data: { servers: [], switches: [] },
      },
    ]);
    // The server logs its directory once, and no subscription.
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
    await stop(server);
    expect(before.client.client.end).toMatchObject({ kind: "bye", bye: { reason: "stopping" } });
    const restarted = await startListening(dataDir);
    const after = await subscribe(cursorOf(before.result));
    expect(after.result.reset).toBe(true);
    expect(after.result.epoch).not.toBe(before.result.epoch);
    expect(after.result.epoch).toBe(loggedEpoch(restarted));
    expect(after.result.entities).toHaveLength(3);
    // The machine has a new random id in each start.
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
    ]);
    const away = await subscribe();
    away.client.close();

    const changedAt = Date.now();
    writeFileSync(hostNameFile(dataDir), "second-name");
    const event = await watching.client.waitForEvent(isChange, 2000);
    // The test setup reads the name every 100 ms.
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
            data: { name: "second-name", archivedSessions: 0 },
          },
        ],
      },
    });
    expect(server.stderr()).toContain(
      `The machine's name changed from "first-name" to "second-name"`,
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
          data: { name: "second-name", archivedSessions: 0 },
        },
      ],
    });
    // One change, one event: nothing more arrives while the name stays.
    await sleep(300);
    expect(watching.client.events).toHaveLength(1);
  });
});
