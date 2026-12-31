import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { connectionNumbers, ServerConnection } from "../apps/desktop/src/server-connection";
import { socketCarrier } from "../apps/desktop/src/socket-carrier";
import { sshCarrier } from "../apps/desktop/src/ssh/carrier";
import { sshLinks } from "../apps/desktop/src/ssh/link";
import { MachineRegistry } from "../apps/desktop/src/ssh/machines";
import {
  setStandIn,
  standInLinks,
  writeServerShim,
  writeStandInSsh,
} from "../apps/desktop/src/ssh/stand-in";
import { MachineStore } from "../apps/desktop/src/ssh/store";
import {
  entry,
  processesWith,
  serverMain,
  trackedSpawn,
} from "../apps/desktop/src/ssh/test-support";
import { terminalsSocketName } from "../apps/server/src/terminals/host-protocol";
import { startHost } from "../apps/server/src/terminals/test-terminals";
import {
  connectProtocolClient,
  killStartedServers,
  removeIsolatedEnvironment,
  startTestServer,
  temporaryFolder,
  type ProtocolClient,
} from "../apps/server/src/test-support";
import type { TimelineItem } from "../apps/web/src/timeline/model";
import { ClientConnection } from "../packages/protocol/src/index";
import { createMachinesStore } from "../apps/web/src/machines/store";
import { mergedSource } from "../apps/web/src/sessions/merged-source";
import { fastBackoff, pageBridge, live, status, until } from "./desktop-support";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });

const app = { name: "whaleshark-desktop", version: "0.0.0" };

let root: string;
let removeRoot: () => Promise<void>;
let bin: string;
let env: NodeJS.ProcessEnv;
let registry: MachineRegistry | undefined;
let page: ReturnType<typeof connectMachines> | undefined;
let host: ChildProcess | undefined;
const processes = trackedSpawn();
const clients: ProtocolClient[] = [];

beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
  bin = writeStandInSsh(join(root, "bin"));
  const run = join(root, "run");
  mkdirSync(run, { mode: 0o700 });
  env = { PATH: `${bin}:${process.env.PATH}`, XDG_RUNTIME_DIR: run };
});

afterEach(async () => {
  page?.close();
  page = undefined;
  registry?.close();
  registry = undefined;
  for (const client of clients.splice(0)) client.close();
  processes.killAll();
  killStartedServers();
  host?.kill("SIGKILL");
  host = undefined;
  await until(() => processesWith(root).length === 0, "every process of the test to end");
  await removeRoot();
});
afterAll(removeIsolatedEnvironment);

async function startMachine(name: string) {
  const home = join(root, name);
  const dataDir = join(home, ".whaleshark");
  const project = join(home, `${name}-project`);
  mkdirSync(project, { recursive: true });
  mkdirSync(dataDir);
  const server = startTestServer("sessions", ["run", "--data-dir", dataDir], {
    env: { HOME: home, SHELL: "/bin/sh" },
  });
  await server.waitForLog(/^Listening on /m);
  const client = await connectProtocolClient(join(dataDir, "server.sock"));
  clients.push(client);
  const { id } = (await client.client.call("projects.add", { path: project })).project;
  await client.client.call("projects.setTrust", { project: id, trust: "trusted" });
  return { home, dataDir, client: client.client, project: id };
}

type Machine = Awaited<ReturnType<typeof startMachine>>;

function reachOverSsh(remote: Machine) {
  writeServerShim(remote.home, { main: serverMain, dataDir: remote.dataDir });
  setStandIn(bin, { home: remote.home });
}

function connectMachines(registry: MachineRegistry) {
  const bridge = pageBridge(registry.server, registry.machines);
  const store = createMachinesStore(bridge.desktop.machines!);
  const source = mergedSource(store);
  const stop = store.start();
  return {
    ...bridge,
    source,
    close() {
      stop();
      source.close();
    },
  };
}

function startApp(local: Machine, remote: Machine) {
  reachOverSsh(remote);
  const store = new MachineStore(join(root, "app"));
  store.write({ machines: [entry] });
  const nextConnection = connectionNumbers();
  const socket = join(local.dataDir, "server.sock");
  registry = new MachineRegistry({
    local: new ServerConnection({
      app,
      socket,
      openCarrier: socketCarrier(local.dataDir),
      nextConnection,
    }),
    store,
    ...sshLinks({
      app,
      env,
      spawn: processes.spawn,
      log: () => {},
      nextConnection,
      backoff: fastBackoff,
    }),
  });
  page = connectMachines(registry);
  registry.start();
  return { machines: registry.machines, page };
}

