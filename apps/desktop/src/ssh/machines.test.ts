import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { HostKey, ListedComputer } from "@whaleshark/protocol";
import { platformFor, type Platform } from "../platform";
import { FakeSocket } from "../fake-socket";
import {
  checkGapMs,
  checkTimeoutMs,
  ServerConnection,
  connectionNumbers,
  sshBackoff,
  type ServerEvent,
} from "../server-connection";
import type { ConnectionState } from "../server-state";
import type { MachineEntry } from "./entry";
import { HubWays } from "./hub-ways";
import type { FindWay, Way } from "./join";
import type { KeyLine } from "./key-line";
import type { KnownKeys } from "./known-keys";
import { MachineRegistry, type RegistryOptions } from "./machines";
import { OwnSshFiles } from "./own-files";
import { MachineStore, storeFileName } from "./store";
import { temporaryFolder } from "./test-support";

const settle = () => vi.advanceTimersByTimeAsync(0);
const onlinePollMs = 100;

let folder: string;
let removeFolder: () => Promise<void>;
beforeEach(async () => {
  vi.useFakeTimers();
  ({ path: folder, remove: removeFolder } = await temporaryFolder());
});
afterEach(async () => {
  vi.useRealTimers();
  await removeFolder();
});

const id = (index: number) => index.toString(16).padStart(12, "0");
const machine = (index: number, extra: Partial<MachineEntry> = {}): MachineEntry => ({
  id: id(index),
  name: `Machine ${index}`,
  host: `host${index}.example.test`,
  connectAtStart: true,
  ...extra,
});

class FailingStore extends MachineStore {
  fail = false;
  override write(data: Parameters<MachineStore["write"]>[0]): void {
    if (this.fail) throw new Error("disk full");
    super.write(data);
  }
}

interface Options {
  nativeWindows?: boolean;
  platform?: Platform;
  entries?: MachineEntry[];
  chosen?: string;
  raw?: string;
  findWay?: FindWay;
  knownKeys?: KnownKeys;
  keyLine?: KeyLine;
  target?: RegistryOptions["target"];
  files?: OwnSshFiles;
  hubWays?: RegistryOptions["hubWays"];
}

function setup(options: Options = {}) {
  if (options.raw !== undefined) writeFileSync(join(folder, storeFileName), options.raw);
  else if (options.entries) {
    new MachineStore(folder).write({ machines: options.entries, chosen: options.chosen });
  }
  const store = new FailingStore(folder, Date.now, options.platform);
  const attempts: string[] = [];
  const sockets = new Map<string, FakeSocket[]>();
  const nextConnection = connectionNumbers();
  const connection = (machineId: string, socket: string, ssh: boolean) =>
    new ServerConnection({
      socket,
      machine: machineId,
      backoff: ssh ? sshBackoff : undefined,
      app: { name: "whaleshark-desktop", version: "0.0.0" },
      random: () => 0,
      nextConnection,
      openCarrier: (events, kind) => {
        if (ssh) attempts.push(kind!);
        const fake = new FakeSocket(events);
        sockets.set(machineId, [...(sockets.get(machineId) ?? []), fake]);
        return {
          unsentBytes: () => 0,
          write: (bytes) => fake.write(bytes),
          close: () => void (fake.closed = true),
        };
      },
    });
  const gate = { refresh: vi.fn(async () => ({ ok: true as const })) };
  const entriesSeen: MachineEntry[] = [];
  let online = true;
  let network = "192.0.2.7";
  const registry = new MachineRegistry({
    nativeWindows: options.nativeWindows,
    local:
      options.platform?.localServer === false
        ? undefined
        : connection("local", "~/.whaleshark/server.sock", false),
    store,
    gate,
    connect: ({ id: machineId, socket, entry }) => {
      entriesSeen.push(entry());
      return connection(machineId, socket, true);
    },
    describe: async (entry) => ({ user: "u", hostname: entry.host, port: 22 }),
    online: () => online,
    network: () => network,
    pollMs: onlinePollMs,
    ...(options.findWay && { findWay: options.findWay }),
    ...(options.knownKeys && { knownKeys: options.knownKeys }),
    ...(options.keyLine && { keyLine: options.keyLine }),
    ...(options.target && { target: options.target }),
    ...(options.files && { files: options.files }),
    ...(options.hubWays && { hubWays: options.hubWays }),
    deviceName: () => "Bellows",
  });
  const pageStates: ConnectionState[] = [];
  const pageEvents: ServerEvent[] = [];
  registry.server.attachPage({
    state: (state) => pageStates.push(state),
    event: (event) => pageEvents.push(event),
  });
  registry.start();
  const last = (machineId: string) => sockets.get(machineId)!.at(-1)!;
  const count = (machineId: string) => sockets.get(machineId)?.length ?? 0;
  const changes: number[] = [];
  registry.machines.onChange((list) => changes.push(list.length));
  return {
    registry,
    machines: registry.machines,
    server: registry.server,
    store,
    gate,
    sockets,
    attempts,
    last,
    count,
    pageStates,
    pageEvents,
    changes,
    entriesSeen,
    setOnline: (value: boolean) => (online = value),
    join: (value: string) => (network = value),
    saved: () =>
      JSON.parse(
        new MachineStore(folder).path &&
          require("node:fs").readFileSync(new MachineStore(folder).path, "utf8"),
      ),
  };
}

const directoryChanged = {
  type: "event",
  name: "directory.changed",
  data: { epoch: "e", previous: 0, seq: 1, entities: [] },
} as const;

async function connected(t: ReturnType<typeof setup>, machineId: string) {
  t.last(machineId).hello();
  await settle();
}

describe("the list", () => {
  test.each([true, false])(
    "switching to native Windows (%s) clears only the previous local identity",
    (nativeWindows) => {
      const store = new MachineStore(folder);
      const remote = { machines: [machine(1)], chosen: id(1) };
      const localServerId = "11111111-1111-4111-8111-111111111111";
      store.write({ ...remote, localServerId, ...(!nativeWindows && { nativeWindows: true }) });
      const previous = setup({ nativeWindows: !nativeWindows });
      expect(previous.machines.list()[0]!.serverId).toBe(localServerId);
      previous.registry.close();
      const current = setup({ nativeWindows });
      expect(current.machines.list().map(({ id }) => id)).toEqual(["local", id(1)]);
      expect(current.machines.list()[0]!.serverId).toBeUndefined();
      expect(current.machines.chosen()).toBe(remote.chosen);
      expect(store.read().data).toEqual(remote);
      current.registry.close();
    },
  );

  test("names this computer as its server does, and keeps the name after the connection ends", async () => {
    const t = setup({ entries: [machine(1)] });
    const names = () => t.machines.list().map((item) => item.name);
    const reports = (name: string, seq: number) => {
      t.last("local").send({
        type: "event",
        name: "directory.changed",
        data: {
          epoch: "e",
          previous: seq - 1,
          seq,
          entities: [{ kind: "machine", id: "m", seq, data: { name } }],
        },
      });
    };
    await connected(t, "local");
    expect(names()).toEqual(["This computer", "Machine 1"]);
    const before = t.changes.length;
    reports("studio", 1);
    expect(names()).toEqual(["studio", "Machine 1"]);
    expect(t.registry.target("local")?.name).toBe("studio");
    expect(t.changes.length).toBeGreaterThan(before);
    reports("unknown", 2);
    reports(" ", 3);
    expect(names()[0]).toBe("studio");
    reports("x".repeat(100), 4);
    expect(names()[0]).toBe("x".repeat(64));
    reports("machine 1", 5);
    expect(names()).toEqual(["machine 1", "Machine 1"]);
    t.last("local").end();
    await settle();
    expect(names()[0]).toBe("machine 1");
  });

  test("holds this computer first, then the entries in saved order, each with its state", () => {
    const t = setup({
      entries: [machine(2, { host: "[::1]", user: "u", port: 22, identityFile: "/k" }), machine(1)],
    });
    const list = t.machines.list();
    expect(list.map((item) => [item.id, item.name, item.kind, item.active])).toEqual([
      ["local", "This computer", "local", true],
      [id(2), "Machine 2", "ssh", true],
      [id(1), "Machine 1", "ssh", true],
    ]);
    expect(list[1]).toMatchObject({
      host: "[::1]",
      user: "u",
      port: 22,
      identityFile: "/k",
      connectAtStart: true,
      state: { state: "connecting", machine: id(2), socket: "ssh://u@[::1]:22" },
    });
    expect(list[2]).not.toHaveProperty("user");
    expect(list[2]).not.toHaveProperty("port");
    expect(list[2]).not.toHaveProperty("identityFile");
    expect(list[0]).not.toHaveProperty("host");
    expect(list[0]?.state).toMatchObject({ machine: "local" });
  });

  test("an entry that does not connect at start is not connected, and says so", () => {
    const t = setup({ entries: [machine(1, { connectAtStart: false })] });
    expect(t.count(id(1))).toBe(0);
    expect(t.machines.list()[1]).toMatchObject({
      active: false,
      state: {
        state: "unavailable",
        message: "Not connected.",
        connectedBefore: false,
        machine: id(1),
      },
    });
    expect(t.count("local")).toBe(1);
  });

  test("a bad file starts empty and reports the notice; a good one reports none", () => {
    expect(setup({ raw: "{" }).machines.storeProblem()).toBe(
      "The saved connections could not be read.",
    );
    expect(setup({ raw: "{" }).machines.list()).toHaveLength(1);
    expect(setup({ entries: [machine(1)] }).machines.storeProblem()).toBeNull();
  });
});

