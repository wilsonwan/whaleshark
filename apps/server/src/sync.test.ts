import { join } from "node:path";
import type { Cursor, DirectorySubscribeResult, KnownEvent } from "@whaleshark/protocol";
import { afterAll, beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { detectMachineIcon } from "./machine-icon.ts";
import { machineName, readMachineName } from "./machine.ts";
import { writeHostName } from "./test-setups.ts";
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

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeIsolatedEnvironment);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let removeRoot: () => Promise<void>;
let dataDir: string;
let socketPath: string;
const clients: ProtocolClient[] = [];

function useDataFolder(): void {
  beforeAll(async () => {
    let root: string;
    ({ path: root, remove: removeRoot } = await temporaryFolder());
    dataDir = join(root, "data");
    socketPath = join(dataDir, "server.sock");
  });

  afterAll(async () => {
    for (const client of clients.splice(0)) client.close();
    killStartedServers();
    await removeRoot();
  });
}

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

async function startWithHostNameFile(): Promise<ServerProcess> {
  const server = startTestServer("host-name-file", ["run", "--data-dir", dataDir]);
  await server.waitForLog(/^Listening on /m);
  return server;
}

const isChange = (event: KnownEvent) => event.name === "directory.changed";

describe("on the real server", () => {
  useDataFolder();

  let server: ServerProcess;

  beforeAll(async () => {
    server = await startListening(dataDir);
  });

  test("a subscription with no cursor gives a reset with the machine and its host name", async () => {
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
          serverId: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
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
          titleWriter: null,
          titleInstructions: "",
          worktreeFolder: null,
          projectsFolder: null,
          branchPrefix: "whaleshark/",
          branchNaming: "prefix",
          branchInstructions: "",
          gitTextStyle: "repository",
          gitTextRules: "",
          pullRequestTemplate: true,
          dropAgentCredit: false,
          gitAutoPull: false,
          subagentDepth: 4,
          subagentsRunning: 4,
          subagentFailures: 3,
          continueAfterLimit: false,
          snoozeUntilLimit: false,
          archiveAfterMerge: "off",
          archiveInactive: false,
          archiveIdleDays: 7,
          archiveKeepPullRequests: false,
          archiveOnClose: false,
          worktreeSweep: false,
          worktreeIdleDays: 14,
          agentBrowserAccess: true,
          allowPortForwardStreams: true,
          discoverSessionPorts: true,
          agentSettingsAccess: "default",
          agentAnswerScope: "started",
          agentPreferences: {},
          onlyModels: {},
          agentDetails: {},
          onlyHere: [],
          quickReplies: {},
          usageSources: {},
          promptSuggestions: true,
          keepAwake: true,
          keepRecord: true,
          updateByItself: true,
          updateAgents: false,
          checkAgentUpdates: true,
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

  test("a cursor: the first connection's gets no reset and no entities, one 100 ahead gets a reset, and an invalid one gets invalid_params on a connection that stays open", async () => {
    const first = await subscribe();
    const second = await subscribe(cursorOf(first.result));
    expect(second.result).toEqual({ ...cursorOf(first.result), reset: false, entities: [] });
    const ahead = await subscribe({ epoch: first.result.epoch, seq: first.result.seq + 100 });
    expect(ahead.result).toEqual({ ...first.result, reset: true });

    const client = await connect();
    const failure = await client.client
      .call("directory.subscribe", { cursor: { epoch: "e".repeat(500), seq: 1 } })
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ failure: { kind: "error", code: "invalid_params" } });
    expect(await client.client.call("ping")).toEqual({});
  });
});