const projectNames = (shown: ReturnType<typeof connectMachines>) =>
  shown.source.getState()?.projects.map(({ name }) => name);

test("the page follows both directories once and keeps both links through filter changes", async () => {
  const [local, remote] = await Promise.all([startMachine("here"), startMachine("there")]);
  const { machines, page } = startApp(local, remote);
  const here = await live(page);
  await until(
    () =>
      page.source
        .getState()
        ?.machines.filter((row) => row.connection.source === "server" && row.connection.live)
        .length === 2,
    "both directories",
  );
  expect(page.source.getState()?.filter).toBeNull();
  const names = ["here-project", "there-project"];
  expect(projectNames(page)).toEqual(names);
  expect(page.source.getState()?.projects.map((p) => p.machine)).toEqual(["local", entry.id]);
  machines.choose(entry.id);
  expect(page.source.getState()?.filter).toBe(entry.id);
  expect(projectNames(page)).toEqual(names);
  expect(status(page).state).toMatchObject({ state: "connected", machine: entry.id });
  expect(status(page).state).not.toMatchObject({ connection: here });
  machines.choose("local");
  expect(page.source.getState()?.filter).toBe("local");
  expect(projectNames(page)).toEqual(names);
  expect(status(page).state).toMatchObject({ connection: here });
  machines.choose(null);
  expect(page.source.getState()?.filter).toBeNull();
  expect(page.outcomesOf("directory.subscribe")).toHaveLength(2);
  expect(standInLinks(bin)).toHaveLength(1);
});

test("with a conversation open, the page holds what happened while the link was down", async () => {
  const [here, there] = await Promise.all([startMachine("here"), startMachine("there")]);
  const { machines, page } = startApp(here, there);
  const { session } = await there.client.call("sessions.start", {
    project: there.project,
    agent: "fake",
  });
  machines.choose(entry.id);
  await until(() => page.source.getState()?.filter === entry.id, "the saved filter");
  const first = await live(page);
  const items: TimelineItem[] = [];
  let reloads = 0;
  page.source.subscribeTimeline(entry.id + "/" + session.id, {
    item: (item) => items.push(item),
    reload: () => reloads++,
  });
  await until(() => reloads === 1, "the conversation's first page");

  setStandIn(bin, { stderr: "connect: Connection refused\n", exit: 255 });
  processes.childOf(standInLinks(bin).at(-1)!.pid).kill("SIGKILL");
  await until(() => status(page).state.state === "unavailable", "the link to be down");
  await there.client.call("sessions.send", { session: session.id, text: "said while away" });
  await there.client.call("projects.rename", { id: there.project, name: "renamed while away" });
  reachOverSsh(there);

  await live(page, first);
  await until(() => JSON.stringify(items).includes("said while away"), "the missed message");
  expect(projectNames(page)).toEqual(["here-project", "renamed while away"]);
  expect(reloads).toBe(1);
});

test("a terminal's data frames pass the link unchanged in both directions", async () => {
  const there = await startMachine("there");
  reachOverSsh(there);
  host = startHost(there.dataDir, { PATH: process.env.PATH, HOME: there.home });
  await until(() => existsSync(join(there.dataDir, terminalsSocketName)), "the terminal host");
  const output: Buffer[] = [];
  let client!: ClientConnection;
  const carrier = sshCarrier({
    entry: () => entry,
    openssh: async () => ({ ok: true }),
    control: (id) => ({ ok: true, path: join(root, `${id}.ctl`) }),
    hint: async () => undefined,
    spawn: processes.spawn,
    env,
    log: () => {},
  })({
    connected: () => client.open(),
    failed: ({ message }) => expect.unreachable(message),
    data: (bytes) => client.receive(bytes),
    closed: () => client.streamClosed(),
  });
  client = new ClientConnection({
    app,
    write: (bytes) => carrier.write(bytes),
    close: () => carrier.close(),
    onData: (_transfer, data) => output.push(Buffer.from(data)),
  });
  await client.ready;
  const { terminal } = await client.call("terminals.create", {
    target: { project: there.project },
    cols: 80,
    rows: 24,
  });
  await client.call("terminals.attach", { terminal: terminal.id, transfer: 1 });
  await client.call("terminals.input", {
    terminal: terminal.id,
    data: "printf 'ws-%s-\\303\\251' $((40+2))\r",
  });
  await until(() => Buffer.concat(output).includes("ws-42-é"), "the shell's answer");
  await client.call("terminals.close", { terminal: terminal.id });
  client.close();
});