describe("the chosen machine", () => {
  test("is All unless the file names a machine that is there", () => {
    expect(setup().machines.chosen()).toBeNull();
    expect(setup({ entries: [machine(1)], chosen: id(1) }).machines.chosen()).toBe(id(1));
    expect(setup({ entries: [machine(1)], chosen: id(9) }).machines.chosen()).toBeNull();
    expect(setup({ entries: [machine(1)], chosen: "local" }).machines.chosen()).toBe("local");
  });

  test.each([
    ["the machine chosen before", "local"],
    ["an unknown machine", id(99)],
    ["an invalid machine", "ABCDEFGHIJKL"],
    ["no machine", undefined],
  ])("a request from the page for %s is refused and sent nowhere", async (_name, machineId) => {
    const t = setup({ entries: [machine(1)] });
    await connected(t, "local");
    await connected(t, id(1));
    t.machines.choose(id(1));
    const sent = () => [t.last("local").requests().length, t.last(id(1)).requests().length];
    const before = sent();
    expect(
      await t.server.request("projects.add", { path: "/code/x" }, undefined, machineId, 1, 1),
    ).toMatchObject({ outcome: "failure", reason: "connection_lost" });
    expect(sent()).toEqual(before);
  });

  test("the current selection number cannot authorize another connected machine", async () => {
    const t = setup({ chosen: "local", entries: [machine(1)] });
    await connected(t, "local");
    await connected(t, id(1));
    const reply = t.server.request(
      "ping",
      {},
      undefined,
      id(1),
      2,
      t.machines.list()[0]!.selection,
    );
    await settle();
    expect(t.last(id(1)).requests()).toHaveLength(0);
    expect(await reply).toMatchObject({ reason: "connection_lost" });
  });

  test("choosing keeps both machines attached to the page", async () => {
    const t = setup({ entries: [machine(1)] });
    await connected(t, "local");
    await connected(t, id(1));
    t.last("local").send(directoryChanged);
    expect(t.pageEvents.map((event) => event.machine)).toEqual(["local"]);
    const choices = vi.fn();
    t.machines.onChange((list) => choices(list.find((row) => row.selection !== undefined)?.state));
    t.machines.choose(id(1));
    expect(choices).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ state: "connected", machine: id(1) }),
    );
    t.last("local").send({
      ...directoryChanged,
      data: { ...directoryChanged.data, seq: 2, previous: 1 },
    });
    t.last(id(1)).send(directoryChanged);
    expect(t.pageEvents.map((event) => event.machine)).toEqual(["local", "local", id(1)]);
    expect(t.machines.chosen()).toBe(id(1));
    t.machines.choose("local");
    expect(t.last("local").closed).toBe(false);
    expect(t.last(id(1)).closed).toBe(false);
    expect(t.count("local")).toBe(1);
    expect(t.count(id(1))).toBe(1);
  });

  test("the newest list is told last when a listener changes it", () => {
    const t = setup({ entries: [machine(1)] });
    const update = { state: "updating", keepOpen: false } as const;
    t.machines.onChange(() => t.registry.setUpdate(id(1), update));
    const told = vi.fn();
    t.machines.onChange((list) => told(list.find((row) => row.id === id(1))?.update));
    t.machines.choose(id(1));
    expect(told).toHaveBeenLastCalledWith(update);
  });

  test("choosing is remembered in the file, and an unknown id changes nothing", () => {
    const t = setup({ entries: [machine(1)] });
    t.machines.choose(id(1));
    expect(
      JSON.parse(require("node:fs").readFileSync(join(folder, storeFileName), "utf8")),
    ).toEqual({
      machines: [machine(1)],
      "chosen-machine": id(1),
    });
    t.machines.choose(id(7));
    t.machines.choose(undefined);
    t.machines.choose({});
    expect(t.machines.chosen()).toBe(id(1));
  });

  test("choosing the machine that is chosen sends nothing", () => {
    const t = setup({ entries: [machine(1)], chosen: "local" });
    const selection = t.machines.list()[0]!.selection;
    expect(selection).toBeDefined();
    const before = t.changes.length;
    t.machines.choose("local");
    expect(t.changes).toHaveLength(before);
    expect(t.machines.list()[0]!.selection).toBe(selection);
  });
});

describe("the name of a connection", () => {
  function reports(t: ReturnType<typeof setup>, machineId: string, seq: number, data: object) {
    t.last(machineId).send({
      type: "event",
      name: "directory.changed",
      data: {
        epoch: "e",
        previous: seq - 1,
        seq,
        entities: [{ kind: "machine", id: "m", seq, data: data as { name: string } }],
      },
    });
  }
  const names = (t: ReturnType<typeof setup>) => t.machines.list().map((item) => item.name);
  const savedNames = () =>
    new MachineStore(folder).read().data.machines.map((entry: MachineEntry) => entry.name);

  test("follows the server's, is saved, and stays while the connection is off", async () => {
    const t = setup({ entries: [machine(1)] });
    await connected(t, id(1));
    const { route } = t.machines.list()[1]!;
    reports(t, id(1), 1, { name: "Studio", hostName: "forge" });
    expect(names(t)).toEqual(["This computer", "Studio"]);
    expect(savedNames()).toEqual(["Studio"]);
    expect(t.last(id(1)).closed).toBe(false);
    expect(t.count(id(1))).toBe(1);
    expect(t.machines.list()[1]).toMatchObject({ route, state: { state: "connected" } });
    t.machines.disconnect(id(1));
    expect(names(t)[1]).toBe("Studio");
    t.registry.close();
    const next = setup();
    expect(names(next)[1]).toBe("Studio");
    next.registry.close();
  });

  test("becomes the host name again when the display name is cleared", async () => {
    const t = setup({ entries: [machine(1)] });
    await connected(t, id(1));
    reports(t, id(1), 1, { name: "Studio", hostName: "forge" });
    reports(t, id(1), 2, { name: "forge", hostName: "forge" });
    expect(names(t)[1]).toBe("forge");
    expect(savedNames()).toEqual(["forge"]);
  });

  test("stays as saved with an older server, which has no name to set", async () => {
    const t = setup({ entries: [machine(1)] });
    await connected(t, id(1));
    reports(t, id(1), 1, { name: "forge" });
    expect(names(t)[1]).toBe("Machine 1");
    expect(savedNames()).toEqual(["Machine 1"]);
  });

  test("comes with its icon, which is saved and stays while the connection is off", async () => {
    const t = setup({ entries: [machine(1), machine(2, { icon: "cloud" })] });
    const icons = () => t.machines.list().map((item) => item.icon);
    expect(icons()).toEqual([undefined, undefined, "cloud"]);
    await connected(t, "local");
    reports(t, "local", 1, { name: "here", hostName: "here", icon: "", detectedIcon: "desktop" });
    await connected(t, id(1));
    reports(t, id(1), 1, { name: "a", hostName: "a", icon: "laptop", detectedIcon: "server" });
    expect(icons()).toEqual(["desktop", "laptop", "cloud"]);
    await connected(t, id(2));
    reports(t, id(2), 1, { name: "Machine 2" });
    expect(icons()[2]).toBe("cloud");
    t.machines.disconnect(id(1));
    expect(t.machines.save({ ...machine(1), host: "moved.test" }).ok).toBe(true);
    expect(icons()[1]).toBe("laptop");
    t.registry.close();
    const next = setup();
    expect(next.machines.list().map((item) => item.icon)).toEqual([undefined, "laptop", "cloud"]);
    next.registry.close();
  });

  test("loses its icon when the server gives one this app does not know, and no other", async () => {
    const t = setup({ entries: [machine(1, { icon: "cloud" })] });
    await connected(t, id(1));
    reports(t, id(1), 1, { name: "a", hostName: "a", icon: "toaster" });
    expect(t.machines.list()[1]).not.toHaveProperty("icon");
  });

  test("may equal another's", async () => {
    const t = setup({ entries: [machine(1), machine(2)] });
    for (const index of [1, 2]) {
      await connected(t, id(index));
      reports(t, id(index), 1, { name: "Studio", hostName: "forge" });
    }
    expect(names(t)).toEqual(["This computer", "Studio", "Studio"]);
    expect(savedNames()).toEqual(["Studio", "Studio"]);
  });

  test("follows an edited host until the server has given one", async () => {
    const t = setup();
    const added = t.machines.save({ host: "one.test", connectAtStart: true });
    if (!added.ok) throw new Error(added.message);
    const edit = (host: string) => t.machines.save({ id: added.id, host, connectAtStart: true });
    edit("two.test");
    expect(names(t)[1]).toBe("two.test");
    await connected(t, added.id);
    reports(t, added.id, 1, { name: "Studio", hostName: "two" });
    edit("three.test");
    expect(names(t)[1]).toBe("Studio");
  });

  test("is cut to 64 characters when the host is longer", () => {
    const t = setup();
    expect(t.machines.save({ host: "h".repeat(200), connectAtStart: false }).ok).toBe(true);
    expect(names(t)[1]).toBe("h".repeat(64));
  });
});