describe("the machine's names", () => {
  useDataFolder();

  let server: ServerProcess;

  beforeAll(async () => {
    writeHostName(dataDir, "first-name\n");
    server = await startWithHostNameFile();
  });

  const named = (name: string, hostName: string) => ({
    kind: "machine",
    data: { name, hostName },
  });

  const machineOf = (result: DirectorySubscribeResult) =>
    result.entities.find((entity) => entity.kind === "machine");
  const serverIdOf = (result: DirectorySubscribeResult) => machineOf(result)?.data.serverId;

  test("a changed host name reaches a subscriber when a change is published, and a client that was away catches up", async () => {
    const watching = await subscribe();
    expect(watching.result.entities).toMatchObject([
      { kind: "machine", data: { name: "first-name" } },
      { kind: "settings" },
      { kind: "mcp" },
      { kind: "favorites" },
    ]);
    const away = await subscribe();
    away.client.close();

    writeHostName(dataDir, "second-name");
    const event = await watching.client.waitForEvent(isChange, 2000);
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
            data: {
              name: "second-name",
              hostName: "second-name",
              icon: "",
              archivedSessions: 0,
              serverId: serverIdOf(watching.result),
            },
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
          data: {
            name: "second-name",
            hostName: "second-name",
            icon: "",
            archivedSessions: 0,
            serverId: serverIdOf(watching.result),
          },
        },
      ],
    });
    await sleep(300);
    expect(watching.client.events).toHaveLength(1);
  });

  test("a display name and icon reach every client in one change, are refused when they do not fit, outlive a host name check and a restart, and clear", async () => {
    const person = await subscribe();
    const other = await subscribe();
    for (const displayName of ["x".repeat(65), "a\u0000b", "a\nb", " Studio", "Studio "]) {
      const failure = await person.client.client
        .call("settings.update", { displayName })
        .catch((error: unknown) => error);
      expect(failure).toMatchObject({ failure: { code: "invalid_params" } });
    }
    const refusedIcon = await person.client.client
      .call("settings.update", { displayIcon: "toaster" } as never)
      .catch((error: unknown) => error);
    expect(refusedIcon).toMatchObject({ failure: { code: "invalid_params" } });
    expect(machineOf((await subscribe()).result)).toEqual(machineOf(person.result));

    expect(
      await person.client.client.call("settings.update", {
        displayName: "Studio",
        displayIcon: "laptop",
      }),
    ).toEqual({});
    expect(await other.client.waitForEvent(isChange, 2000)).toMatchObject({
      data: {
        entities: [
          { kind: "machine", data: { name: "Studio", hostName: "second-name", icon: "laptop" } },
        ],
      },
    });

    writeHostName(dataDir, "third-name");
    await server.waitForLog(/host name changed from "second-name" to "third-name"/);
    expect(machineOf((await subscribe()).result)).toMatchObject(named("Studio", "third-name"));
    expect(server.stderr()).not.toContain("Studio");

    const before = await subscribe();
    await stop(server);
    expect(before.client.client.end).toMatchObject({ kind: "bye", bye: { reason: "stopping" } });
    server = await startWithHostNameFile();
    const again = await subscribe(cursorOf(before.result));
    expect(again.result.reset).toBe(true);
    expect(again.result.epoch).not.toBe(before.result.epoch);
    expect(again.result.epoch).toBe(loggedEpoch(server));
    expect(again.result.entities).toHaveLength(4);
    expect(machineOf(again.result)?.id).not.toBe(machineOf(before.result)?.id);
    expect(serverIdOf(before.result)).toBeDefined();
    expect(serverIdOf(again.result)).toBe(serverIdOf(before.result));
    expect(machineOf(again.result)).toMatchObject({
      data: { name: "Studio", hostName: "third-name", icon: "laptop" },
    });

    await again.client.client.call("settings.update", { displayIcon: "" });
    expect(await again.client.waitForEvent(isChange, 2000)).toMatchObject({
      data: { entities: [{ kind: "machine", data: { name: "Studio", icon: "" } }] },
    });
    const from = again.client.events.length;
    await again.client.client.call("settings.update", { displayName: "" });
    expect(
      await again.client.waitForChange(() => again.client.events.slice(from).find(isChange), 2000),
    ).toMatchObject({ data: { entities: [named("third-name", "third-name")] } });
  });
});