describe("saving", () => {
  const input = { host: "build.example.test", connectAtStart: true };

  test("a Windows identity must be valid on both creation and edit", () => {
    const t = setup({ platform: platformFor("win32") });
    const invalid = { ...input, identityFile: "/key" };
    expect(t.machines.save(invalid)).toMatchObject({ field: "identityFile" });
    const added = t.machines.save({ ...input, identityFile: "C:\\my key" });
    if (!added.ok) throw new Error(added.message);
    expect(t.machines.save({ ...invalid, id: added.id })).toMatchObject({ field: "identityFile" });
    expect(t.store.read().data.machines[0]?.identityFile).toBe("C:\\my key");
    expect(t.machines.save({ ...input, id: added.id, identityFile: "~\\key" }).ok).toBe(true);
    expect(t.store.read().data.machines[0]?.identityFile).toBe("~\\key");
    t.registry.close();
  });

  test("a new entry is checked, saved and connected, and the choice stays", async () => {
    const t = setup();
    const result = t.machines.save(input);
    expect(result).toMatchObject({ ok: true, id: expect.stringMatching(/^[0-9a-f]{12}$/) });
    const added = (result as { id: string }).id;
    expect(t.count(added)).toBe(1);
    expect(t.machines.chosen()).toBeNull();
    expect(t.server.getState(added)).toMatchObject({ machine: added, state: "connecting" });
    expect(
      JSON.parse(require("node:fs").readFileSync(join(folder, storeFileName), "utf8")),
    ).toEqual({
      machines: [{ id: added, name: input.host, ...input, adding: true }],
    });
    expect(t.machines.list().map((item) => item.name)).toEqual([
      "This computer",
      "build.example.test",
    ]);
  });

  test("a new entry leaves the connection that the person chose", () => {
    const t = setup({ entries: [machine(1)] });
    t.machines.choose(id(1));
    expect(t.machines.save(input).ok).toBe(true);
    expect(t.machines.chosen()).toBe(id(1));
    expect(t.store.read().data.chosen).toBe(id(1));
  });

  test("an entry that fails a rule is refused with its field, and nothing changes", () => {
    const t = setup({ entries: [machine(1)] });
    expect(t.machines.save({ ...input, host: "-bad" })).toEqual({
      ok: false,
      field: "host",
      message: "A host cannot start with -.",
    });
    expect(t.machines.list()).toHaveLength(2);
    expect(t.machines.chosen()).toBeNull();
  });

  test("the 33rd entry is refused", () => {
    const t = setup({ entries: Array.from({ length: 32 }, (_, index) => machine(index + 1)) });
    expect(t.machines.save(input)).toEqual({
      ok: false,
      message: "At most 32 connections can be saved.",
    });
    expect(t.machines.list()).toHaveLength(33);
  });

  test("editing changes the entry in place; connect-at-start leaves the link and the name alone", async () => {
    const t = setup({ entries: [machine(1)] });
    await connected(t, id(1));
    const first = t.last(id(1));
    expect(t.machines.save({ ...machine(1), name: "Renamed", connectAtStart: false })).toEqual({
      ok: true,
      id: id(1),
    });
    expect(t.count(id(1))).toBe(1);
    expect(first.closed).toBe(false);
    expect(t.machines.list()[1]).toMatchObject({
      name: "Machine 1",
      connectAtStart: false,
      active: true,
    });
    expect(t.machines.list()[1]?.state.state).toBe("connected");
    expect(
      JSON.parse(require("node:fs").readFileSync(join(folder, storeFileName), "utf8")).machines[0]
        .name,
    ).toBe("Machine 1");
  });

  test.each([
    ["host", { host: "other.example.test" }],
    ["user", { user: "bob" }],
    ["port", { port: 2200 }],
    ["identity file", { identityFile: "/k/id" }],
  ])("editing the %s restarts the link at the new address", async (_name, change) => {
    const t = setup({ entries: [machine(1)] });
    await connected(t, id(1));
    const first = t.last(id(1));
    expect(t.machines.save({ ...machine(1), ...change }).ok).toBe(true);
    expect(first.closed).toBe(true);
    expect(t.count(id(1))).toBe(2);
    expect(t.machines.list()[1]?.state).toMatchObject({ state: "connecting" });
    expect(t.entriesSeen).toHaveLength(1);
  });

  test("an edit of an entry that is gone, or of this computer, is refused", () => {
    const t = setup({ entries: [machine(1)] });
    expect(t.machines.save({ ...machine(5) })).toMatchObject({ ok: false });
    expect(t.machines.save({ ...machine(5), id: "local" })).toMatchObject({ ok: false });
    for (const target of ["local", id(9), undefined, 3]) {
      expect(t.machines.remove(target)).toMatchObject({ ok: false });
      t.machines.disconnect(target);
    }
    t.machines.connect("nope");
    expect(t.machines.list()).toHaveLength(2);
    expect(t.machines.list()[0]?.active).toBe(true);
  });

  test("an edit during a connect ends that attempt and ends in one new attempt at the new host", async () => {
    const t = setup({ entries: [machine(1)] });
    const first = t.last(id(1));
    t.machines.save({ ...machine(1), host: "new.example.test" });
    first.hello();
    await settle();
    expect(first.closed).toBe(true);
    expect(t.count(id(1))).toBe(2);
    expect(t.machines.list()[1]?.state).toMatchObject({
      state: "connecting",
      socket: "ssh://new.example.test",
    });
    await connected(t, id(1));
    expect(t.machines.list()[1]?.state).toMatchObject({
      state: "connected",
      socket: "ssh://new.example.test",
    });
  });
});

describe("adding", () => {
  const input = { host: "new.example.test", connectAtStart: true };
  const outcome = (state: "not-installed" | "needs-person" | "not-running", reason?: string) => ({
    message: "",
    outcome: { state, reason, message: "" } as never,
  });
  const adding = (t: ReturnType<typeof setup>, machineId: string) =>
    t.machines.list().find((row) => row.id === machineId)?.adding;
  function add(t = setup()) {
    const added = t.machines.save(input);
    if (!added.ok) throw new Error(added.message);
    return { t, added: added.id };
  }

  test("lasts through a sign-in that fails, an edit and a computer without a server", async () => {
    const { t, added } = add();
    t.last(added).events.failed(outcome("needs-person", "auth"));
    expect(adding(t, added)).toBe(true);
    t.machines.save({ ...input, id: added, host: "other.example.test" });
    t.last(added).events.failed(outcome("not-installed", "missing"));
    expect(adding(t, added)).toBe(true);
    expect(new MachineStore(folder).read().data.machines[0]?.adding).toBe(true);
    t.registry.added(added);
    expect(adding(t, added)).toBeUndefined();
    expect(new MachineStore(folder).read().data.machines[0]).not.toHaveProperty("adding");
    t.machines.save({ ...input, id: added, host: "third.example.test" });
    expect(adding(t, added)).toBeUndefined();
  });

  test.each([
    ["connected", (socket: FakeSocket) => socket.hello()],
    ["incompatible", (socket: FakeSocket) => socket.hello(999)],
    ["stopped", (socket: FakeSocket) => socket.events.failed(outcome("not-running"))],
    ["old", (socket: FakeSocket) => socket.events.failed(outcome("not-installed", "old"))],
  ])("ends at a server that is there and %s", async (_name, answer) => {
    const { t, added } = add();
    answer(t.last(added));
    await settle();
    expect(adding(t, added)).toBeUndefined();
  });

  test("tells of each attempt that finds no server, though the state stays the same", () => {
    const { t, added } = add();
    const told = vi.fn();
    t.last(added).events.failed(outcome("not-installed", "missing"));
    t.machines.onChange(told);
    const before = t.machines.list().find((row) => row.id === added)!;
    void t.registry.retry(added);
    return vi.waitFor(() => {
      t.last(added).events.failed(outcome("not-installed", "missing"));
      const after = t.machines.list().find((row) => row.id === added)!;
      expect(after).toEqual({ ...before, failedAttempts: 2 });
      expect(told).toHaveBeenCalled();
    });
  });

  test("a connection from before is not being added", () => {
    const t = setup({ entries: [machine(1)] });
    t.last(id(1)).events.failed(outcome("not-installed", "missing"));
    expect(adding(t, id(1))).toBeUndefined();
  });
});

describe("removing", () => {
  test("finishes removal even when an SSH file cannot be deleted", async () => {
    const files = new OwnSshFiles(folder);
    const entry = machine(1);
    const t = setup({ entries: [entry], chosen: entry.id, files });
    await connected(t, entry.id);
    const target = t.registry.target(entry.id)!;
    const ways = files.trustWays(entry);
    mkdirSync(join(folder, "ssh", `known-${entry.id}`));
    expect(t.machines.remove(entry.id)).toEqual({ ok: true, id: entry.id });
    expect(t.machines.chosen()).toBeNull();
    expect(target.signal.aborted).toBe(true);
    expect(t.last(entry.id).closed).toBe(true);
    expect(existsSync(ways.knownHosts)).toBe(false);
    expect(t.store.read().data.machines).toEqual([]);
  });

  test("ends the link, deletes the entry and changes nothing else", async () => {
    const t = setup({ entries: [machine(1), machine(2)] });
    await connected(t, id(1));
    expect(t.machines.remove(id(1))).toEqual({ ok: true, id: id(1) });
    expect(t.last(id(1)).closed).toBe(true);
    expect(t.machines.list().map((item) => item.id)).toEqual(["local", id(2)]);
    expect(
      JSON.parse(require("node:fs").readFileSync(join(folder, storeFileName), "utf8")).machines,
    ).toEqual([machine(2)]);
    expect(t.last(id(2)).closed).toBe(false);
  });
});

describe("connect, disconnect and Try again", () => {
  test("a reconnect keeps the destination version until the SSH settings change", () => {
    const t = setup({ entries: [machine(1)] });
    const before = t.machines.list()[1]!;
    t.machines.disconnect(before.id);
    t.machines.connect(before.id);
    const after = t.machines.list()[1]!;
    expect(after.route).not.toBe(before.route);
    expect(after.destinationVersion).toBe(before.destinationVersion);
    expect(t.machines.save(machine(1, { identityFile: "/keys/alternate" })).ok).toBe(true);
    expect(t.machines.list()[1]!.destinationVersion).not.toBe(after.destinationVersion);
  });

  test("disconnect ends the link and reports Not connected; connect makes an attempt again", async () => {
    const t = setup({ entries: [machine(1)] });
    await connected(t, id(1));
    t.machines.disconnect(id(1));
    expect(t.last(id(1)).closed).toBe(true);
    expect(t.machines.list()[1]).toMatchObject({
      active: false,
      state: { message: "Not connected." },
    });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(t.count(id(1))).toBe(1);
    t.machines.connect(id(1));
    expect(t.count(id(1))).toBe(2);
    expect(t.machines.list()[1]).toMatchObject({ active: true, state: { state: "connecting" } });
  });

  test("Try again re-runs the OpenSSH check, then attempts now", async () => {
    const t = setup({ entries: [machine(1)] });
    t.last(id(1)).events.failed({ message: "", outcome: { state: "unavailable", message: "x" } });
    await t.machines.retry(id(1));
    expect(t.gate.refresh).toHaveBeenCalledOnce();
    expect(t.count(id(1))).toBe(2);
  });

  test("Try again replaces an automatic retry with one attempt that can ask for sign-in", async () => {
    const t = setup({ entries: [machine(1)] });
    t.last(id(1)).events.failed({ message: "", outcome: { state: "unavailable", message: "x" } });
    await vi.advanceTimersByTimeAsync(sshBackoff.firstWaitMs);
    const automatic = t.last(id(1));
    expect(t.attempts).toEqual(["background", "background"]);
    expect(t.machines.list()[1]?.state.state).toBe("unavailable");

    await t.machines.retry(id(1));
    await t.machines.retry(id(1));
    expect(t.gate.refresh).toHaveBeenCalledOnce();
    expect(automatic.closed).toBe(true);
    expect(t.attempts).toEqual(["background", "background", "person"]);
  });

  test("Try again on a machine that is not connected connects it without a second attempt", async () => {
    const t = setup({ entries: [machine(1, { connectAtStart: false })] });
    await Promise.all([t.machines.retry(id(1)), t.machines.retry(id(1))]);
    expect(t.count(id(1))).toBe(1);
  });

  test("Try again on this computer does not run the OpenSSH check", async () => {
    const t = setup();
    t.last("local").events.failed({ code: "ENOENT", message: "" });
    await t.machines.retry("local");
    expect(t.gate.refresh).not.toHaveBeenCalled();
    expect(t.count("local")).toBe(2);
  });

  test("the server part retries a background machine without prompting", async () => {
    const t = setup({ entries: [machine(1)], chosen: "local" });
    t.last(id(1)).events.failed({ message: "", outcome: { state: "unavailable", message: "x" } });
    t.server.retry(id(1), t.machines.list()[1]!.route);
    t.machines.choose(id(1));
    await settle();
    expect(t.gate.refresh).toHaveBeenCalledOnce();
    expect(t.count(id(1))).toBe(2);
    expect(t.attempts).toEqual(["background", "background"]);
  });

  test("a retry needs the route of its own machine and the chooser must still name it", async () => {
    const t = setup({ chosen: "local", entries: [machine(1)] });
    t.last(id(1)).events.failed({ message: "", outcome: { state: "unavailable", message: "x" } });
    const [local, row] = t.machines.list();
    for (const route of [undefined, local!.route, String(row!.route)]) t.server.retry(id(1), route);
    t.server.retry(id(1), row!.route, local!.selection);
    await settle();
    expect(t.gate.refresh).not.toHaveBeenCalled();
    expect(t.attempts).toEqual(["background"]);
  });

  test.each(["away", "back", "before delivery"])(
    "a chooser retry expires on a switch %s",
    async (when) => {
      const t = setup({ entries: [machine(1)], chosen: id(1) });
      t.last(id(1)).events.failed({ message: "", outcome: { state: "unavailable", message: "x" } });
      const row = t.machines.list()[1]!;
      const retry = () => t.server.retry(row.id, row.route, row.selection);
      if (when !== "before delivery") retry();
      t.machines.choose("local");
      if (when !== "away") t.machines.choose(row.id);
      if (when === "before delivery") retry();
      await settle();
      expect(t.gate.refresh).toHaveBeenCalledTimes(when === "before delivery" ? 0 : 1);
      expect(t.attempts).toEqual(["background"]);
    },
  );

  test.each(["edited", "disconnected"])(
    "a delayed retry cannot act on a route that was %s",
    async (when) => {
      const t = setup({ entries: [machine(1)], chosen: id(1) });
      const fail = () =>
        t
          .last(id(1))
          .events.failed({ message: "", outcome: { state: "unavailable", message: "x" } });
      fail();
      const row = t.machines.list()[1]!;
      if (when === "edited")
        expect(t.machines.save(machine(1, { host: "other.example.test" })).ok).toBe(true);
      else {
        t.machines.disconnect(row.id);
        t.machines.connect(row.id);
      }
      fail();
      t.server.retry(row.id, row.route, row.selection);
      await settle();
      expect(t.gate.refresh).not.toHaveBeenCalled();
      expect(t.attempts).toEqual(["background", "person"]);
      t.server.retry(row.id, t.machines.list()[1]!.route, row.selection);
      await settle();
      expect(t.attempts).toEqual(["background", "person", "background"]);
    },
  );

  test("Try again survives an automatic sign-in failure during the OpenSSH check", async () => {
    const t = setup({ entries: [machine(1)] });
    t.last(id(1)).events.failed({ message: "", outcome: { state: "unavailable", message: "x" } });
    await vi.advanceTimersByTimeAsync(sshBackoff.firstWaitMs);
    let release!: () => void;
    t.gate.refresh.mockImplementation(
      () => new Promise((resolve) => (release = () => resolve({ ok: true }))),
    );
    const pending = t.machines.retry(id(1));
    t.last(id(1)).events.failed({
      message: "",
      outcome: { state: "needs-person", reason: "auth", message: "Sign in" },
    });
    expect(t.machines.list()[1]?.state.state).toBe("needs-person");
    release();
    await pending;
    expect(t.attempts).toEqual(["background", "background", "person"]);
  });

  test.each(["first", "second"])(
    "a newer failure during refresh supersedes the retry even with message %s",
    async (nextMessage) => {
      const t = setup({ entries: [machine(1)] });
      const fail = (message: string) =>
        t.last(id(1)).events.failed({ message: "", outcome: { state: "unavailable", message } });
      fail("first");
      const pending = t.machines.retry(id(1));
      t.registry.networkBack();
      fail(nextMessage);
      await pending;
      expect(t.attempts).toEqual(["background", "background"]);
    },
  );

  test.each(["remove", "disconnect"] as const)(
    "a machine subject to %s while the check runs gets no attempt",
    async (action) => {
      const t = setup({ entries: [machine(1)] });
      let release!: () => void;
      t.gate.refresh.mockImplementation(
        () => new Promise((resolve) => (release = () => resolve({ ok: true }))),
      );
      t.last(id(1)).events.failed({ message: "", outcome: { state: "unavailable", message: "x" } });
      const pending = t.machines.retry(id(1));
      t.machines[action](id(1));
      release();
      await pending;
      expect(t.count(id(1))).toBe(1);
      if (action === "disconnect")
        expect(t.machines.list()[1]?.state).toMatchObject({ message: "Not connected." });
    },
  );
});

describe("the network coming back", () => {
  const pings = (t: ReturnType<typeof setup>, machineId: string) =>
    t
      .last(machineId)
      .requests()
      .filter((message) => message.method === "ping").length;

  test("checks every open connection, also when the computer joins another network", async () => {
    const t = setup({ entries: [machine(1), machine(2)] });
    await connected(t, id(1));
    await connected(t, id(2));
    await vi.advanceTimersByTimeAsync(onlinePollMs * 3);
    expect(pings(t, id(1))).toBe(0);
    t.join("198.51.100.4");
    await vi.advanceTimersByTimeAsync(onlinePollMs * 3);
    expect([pings(t, id(1)), pings(t, id(2))]).toEqual([1, 1]);
    await vi.advanceTimersByTimeAsync(checkTimeoutMs + sshBackoff.firstWaitMs);
    expect(t.count(id(1))).toBe(2);
    await connected(t, id(1));
    t.setOnline(false);
    await vi.advanceTimersByTimeAsync(onlinePollMs);
    t.setOnline(true);
    await vi.advanceTimersByTimeAsync(onlinePollMs);
    expect(pings(t, id(1))).toBe(1);
  });

  const fail = (t: ReturnType<typeof setup>, machineId: string) =>
    t
      .last(machineId)
      .events.failed({ message: "", outcome: { state: "unavailable", message: "x" } });

  test("makes every waiting, active SSH machine try at once", async () => {
    const t = setup({ entries: [machine(1), machine(2), machine(3, { connectAtStart: false })] });
    fail(t, id(1));
    fail(t, id(2));
    await vi.advanceTimersByTimeAsync(onlinePollMs * 3);
    expect(t.count(id(1))).toBe(1);
    t.setOnline(false);
    await vi.advanceTimersByTimeAsync(onlinePollMs);
    expect(t.count(id(1))).toBe(1);
    t.setOnline(true);
    await vi.advanceTimersByTimeAsync(onlinePollMs);
    expect(t.count(id(1))).toBe(2);
    expect(t.count(id(2))).toBe(2);
    expect(t.count(id(3))).toBe(0);
  });

  test("skips this computer, a connected machine, one mid-attempt and one that needs a person", async () => {
    const t = setup({ entries: [machine(1), machine(2), machine(3)] });
    t.last("local").events.failed({ code: "ENOENT", message: "" });
    await connected(t, id(1));
    t.last(id(3)).events.failed({
      message: "",
      outcome: { state: "needs-person", reason: "auth", message: "m" },
    });
    t.setOnline(false);
    await vi.advanceTimersByTimeAsync(onlinePollMs);
    t.setOnline(true);
    await vi.advanceTimersByTimeAsync(onlinePollMs);
    expect(t.count("local")).toBe(1);
    expect(t.count(id(1))).toBe(1);
    expect(t.count(id(2))).toBe(1);
    expect(t.count(id(3))).toBe(1);
  });
});

describe("changes and descriptions", () => {
  test("the page hears about every change of the list or a state, until it stops listening", async () => {
    const t = setup({ entries: [machine(1)] });
    const heard: string[] = [];
    const stop = t.machines.onChange((list) => heard.push(list[1]?.state.state ?? "none"));
    t.last(id(1)).events.failed({ message: "", outcome: { state: "unavailable", message: "x" } });
    await vi.advanceTimersByTimeAsync(1000);
    await connected(t, id(1));
    t.machines.save({ ...machine(1), connectAtStart: false });
    expect(heard).toEqual(["unavailable", "connected", "connected"]);
    stop();
    t.machines.disconnect(id(1));
    expect(heard).toHaveLength(3);
  });

  test("describes a machine with the view of its configuration", async () => {
    const t = setup({ entries: [machine(1)] });
    expect(await t.machines.describe(id(1))).toEqual({
      user: "u",
      hostname: "host1.example.test",
      port: 22,
    });
    expect(await t.machines.describe("local")).toHaveProperty("error");
    expect(await t.machines.describe(undefined)).toHaveProperty("error");
  });
});

describe("closing", () => {
  test("ends every link and stops watching the network", async () => {
    const t = setup({ entries: [machine(1)] });
    t.registry.close();
    expect(t.last("local").closed).toBe(true);
    expect(t.last(id(1)).closed).toBe(true);
    t.setOnline(false);
    await vi.advanceTimersByTimeAsync(onlinePollMs * 3);
    expect(vi.getTimerCount()).toBe(0);
  });
});

test("equal upload ids, drops and leaving a machine affect only their link", async () => {
  const t = setup({ entries: [machine(1)] });
  await connected(t, "local");
  await connected(t, id(1));
  const upload = (machine: string, number: number) =>
    t.server.upload({ name: "n", size: 1 }, new ArrayBuffer(1), 1, machine, number);
  const local = upload("local", 1);
  const remote = upload(id(1), 2);
  expect(t.last("local").requests()).toHaveLength(1);
  expect(t.last(id(1)).requests()).toHaveLength(1);
  t.server.dropUpload(1, id(1), 1);
  t.server.dropUpload(1, "local", 1);
  expect(await local).toMatchObject({ reason: "connection_lost" });
  expect(await upload(id(1), 2)).toMatchObject({ code: "invalid_params" });
  const second = upload("local", 1);
  t.machines.choose(id(1));
  const attachment = { name: "n", size: 1, id: "a1", kind: "file", mediaType: null };
  t.last("local").send({
    type: "reply",
    id: t.last("local").requests().at(-1)!.id,
    result: { attachment },
  });
  expect(await second).toMatchObject({ outcome: "result" });
  t.last(id(1)).send({
    type: "reply",
    id: t.last(id(1)).requests()[0]!.id,
    result: { attachment },
  });
  expect(await remote).toMatchObject({ outcome: "result", machine: id(1), connection: 2 });
});

test("only the attempt started by the person's action may ask", async () => {
  const t = setup({ entries: [machine(1), machine(2, { connectAtStart: false })] });
  expect(t.attempts.splice(0)).toEqual(["background"]);
  t.registry.save({ ...machine(2), host: "other.test", connectAtStart: false });
  t.registry.save({ ...machine(1), connectAtStart: false });
  expect(t.attempts).toEqual([]);
  t.registry.choose(id(2));
  expect(t.attempts).toEqual([]);
  t.registry.connect(id(2));
  expect(t.attempts.splice(0)).toEqual(["person"]);
  t.last(id(2)).events.failed({
    message: "",
    outcome: { state: "needs-person", reason: "auth", message: "m" },
  });
  t.registry.choose(id(2));
  await settle();
  expect(t.attempts).toEqual([]);
  await t.registry.retry(id(2));
  expect(t.attempts.splice(0)).toEqual(["person"]);
  t.registry.disconnect(id(2));
  t.registry.connect(id(2));
  expect(t.attempts.splice(0)).toEqual(["person"]);
  t.registry.save({ ...machine(1), host: "else.test" });
  expect(t.attempts.splice(0)).toEqual(["person"]);
  t.registry.save({ host: "new.test", connectAtStart: false });
  expect(t.attempts.splice(0)).toEqual(["person"]);
  await connected(t, id(2));
  await t.registry.retry(id(2));
  t.last(id(2)).events.closed();
  await vi.advanceTimersByTimeAsync(1000);
  expect(t.attempts.splice(0)).toEqual(["background"]);
  t.last(id(2)).events.failed({
    message: "",
    outcome: { state: "not-installed", reason: "missing" },
  });
  await t.registry.retry(id(2));
  expect(t.attempts.splice(0)).toEqual(["person"]);
  t.last(id(2)).events.failed({
    message: "",
    outcome: { state: "not-installed", reason: "missing" },
  });
  await vi.advanceTimersByTimeAsync(300_000);
  expect(t.attempts.splice(0)).toEqual(["background"]);
  t.last(id(2)).events.failed({ message: "", outcome: { state: "unavailable", message: "m" } });
  t.registry.networkBack();
  expect(t.attempts.splice(0)).toEqual(["background"]);
  t.registry.close();
});

test("reloading while a retry checks SSH does not let the next page ask", async () => {
  const t = setup({ entries: [machine(1)] });
  t.last(id(1)).events.failed({
    message: "",
    outcome: { state: "needs-person", reason: "auth", message: "m" },
  });
  const pending = t.registry.retry(id(1));
  t.server.pageReset();
  await pending;
  expect(t.attempts).toEqual(["background"]);
});

describe("the page on every link", () => {
  test("a delayed chooser write is never dispatched or accepted after switching back", async () => {
    const t = setup({ chosen: "local", entries: [machine(1)] });
    await connected(t, "local");
    await connected(t, id(1));
    const selection = t.machines.list()[0]!.selection;
    const write = () =>
      t.server.request("projects.add", { path: "/p" }, undefined, "local", 1, selection);
    const pending = write();
    const remote = t.server.request("ping", {}, undefined, id(1), 2);
    const local = t.last("local");
    expect(local.requests()).toHaveLength(1);
    t.machines.choose(id(1));
    t.machines.choose("local");
    expect(t.machines.list()[0]!.selection).not.toBe(selection);
    expect(await write()).toMatchObject({ reason: "connection_lost" });
    local.send({
      type: "reply",
      id: local.requests()[0]!.id,
      error: { code: "invalid_params", message: "old" },
    });
    t.last(id(1)).send({ type: "reply", id: t.last(id(1)).requests()[0]!.id, result: {} });
    expect(await pending).toMatchObject({ reason: "connection_lost" });
    expect(await remote).toMatchObject({ outcome: "result", machine: id(1), connection: 2 });
    expect(local.requests()).toHaveLength(1);
    expect(t.last(id(1)).requests()).toHaveLength(1);
  });

  test.each(["route", "disconnect", "drop"])(
    "a %s change retires the old connection before another write",
    async (change) => {
      const t = setup({ entries: [machine(1)] });
      const target = id(1);
      await connected(t, target);
      const old = t.last(target);
      const write = () => t.server.request("projects.add", { path: "/p" }, undefined, target, 1);
      const pending = write();
      old.send(directoryChanged);
      old.send({
        type: "reply",
        id: old.requests()[0]!.id,
        error: { code: "invalid_params", message: "old" },
      });
      if (change === "route") t.machines.save({ ...machine(1), host: "else.test" });
      if (change === "disconnect") {
        t.machines.disconnect(target);
        t.machines.connect(target);
      }
      if (change === "drop") {
        old.end();
        expect(t.server.getState(target)).toMatchObject({ state: "connecting" });
        expect(t.pageStates.at(-1)).toMatchObject({ machine: target, state: "connecting" });
        await vi.advanceTimersByTimeAsync(1000);
      }
      expect(await pending).toMatchObject({ reason: "connection_lost" });
      await connected(t, target);
      expect(t.server.getState(target)).toMatchObject({ connection: 2 });
      expect(await write()).toMatchObject({ reason: "connection_lost" });
      expect(
        await t.server.upload({ name: "n", size: 1 }, new ArrayBuffer(1), 1, target, 1),
      ).toMatchObject({ reason: "connection_lost" });
      expect(t.last(target).requests()).toEqual([]);
      old.send(directoryChanged);
      t.last(target).send(directoryChanged);
      t.server.acknowledge(1, target, 1);
      const link = t.registry.target(target)!.connection;
      expect(t.pageEvents.map((e) => e.connection)).toEqual([1, 2]);
      expect(link.unacknowledged.events).toBe(1);
      t.server.acknowledge(1, "local", 2);
      expect(link.unacknowledged.events).toBe(1);
      t.server.acknowledge(1, target, 2);
      expect(link.unacknowledged.events).toBe(0);
      expect(t.last("local").requests()).toEqual([]);
    },
  );

  test("an inactive machine can be read but a call or background retry cannot start it", async () => {
    const t = setup({ entries: [machine(1, { connectAtStart: false })] });
    await connected(t, "local");
    expect(t.server.getState(id(1))).toMatchObject({ state: "unavailable", machine: id(1) });
    for (const target of [id(1), id(2), undefined, null, ["local"], "LOCAL"]) {
      t.server.retry(target, t.machines.list()[1]?.route);
      expect(await t.server.request("ping", {}, undefined, target, undefined)).toMatchObject({
        reason: "not_connected",
      });
      expect(
        await t.server.upload({ name: "n", size: 1 }, new ArrayBuffer(1), 1, target, 1),
      ).toMatchObject({ outcome: "failure" });
    }
    for (const number of [undefined, "1", 0, -1, 1.5]) {
      expect(await t.server.request("ping", {}, undefined, "local", number)).toMatchObject({
        reason: "not_connected",
      });
    }
    expect(t.count(id(1))).toBe(0);
    expect(t.gate.refresh).not.toHaveBeenCalled();
    expect(t.last("local").requests()).toEqual([]);
  });

  test("a full page queue closes only its link, and a new link starts empty", async () => {
    const t = setup({ entries: [machine(1)] });
    await connected(t, "local");
    await connected(t, id(1));
    const local = t.last("local");
    for (let n = 0; n < 1000; n++) local.send(directoryChanged);
    t.machines.choose(id(1));
    expect(local.closed).toBe(false);
    t.last(id(1)).send(directoryChanged);
    local.send(directoryChanged);
    expect(local.closed).toBe(true);
    expect(t.last(id(1)).closed).toBe(false);
    expect(t.pageEvents).toHaveLength(1001);
    await vi.advanceTimersByTimeAsync(250);
    await connected(t, "local");
    t.last("local").send(directoryChanged);
    expect(t.pageEvents.at(-1)).toMatchObject({ machine: "local", connection: 3 });
    expect(t.registry.target("local")!.connection.unacknowledged.events).toBe(1);
    expect(t.registry.target(id(1))!.connection.unacknowledged.events).toBe(1);
  });

  test("adding and removing a link attaches and retires the page without another listener", async () => {
    const t = setup();
    const added = t.machines.save({ host: "new.test", connectAtStart: true });
    if (!added.ok) throw new Error(added.message);
    const target = added.id;
    await connected(t, target);
    const socket = t.last(target);
    socket.send(directoryChanged);
    const pending = t.server.request("ping", {}, undefined, target, 1);
    t.machines.remove(target);
    expect(await pending).toMatchObject({ reason: "connection_lost" });
    socket.send(directoryChanged);
    expect(t.pageEvents.map((e) => e.machine)).toEqual([target]);
    expect(t.server.getState(target)).toBeUndefined();
    t.server.retry(target, t.machines.list()[1]?.route);
    expect(await t.server.request("ping", {}, undefined, target, 1)).toMatchObject({
      outcome: "failure",
    });
    expect(t.count(target)).toBe(1);
    expect(t.last("local").requests()).toEqual([]);
  });

  test("reload clears both queues and cancels both recordings and uploads, even while opening", async () => {
    const t = setup({ entries: [machine(1)] });
    const ids = ["local", id(1)];
    for (const target of ids) await connected(t, target);
    const calls = ids.map((target, i) => {
      const socket = t.last(target);
      socket.send(directoryChanged);
      const recording = t.server.request("dictation.begin", {}, undefined, target, i + 1);
      const upload = t.server.upload({ name: "n", size: 1 }, new ArrayBuffer(1), 1, target, i + 1);
      const reply = () =>
        socket.send({
          type: "reply",
          id: socket.requests()[0]!.id,
          result: { dictation: "voice", model: "nano", liveText: false },
        });
      return { recording, upload, reply, socket, target };
    });
    calls[0]!.reply();
    expect(await calls[0]!.recording).toMatchObject({ outcome: "result" });
    t.server.pageReset();
    calls[1]!.reply();
    expect(await calls[1]!.recording).toMatchObject({ reason: "connection_lost" });
    for (const { upload, socket, target } of calls) {
      expect(await upload).toMatchObject({ reason: "connection_lost" });
      expect(socket.requests().map((r) => r.method)).toEqual([
        "dictation.begin",
        "attachments.upload",
        "dictation.cancel",
      ]);
      expect(t.registry.target(target)!.connection.unacknowledged).toEqual({ bytes: 0, events: 0 });
    }
  });
});

test("a reloaded page can reuse an upload id before the old call settles", async () => {
  const t = setup();
  await connected(t, "local");
  const upload = () => t.server.upload({ name: "n", size: 1 }, new ArrayBuffer(1), 1, "local", 1);
  const pending = t.server.request("ping", {}, undefined, "local", 1);
  const old = upload();
  t.server.pageReset();
  const next = upload();
  expect(await old).toMatchObject({ reason: "connection_lost" });
  const socket = t.last("local");
  socket.send({ type: "reply", id: socket.requests()[0]!.id, result: {} });
  expect(await pending).toMatchObject({ reason: "connection_lost" });
  expect(socket.requests().map((r) => r.method)).toEqual([
    "ping",
    "attachments.upload",
    "attachments.upload",
  ]);
  t.server.dropUpload(1, "local", 1);
  expect(await next).toMatchObject({ reason: "connection_lost" });
});

describe("a client without a local server", () => {
  const platform = platformFor("win32");
  test.each(["local", id(1), ""])(
    "clears stale choice %s on disk when there are no entries",
    (chosen) => {
      const t = setup({ platform, entries: [], chosen });
      expect(t.machines.chosen()).toBeNull();
      expect(t.saved()).toEqual({ machines: [] });
      expect(t.sockets.size).toBe(0);
    },
  );
  test.each([
    ["local", 1],
    ["missing", 1],
    [undefined, 1],
    [id(2), 2],
  ] as const)("remembered choice %s never activates an inactive entry", (chosen, index) => {
    const entries = [1, 2, 3].map((n) => machine(n, { connectAtStart: false }));
    const t = setup({ platform, entries, chosen });
    expect(t.machines.list().map((item) => item.id)).toEqual(entries.map((item) => item.id));
    expect(t.machines.chosen()).toBe(index === 2 ? id(2) : null);
    t.machines.choose("local");
    expect(t.machines.chosen()).toBe(index === 2 ? id(2) : null);
    t.machines.remove(id(index));
    expect(t.machines.chosen()).toBeNull();
    expect(t.saved()["chosen-machine"]).toBeUndefined();
    expect(t.sockets.size).toBe(0);
    t.registry.close();
    expect(setup({ platform }).machines.chosen()).toBe(t.machines.chosen());
  });
  test("empty startup, failed writes, first save, page reload and last removal", async () => {
    const t = setup({ platform, raw: "bad" });
    expect(t.machines.storeProblem()).toBeTruthy();
    const empty = async () => {
      expect(t.machines.list()).toEqual([]);
      expect(t.machines.chosen()).toBeNull();
      expect(t.registry.target("local")).toBeUndefined();
      for (const target of [null, undefined, "local", "no-machine", id(1)]) {
        t.server.retry(target, 1);
        t.machines.connect(target);
        await t.machines.retry(target);
        expect(await t.server.request("ping", {}, undefined, target, 1)).toMatchObject({
          reason: "not_connected",
        });
        expect(await t.server.upload({}, new ArrayBuffer(1), 1, target, 1)).toMatchObject({
          reason: "not_connected",
        });
      }
      expect(t.gate.refresh).not.toHaveBeenCalled();
      expect(t.count("local")).toBe(0);
    };
    await empty();
    const input = { host: "box.test", connectAtStart: false };
    t.store.fail = true;
    expect(t.machines.save(input)).toEqual({
      ok: false,
      message: "The connection could not be saved.",
    });
    await empty();
    t.store.fail = false;
    t.server.attachPage(undefined);
    t.server.pageReset();
    const added = t.machines.save(input);
    if (!added.ok) throw Error(added.message);
    expect(t.machines.chosen()).toBeNull();
    t.machines.choose(added.id);
    expect(t.attempts).toEqual(["person"]);
    const text = readFileSync(t.store.path, "utf8");
    expect(text.endsWith("\n")).toBe(true);
    expect(text).not.toContain("\r");
    writeFileSync(t.store.path, text.replace("\n", "\r\n"));
    expect(t.store.read().data.chosen).toBe(added.id);
    const event = vi.fn();
    t.server.attachPage({ state: vi.fn(), event });
    await connected(t, added.id);
    t.last(added.id).send(directoryChanged);
    expect(event).toHaveBeenCalledOnce();
    const pending = t.server.request("ping", {}, undefined, added.id, 1);
    t.store.fail = true;
    expect(t.machines.remove(added.id)).toEqual({
      ok: false,
      message: "The connection could not be saved.",
    });
    expect(t.machines.chosen()).toBe(added.id);
    t.store.fail = false;
    expect(t.machines.remove(added.id).ok).toBe(true);
    expect(await pending).toMatchObject({ reason: "connection_lost" });
    t.last(added.id).send(directoryChanged);
    expect(event).toHaveBeenCalledOnce();
    expect(t.saved()).toEqual({ machines: [] });
    await empty();
    t.registry.close();
    expect(setup({ platform }).machines.chosen()).toBeNull();
  });
});

describe("the id of a server", () => {
  const server = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  const ids = (t: ReturnType<typeof setup>) => t.machines.list().map((item) => item.serverId);
  const entity = (serverId?: string) => ({
    kind: "machine" as const,
    id: "m",
    seq: 1,
    data: { name: "forge", ...(serverId && { serverId }) },
  });
  function tells(t: ReturnType<typeof setup>, at: string, epoch: string, serverId?: string) {
    t.last(at).send({
      type: "event",
      name: "directory.changed",
      data: { epoch, previous: 0, seq: 1, entities: [entity(serverId)] },
    });
  }

  test("is remembered with the connection, through a disconnect, an older server and a restart of the app", async () => {
    const t = setup({ entries: [machine(1)] });
    await connected(t, "local");
    tells(t, "local", "e1", server);
    await connected(t, id(1));
    tells(t, id(1), "e2", other);
    expect(ids(t)).toEqual([server, other]);
    tells(t, id(1), "e3");
    t.machines.disconnect(id(1));
    expect(ids(t)).toEqual([server, other]);
    t.registry.close();
    const next = setup();
    expect(ids(next)).toEqual([server, other]);
    next.registry.close();
  });

  test("is shared by two ways to one server, and not by a copy", async () => {
    const t = setup({ entries: [machine(1), machine(2)] });
    for (const at of ["local", id(1), id(2)]) await connected(t, at);
    tells(t, "local", "e1", server);
    tells(t, id(1), "e2", server);
    tells(t, id(2), "e1", server);
    expect(ids(t)).toEqual([server, undefined, server]);
    t.last("local").end();
    t.last(id(2)).end();
    await settle();
    expect(ids(t)).toEqual([server, undefined, server]);
  });

  test("is forgotten when the connection is edited to go elsewhere, and freed when it is removed", async () => {
    const t = setup({ entries: [machine(1), machine(2)] });
    for (const at of [id(1), id(2)]) await connected(t, at);
    tells(t, id(1), "e1", server);
    tells(t, id(2), "e2", server);
    t.machines.save({ ...machine(1), connectAtStart: false });
    expect(ids(t)).toEqual([undefined, server, undefined]);
    t.machines.save({ ...machine(1), host: "moved.test", serverId: server });
    expect(ids(t)[1]).toBeUndefined();
    t.machines.remove(id(1));
    expect(ids(t)).toEqual([undefined, server]);
  });

  test("is learned when the page catches up after the server was updated", async () => {
    const t = setup();
    await connected(t, "local");
    const state = t.machines.list()[0]!.state;
    if (state.state !== "connected") throw new Error("Not connected");
    const cursor = { epoch: "e0", seq: 3 };
    const reply = t.server.request(
      "directory.subscribe",
      { cursor },
      {},
      "local",
      state.connection,
    );
    await settle();
    const sent = t.last("local").requests().at(-1)!;
    t.last("local").send({
      type: "reply",
      id: sent.id,
      result: { epoch: "e1", seq: 1, reset: true, entities: [entity(server)] },
    });
    await reply;
    expect(ids(t)).toEqual([server]);
  });
});

describe("the trusted way to a computer", () => {
  const pinned = [{ type: "ssh-ed25519", encoded: "AAAA" }];
  const known = [{ type: "ssh-ed25519", encoded: "BBBB" }];

  function trusting(entry: MachineEntry, proxy = false) {
    return setup({
      entries: [entry],
      knownKeys: async () => known,
      target: async ({ host }) => ({ hostname: `${host}.example`, port: 2222, proxy }),
    }).registry;
  }

  test("has the address ssh goes to, with the keys this computer accepted there", async () => {
    const entry = machine(1);
    expect(await trusting(entry).trustedWay(entry.id)).toEqual({
      addresses: [{ address: `${entry.host}.example`, port: 2222 }],
      hostKeys: known,
    });
  });

  test("has the pinned keys of a computer of the list and no other", async () => {
    const entry = machine(1, { hostKeys: pinned, user: "ada" });
    expect(await trusting(entry).trustedWay(entry.id)).toMatchObject({ hostKeys: pinned });
  });

  test("has no address when another computer is in between", async () => {
    const entry = machine(1);
    expect(await trusting(entry, true).trustedWay(entry.id)).toEqual({
      addresses: [],
      hostKeys: known,
    });
  });

  test("is unknown for this computer itself", async () => {
    expect(await trusting(machine(1)).trustedWay("local")).toBeUndefined();
  });
});

describe("the command that lets this computer in", () => {
  const line = "ssh-ed25519 AAAA ada@desk";

  test("holds the key that ssh offers there", async () => {
    const entry = machine(1);
    const { registry } = setup({ entries: [entry], keyLine: async () => line });
    expect((await registry.keyCommand(entry.id))?.command).toContain(`'${line}'`);
  });

  test("is empty when this computer has no key, and absent for this computer itself", async () => {
    const entry = machine(1);
    const { registry } = setup({ entries: [entry], keyLine: async () => undefined });
    expect(await registry.keyCommand(entry.id)).toEqual({ command: null });
    expect(await registry.keyCommand("local")).toBeUndefined();
  });
});

describe("joining a computer of the list", () => {
  const kiln: ListedComputer = {
    id: "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10",
    name: "Kiln",
    user: "ada",
    addresses: [{ address: "192.0.2.7", port: 22 }],
    hostKeys: [{ type: "ssh-ed25519", encoded: "AAAA" }],
  };
  const at = { host: "192.0.2.7", port: 22 };

  const falseKeys = [{ type: "ssh-ed25519", encoded: "BBBB" }];
  const access = (own: boolean): Way => ({ state: "access", ...at, own });

  /** `known` holds what this computer accepts already, by host. */
  function joining(
    way: Way,
    known: Record<string, HostKey[]> = { "192.0.2.7": kiln.hostKeys },
    entries?: MachineEntry[],
  ) {
    const findWay = vi.fn<FindWay>(async () => way);
    const knownKeys: KnownKeys = async ({ host }) => known[host] ?? [];
    return { findWay, ...setup({ entries, findWay, knownKeys, files: new OwnSshFiles(folder) }) };
  }

  async function join({ registry }: ReturnType<typeof joining>, how: string, listed = kiln) {
    const joined = await registry.join(listed, how);
    if (joined.state !== "joined") throw new Error(joined.state);
    return joined.id;
  }

  test.each(["try", "let-in", "hub"])(
    "cancelling while checking an address (%s) neither saves nor starts the connection",
    async (way) => {
      const { registry, findWay, store, attempts } = joining(access(false));
      const before = store.read().data;
      let finish!: (way: Way) => void;
      findWay.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
      const pending = registry.join(kiln, way, "first");
      await vi.waitFor(() => expect(findWay).toHaveBeenCalledOnce());
      registry.cancelJoin(kiln.id, "first");
      finish(access(false));
      await pending;
      expect(store.read().data).toEqual(before);
      expect(attempts).toEqual([]);
    },
  );

  test("a cancelled check cannot finish a retry or cancel another caller", async () => {
    const { registry, findWay, attempts } = joining(access(false));
    let finish!: (way: Way) => void;
    findWay.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const first = registry.join(kiln, "try", "first");
    await vi.waitFor(() => expect(findWay).toHaveBeenCalledOnce());
    registry.cancelJoin(kiln.id, "first");
    const retry = registry.join(kiln, "try", "retry");
    const other = registry.join(kiln, "try", "other");
    registry.cancelJoin(kiln.id, "retry");
    finish(access(false));
    expect(await first).toEqual({ state: "unreachable" });
    expect(await other).toMatchObject({ state: "joined" });
    await retry;
    expect(findWay).toHaveBeenCalledTimes(2);
    expect(attempts).toEqual(["background"]);
  });

  test("connects without a question to one it knows, with that key pinned", async () => {
    const t = joining(access(false));
    const listed = { ...kiln, hostKeys: [...kiln.hostKeys, ...falseKeys] };
    const id = await join(t, "try", listed);
    expect(t.findWay).toHaveBeenCalledExactlyOnceWith(kiln, ["person"]);
    expect(t.store.read().data.machines).toMatchObject([
      { id, name: "Kiln", ...at, user: "ada", serverId: kiln.id, hostKeys: kiln.hostKeys },
    ]);
    expect(t.registry.list().at(-1)).toMatchObject({ id, listed: true, serverId: kiln.id });
    expect(t.attempts).toEqual(["background"]);
  });

  test.each([
    ["it never met", {}],
    ["with another key at its address", { "192.0.2.7": falseKeys }],
  ])("tries nothing at a computer %s", async (_, known) => {
    const { registry, findWay, store } = joining(access(false), known);
    expect(await registry.join(kiln, "try")).toEqual({ state: "no-access" });
    expect(findWay).not.toHaveBeenCalled();
    expect(store.read().data.machines).toEqual([]);
  });

  test("does not take the key of another computer for the one on the list", async () => {
    const other = machine(1, { serverId: kiln.id.replace("1", "2"), ...at });
    const { registry, findWay } = joining(access(false), undefined, [other]);
    expect(await registry.join(kiln, "try")).toEqual({ state: "no-access" });
    registry.remove(other.id);
    expect(await registry.join(kiln, "try")).toEqual({ state: "no-access" });
    expect(findWay).not.toHaveBeenCalled();
  });

  test("still knows one that was connected by hand and removed, also at a new address", async () => {
    const mine = machine(1, { serverId: kiln.id });
    const t = joining(access(false), { [mine.host]: kiln.hostKeys }, [mine]);
    t.registry.remove(mine.id);
    await join(t, "try");
    expect(t.findWay).toHaveBeenCalledExactlyOnceWith(kiln, ["person"]);
  });

  test("removing a hub connection survives restart until it is added by hand", async () => {
    const first = joining(access(true));
    first.registry.remove(await join(first, "hub"));
    first.registry.close();
    const next = joining(access(true));
    expect(await next.registry.join(kiln, "hub")).toEqual({ state: "removed" });
    expect(next.findWay).not.toHaveBeenCalled();
    expect(next.store.read().data.machines).toEqual([]);
    const id = await join(next, "try");
    expect(await join(next, "hub")).toBe(id);
  });

  test("a first hub connection uses only this app’s key and saves the checked pins", async () => {
    const t = joining(access(true), {});
    const id = await join(t, "hub");
    expect(t.findWay).toHaveBeenCalledExactlyOnceWith(kiln, ["own"]);
    expect(t.store.read().data.machines).toMatchObject([
      { id, ownKey: true, hostKeys: kiln.hostKeys },
    ]);
    expect(t.attempts).toEqual(["background"]);
    expect(await t.registry.join({ ...kiln, hostKeys: falseKeys }, "hub")).toEqual({
      state: "other-key",
    });
    t.registry.remove(id);
    expect(await t.registry.join({ ...kiln, hostKeys: falseKeys }, "try")).toEqual({
      state: "no-access",
    });
    expect(t.findWay).toHaveBeenCalledOnce();
    expect(t.store.read().data.known).toMatchObject([{ hostKeys: kiln.hostKeys }]);
    await join(t, "try", { ...kiln, hostKeys: [...falseKeys, ...kiln.hostKeys] });
    expect(t.findWay).toHaveBeenLastCalledWith(kiln, ["person", "own"]);
  });

  test("the hub cannot change a key known at an address or connect without one", async () => {
    const t = joining(access(true), { [at.host]: falseKeys });
    expect(await t.registry.join(kiln, "hub")).toEqual({ state: "other-key" });
    expect(await t.registry.join({ ...kiln, hostKeys: [] }, "hub")).toEqual({ state: "no-access" });
    expect(t.findWay).not.toHaveBeenCalled();
    expect(t.store.read().data.machines).toEqual([]);
  });

  test("a saved connection with another pin stays disconnected", async () => {
    const entry = machine(1, { serverId: kiln.id, hostKeys: falseKeys });
    const t = joining(access(true), {}, [entry]);
    t.registry.disconnect(entry.id);
    const before = [...t.attempts];
    expect(await t.registry.join(kiln, "hub")).toEqual({ state: "other-key" });
    expect(t.attempts).toEqual(before);
    expect(t.findWay).not.toHaveBeenCalled();
  });

  test("a different key presented over SSH never becomes a hub connection", async () => {
    const t = joining({ state: "other-key" }, {});
    const before = t.store.read().data;
    expect(await t.registry.join(kiln, "hub")).toEqual({ state: "other-key" });
    expect(t.store.read().data).toEqual(before);
    expect(t.attempts).toEqual([]);
  });

  test("a compared request pins the keys, and only another one changes them", async () => {
    const t = joining(access(true), {});
    const id = await join(t, "let-in");
    expect(t.findWay).toHaveBeenLastCalledWith(kiln, ["own"]);
    expect(t.store.read().data).toMatchObject({
      known: [{ id: kiln.id, letIn: true, hostKeys: kiln.hostKeys }],
      machines: [{ ownKey: true, hostKeys: kiln.hostKeys }],
    });
    t.registry.remove(id);

    expect(await t.registry.join({ ...kiln, hostKeys: falseKeys }, "try")).toEqual({
      state: "no-access",
    });
    expect(t.findWay).toHaveBeenCalledTimes(1);
    const moved = { ...kiln, addresses: [{ address: "198.51.100.4", port: 22 }] };
    const both = { ...moved, hostKeys: [...falseKeys, ...kiln.hostKeys] };
    t.registry.remove(await join(t, "try", both));
    expect(t.findWay).toHaveBeenLastCalledWith(moved, ["person", "own"]);

    await join(t, "let-in", { ...kiln, hostKeys: falseKeys });
    expect(t.store.read().data.machines).toMatchObject([{ hostKeys: falseKeys }]);
  });

  test("without access it saves nothing", async () => {
    const { registry, store } = joining({ state: "no-access", ...at });
    expect(await registry.join(kiln, "try")).toEqual({ state: "no-access" });
    expect(store.read().data.machines).toEqual([]);
  });

  test("by hand it keeps the keys to expect until the computer answered", async () => {
    const t = joining(access(false), {});
    const expected = { name: kiln.name, hostKeys: kiln.hostKeys };
    const saved = t.registry.save({ ...at, connectAtStart: true, expected });
    if (!saved.ok) throw new Error(saved.message);
    const entry = () => t.store.read().data.machines[0];
    expect(entry()).toMatchObject({ expected });
    expect(entry()).not.toHaveProperty("hostKeys");
    expect(t.attempts).toEqual(["person"]);
    t.registry.save({ id: saved.id, ...at, connectAtStart: false });
    expect(entry()).toMatchObject({ expected });
    await connected(t, saved.id);
    const data = { name: "Kiln", serverId: kiln.id };
    const entities = [{ kind: "machine" as const, id: "m", seq: 1, data }];
    t.last(saved.id).send({
      type: "event",
      name: "directory.changed",
      data: { epoch: "e1", previous: 0, seq: 1, entities },
    });
    expect(entry()).toMatchObject({ serverId: kiln.id });
    expect(entry()).not.toHaveProperty("expected");
  });

  test.each<Way>([{ state: "other-key" }, { state: "unreachable", message: "No answer." }])(
    "passes on that it is $state",
    async (way) => {
      const { registry, store } = joining(way);
      for (const how of ["try", "let-in"]) expect(await registry.join(kiln, how)).toEqual(way);
      expect(store.read().data.machines).toEqual([]);
    },
  );

  test("a connection the person has to the same computer is used as it is", async () => {
    const mine = machine(1, { serverId: kiln.id, connectAtStart: false });
    const { registry, findWay, attempts } = joining({ state: "unreachable" }, {}, [mine]);
    expect(await registry.join(kiln, "try")).toEqual({ state: "joined", id: mine.id });
    expect(findWay).not.toHaveBeenCalled();
    expect(attempts).toHaveLength(1);
    expect(registry.list()).toHaveLength(2);
  });

  test("pairing again updates only the selected connection to a shared server", async () => {
    const first = machine(1, { serverId: kiln.id, connectAtStart: false });
    const second = machine(2, {
      serverId: kiln.id,
      identityFile: "/keys/second",
      connectAtStart: false,
    });
    const t = joining(access(true), {}, [first, second]);
    const cancel = t.machines.join(kiln, "let-in", "cancel", first.id);
    const pair = t.machines.join(kiln, "let-in", "pair", second.id);
    t.machines.cancelJoin(first.id, "cancel");
    expect(await cancel).toEqual({ state: "unreachable" });
    expect(await pair).toEqual({
      state: "joined",
      id: second.id,
    });
    const [unchanged, paired] = t.store.read().data.machines;
    expect(unchanged).toEqual(first);
    expect(paired).toMatchObject({ id: second.id, name: second.name, ...at, ownKey: true });
    expect(paired).not.toHaveProperty("identityFile");
    expect(t.count(first.id)).toBe(0);
    expect(t.count(second.id)).toBe(1);
  });

  test("an approval for a missing or redirected connection cannot update a different one", async () => {
    const first = machine(1, { serverId: kiln.id, connectAtStart: false });
    const second = machine(2, { serverId: kiln.id.replace("1", "2"), connectAtStart: false });
    const t = joining(access(true), {}, [first, second]);
    for (const selected of [second.id, id(3)]) {
      expect(await t.machines.join(kiln, "let-in", "pair", selected)).toMatchObject({
        state: "failed",
      });
    }
    expect(t.findWay).not.toHaveBeenCalled();
    expect(t.store.read().data.machines).toEqual([first, second]);
  });

  test("pairing again switches a saved connection to the approved app key", async () => {
    const mine = machine(1, {
      serverId: kiln.id,
      user: "old",
      identityFile: "/keys/personal",
      connectAtStart: false,
    });
    const t = joining(access(true), {}, [mine]);
    t.registry.connect(mine.id);
    t.last(mine.id).events.failed({
      message: "",
      outcome: { state: "needs-person", reason: "auth", pairingEnded: true, message: "Pair again" },
    });
    expect(await join(t, "let-in")).toBe(mine.id);
    expect(t.findWay).toHaveBeenCalledExactlyOnceWith(kiln, ["own"]);
    expect(t.store.read().data.machines).toEqual([
      {
        id: mine.id,
        name: mine.name,
        connectAtStart: false,
        adding: true,
        ...at,
        serverId: kiln.id,
        user: kiln.user,
        hostKeys: kiln.hostKeys,
        ownKey: true,
      },
    ]);
    expect((await t.registry.keyCommand(mine.id))?.command).toContain(
      new OwnSshFiles(folder).publicLine(),
    );
    expect(t.attempts).toEqual(["person", "person"]);
  });

  test("a failed check of the approved key leaves the saved connection alone", async () => {
    const mine = machine(1, {
      serverId: kiln.id,
      identityFile: "/keys/personal",
      connectAtStart: false,
    });
    const t = joining({ state: "other-key" }, {}, [mine]);
    expect(await t.registry.join(kiln, "let-in")).toEqual({ state: "other-key" });
    expect(t.store.read().data.machines).toEqual([mine]);
    expect(t.attempts).toEqual([]);
  });

  test("a computer that is there already gets the server it lacks, and keeps the one it has", async () => {
    const mine = machine(1, { serverId: kiln.id });
    const t = joining({ state: "unreachable" }, {}, [mine]);
    const adding = () => t.registry.list().find(({ id }) => id === mine.id)?.adding;
    await t.registry.join(kiln, "try");
    expect(adding()).toBe(true);
    await connected(t, mine.id);
    expect(adding()).toBeUndefined();
    await t.registry.join(kiln, "try");
    expect(adding()).toBeUndefined();
  });

  test("refuses what is not a computer of the list, and tells the name and key of this app", async () => {
    const { registry, findWay } = joining({ state: "unreachable" });
    for (const [listed, how] of [
      [{ ...kiln, user: "-oProxyCommand=x" }, "try"],
      [{ ...kiln, hostKeys: [{ type: "x", encoded: "a b" }] }, "try"],
      [kiln, "password"],
      [null, "try"],
    ])
      expect(await registry.join(listed, how)).toMatchObject({ state: "failed" });
    expect(findWay).not.toHaveBeenCalled();
    expect(registry.device()).toEqual({
      name: "Bellows",
      key: new OwnSshFiles(folder).publicKey(),
    });
  });
});

test("a computer that waits connects as soon as the hub leads to it, and no other", async () => {
  const [lamp, desk] = ["1", "2"].map((digit) => `${digit.repeat(8)}-7a3b-4d69-9c1e-0b2a4d6f8e10`);
  const use = vi.fn(() => [lamp!]);
  const t = setup({
    entries: [
      machine(1, { serverId: lamp }),
      machine(2, { serverId: desk }),
      machine(3, { serverId: lamp, connectAtStart: false }),
    ],
    hubWays: { use, ledTo: [] },
  });
  const outcome = { state: "unavailable" as const, message: "Connection timed out" };
  for (let round = 0; round < 4; round++) {
    for (const index of [1, 2]) t.last(id(index)).events.failed({ message: "", outcome });
    await vi.advanceTimersByTimeAsync(8_000);
  }
  for (const index of [1, 2]) t.last(id(index)).events.failed({ message: "", outcome });
  await vi.advanceTimersByTimeAsync(checkGapMs);
  const before = [1, 2, 3].map((index) => t.count(id(index)));
  const way = { hub: "local", computers: [lamp] };
  t.machines.setHubWay(way);
  expect(use).toHaveBeenCalledWith(way);
  expect([1, 2, 3].map((index) => t.count(id(index)))).toEqual([before[0]! + 1, before[1], 0]);
  t.machines.setHubWay(way);
  expect(t.count(id(1))).toBe(before[0]! + 1);
});

test("remembers the computers that the hub led to for the next start", () => {
  const lamp = "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10";
  const ways = () =>
    new HubWays({ prompts: { lead: vi.fn() }, log: () => {}, connection: vi.fn() });
  const t = setup({ entries: [machine(1, { serverId: lamp })], hubWays: ways() });
  t.machines.setHubWay({ hub: "local", computers: [lamp] });
  const next = ways();
  setup({ hubWays: next });
  expect(next.ledTo).toEqual([lamp]);
});
