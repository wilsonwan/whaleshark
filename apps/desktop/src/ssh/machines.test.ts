import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { platformFor, type Platform } from "../platform";
import { FakeSocket } from "../fake-socket";
import {
  ServerConnection,
  connectionNumbers,
  sshBackoff,
  type ServerEvent,
} from "../server-connection";
import type { ConnectionState } from "../server-state";
import type { MachineEntry } from "./entry";
import { MachineRegistry, saveFailedMessage } from "./machines";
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
  platform?: Platform;
  entries?: MachineEntry[];
  chosen?: string;
  raw?: string;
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
  const registry = new MachineRegistry({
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
    pollMs: onlinePollMs,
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
  test("holds this computer first, then the entries in saved order, each with its state", () => {
    const t = setup({
      entries: [machine(2, { user: "u", port: 22, identityFile: "/k" }), machine(1)],
    });
    const list = t.machines.list();
    expect(list.map((item) => [item.id, item.name, item.kind, item.active])).toEqual([
      ["local", "This computer", "local", true],
      [id(2), "Machine 2", "ssh", true],
      [id(1), "Machine 1", "ssh", true],
    ]);
    expect(list[1]).toMatchObject({
      host: "host2.example.test",
      user: "u",
      port: 22,
      identityFile: "/k",
      connectAtStart: true,
      state: { state: "connecting", machine: id(2), socket: "ssh://u@host2.example.test:22" },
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

  test("the server part speaks to it: its state and its requests", async () => {
    const t = setup({ entries: [machine(1)], chosen: id(1) });
    expect(t.server.getState(id(1))).toMatchObject({ machine: id(1), state: "connecting" });
    await connected(t, id(1));
    const outcome = t.server.request("ping", {}, undefined, id(1), 1);
    await settle();
    t.last(id(1)).send({ type: "reply", id: t.last(id(1)).requests()[0]!.id, result: {} });
    expect(await outcome).toMatchObject({ outcome: "result", machine: id(1) });
    expect(t.last("local").requests()).toHaveLength(0);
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
  });

  test("choosing keeps every other machine's link open", async () => {
    const t = setup({ entries: [machine(1)] });
    await connected(t, "local");
    await connected(t, id(1));
    t.machines.choose(id(1));
    t.machines.choose("local");
    expect(t.last("local").closed).toBe(false);
    expect(t.last(id(1)).closed).toBe(false);
    expect(t.count("local")).toBe(1);
    expect(t.count(id(1))).toBe(1);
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

  test("choosing an inactive machine leaves it inactive until Connect", () => {
    const t = setup({ entries: [machine(1, { connectAtStart: false })] });
    t.machines.choose(id(1));
    expect(t.count(id(1))).toBe(0);
    t.machines.connect(id(1));
    expect(t.count(id(1))).toBe(1);
    expect(t.machines.list()[1]).toMatchObject({ active: true, state: { state: "connecting" } });
    expect(t.pageStates.at(-1)).toMatchObject({ state: "connecting", machine: id(1) });
  });

  test("choosing the machine that is chosen sends nothing", () => {
    const t = setup({ entries: [machine(1)] });
    const before = t.pageStates.length;
    t.machines.choose("local");
    expect(t.pageStates).toHaveLength(before);
  });

  test("acknowledgements follow their own connection", async () => {
    const t = setup({ entries: [machine(1)] });
    await connected(t, id(1));
    t.machines.choose(id(1));
    t.last(id(1)).send(directoryChanged);
    const link = t.registry.target(id(1))!.connection;
    t.machines.choose("local");
    t.server.acknowledge(1, "local", 1);
    expect(link.unacknowledged.events).toBe(1);
    t.server.acknowledge(1, id(1), 1);
    expect(link.unacknowledged.events).toBe(0);
    t.server.pageReset();
  });
});

describe("saving", () => {
  const input = { name: "Build box", host: "build.example.test", connectAtStart: true };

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

  test("a new entry is checked, saved, connected and chosen", async () => {
    const t = setup();
    const result = t.machines.save(input);
    expect(result).toMatchObject({ ok: true, id: expect.stringMatching(/^[0-9a-f]{12}$/) });
    const added = (result as { id: string }).id;
    expect(t.count(added)).toBe(1);
    expect(t.machines.chosen()).toBe(added);
    expect(t.server.getState(added)).toMatchObject({ machine: added, state: "connecting" });
    expect(
      JSON.parse(require("node:fs").readFileSync(join(folder, storeFileName), "utf8")),
    ).toEqual({
      machines: [{ id: added, ...input }],
      "chosen-machine": added,
    });
    expect(t.machines.list().map((item) => item.name)).toEqual(["This computer", "Build box"]);
  });

  test("an entry that fails a rule is refused with its field, and nothing changes", () => {
    const t = setup({ entries: [machine(1)] });
    expect(t.machines.save({ ...input, host: "-bad" })).toEqual({
      ok: false,
      field: "host",
      message: "A host cannot start with -.",
    });
    expect(t.machines.save({ ...input, name: "MACHINE 1" })).toMatchObject({ field: "name" });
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

  test("an entry the file cannot hold is not added", () => {
    const t = setup();
    t.store.fail = true;
    expect(t.machines.save(input)).toEqual({ ok: false, message: saveFailedMessage });
    expect(t.machines.list()).toHaveLength(1);
    expect(t.machines.chosen()).toBeNull();
  });

  test("editing changes the entry in place; a new name or connect-at-start leaves the link alone", async () => {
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
      name: "Renamed",
      connectAtStart: false,
      active: true,
    });
    expect(t.machines.list()[1]?.state.state).toBe("connected");
    expect(
      JSON.parse(require("node:fs").readFileSync(join(folder, storeFileName), "utf8")).machines[0]
        .name,
    ).toBe("Renamed");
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

  test("an edit may keep its own name, but not take another's", () => {
    const t = setup({ entries: [machine(1), machine(2)] });
    expect(t.machines.save({ ...machine(1), port: 1 }).ok).toBe(true);
    expect(t.machines.save({ ...machine(1), name: "machine 2" })).toMatchObject({ field: "name" });
  });

  test("an edit of an entry that is gone, or of this computer, is refused", () => {
    const t = setup();
    expect(t.machines.save({ ...machine(5) })).toMatchObject({ ok: false });
    expect(t.machines.save({ ...machine(5), id: "local" })).toMatchObject({ ok: false });
  });

  test("an edit of a machine that is not connected only changes its address", () => {
    const t = setup({ entries: [machine(1, { connectAtStart: false })] });
    t.machines.save({ ...machine(1, { connectAtStart: false }), host: "elsewhere.test" });
    expect(t.count(id(1))).toBe(0);
    expect(t.machines.list()[1]?.state).toMatchObject({
      socket: "ssh://elsewhere.test",
      message: "Not connected.",
    });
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

  test("the carrier reads the entry as it is when it opens", () => {
    const t = setup({ entries: [machine(1)] });
    const reader = t.entriesSeen[0];
    expect(reader?.host).toBe("host1.example.test");
  });
});

describe("removing", () => {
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

  test("the filter falls back to All, and the page gets its state", async () => {
    const t = setup({ entries: [machine(1)], chosen: id(1) });
    await connected(t, "local");
    t.machines.remove(id(1));
    expect(t.machines.chosen()).toBeNull();
    expect(t.pageStates.at(-1)).toMatchObject({ machine: "local", state: "connected" });
    expect(
      JSON.parse(require("node:fs").readFileSync(join(folder, storeFileName), "utf8"))[
        "chosen-machine"
      ],
    ).toBeUndefined();
  });

  test("this computer and unknown ids cannot be removed", () => {
    const t = setup({ entries: [machine(1)] });
    for (const target of ["local", id(9), undefined, 3]) {
      expect(t.machines.remove(target)).toMatchObject({ ok: false });
    }
    expect(t.machines.list()).toHaveLength(2);
  });

  test("during a reconnect wait no attempt follows", async () => {
    const t = setup({ entries: [machine(1)] });
    t.last(id(1)).events.failed({ message: "", outcome: { state: "unavailable", message: "x" } });
    expect(t.registry.machines.list()[1]?.state.state).toBe("unavailable");
    t.machines.remove(id(1));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(t.count(id(1))).toBe(1);
  });

  test("an entry that cannot be written is not removed", () => {
    const t = setup({ entries: [machine(1)] });
    t.store.fail = true;
    expect(t.machines.remove(id(1))).toEqual({ ok: false, message: saveFailedMessage });
    expect(t.machines.list()).toHaveLength(2);
  });
});

describe("connect, disconnect and Try again", () => {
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

  test("disconnecting the chosen machine tells the page", async () => {
    const t = setup({ entries: [machine(1)], chosen: id(1) });
    await connected(t, id(1));
    t.machines.disconnect(id(1));
    expect(t.pageStates.at(-1)).toMatchObject({ machine: id(1), message: "Not connected." });
  });

  test("this computer and unknown ids are never disconnected", () => {
    const t = setup();
    t.machines.disconnect("local");
    t.machines.disconnect("nope");
    t.machines.connect("nope");
    expect(t.machines.list()[0]?.active).toBe(true);
  });

  test("Try again re-runs the OpenSSH check, then attempts now", async () => {
    const t = setup({ entries: [machine(1)] });
    t.last(id(1)).events.failed({ message: "", outcome: { state: "unavailable", message: "x" } });
    await t.machines.retry(id(1));
    expect(t.gate.refresh).toHaveBeenCalledOnce();
    expect(t.count(id(1))).toBe(2);
  });

  test("Try again on a machine that needs a person starts an attempt", async () => {
    const t = setup({ entries: [machine(1)] });
    t.last(id(1)).events.failed({
      message: "",
      outcome: { state: "needs-person", reason: "host-key-changed", message: "m" },
    });
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(t.count(id(1))).toBe(1);
    await t.machines.retry(id(1));
    expect(t.count(id(1))).toBe(2);
  });

  test("Try again twice makes one attempt", async () => {
    const t = setup({ entries: [machine(1)] });
    t.last(id(1)).events.failed({ message: "", outcome: { state: "unavailable", message: "x" } });
    await Promise.all([t.machines.retry(id(1)), t.machines.retry(id(1))]);
    expect(t.count(id(1))).toBe(2);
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

  test("a new failed attempt during refresh supersedes the original retry", async () => {
    const t = setup({ entries: [machine(1)] });
    const fail = (message: string) =>
      t.last(id(1)).events.failed({ message: "", outcome: { state: "unavailable", message } });
    fail("first");
    const pending = t.machines.retry(id(1));
    t.registry.networkBack();
    fail("second");
    await pending;
    expect(t.attempts).toEqual(["background", "background"]);
  });

  test("a machine removed while the check runs gets no attempt", async () => {
    const t = setup({ entries: [machine(1)] });
    let release!: () => void;
    t.gate.refresh.mockImplementation(
      () => new Promise((resolve) => (release = () => resolve({ ok: true }))),
    );
    t.last(id(1)).events.failed({ message: "", outcome: { state: "unavailable", message: "x" } });
    const pending = t.machines.retry(id(1));
    t.machines.remove(id(1));
    release();
    await pending;
    expect(t.count(id(1))).toBe(1);
  });

  test("a machine disconnected while the check runs gets no attempt", async () => {
    const t = setup({ entries: [machine(1)] });
    let release!: () => void;
    t.gate.refresh.mockImplementation(
      () => new Promise((resolve) => (release = () => resolve({ ok: true }))),
    );
    t.last(id(1)).events.failed({ message: "", outcome: { state: "unavailable", message: "x" } });
    const pending = t.machines.retry(id(1));
    t.machines.disconnect(id(1));
    release();
    await pending;
    expect(t.count(id(1))).toBe(1);
    expect(t.machines.list()[1]?.state).toMatchObject({ message: "Not connected." });
  });
});

describe("the network coming back", () => {
  const fail = (t: ReturnType<typeof setup>, machineId: string) =>
    t
      .last(machineId)
      .events.failed({ message: "", outcome: { state: "unavailable", message: "x" } });

  test("makes every waiting, active SSH machine try at once", async () => {
    const t = setup({ entries: [machine(1), machine(2), machine(3, { connectAtStart: false })] });
    fail(t, id(1));
    fail(t, id(2));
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

  test("a machine that was disconnected is left alone", async () => {
    const t = setup({ entries: [machine(1)] });
    t.machines.disconnect(id(1));
    t.setOnline(false);
    await vi.advanceTimersByTimeAsync(onlinePollMs);
    t.setOnline(true);
    await vi.advanceTimersByTimeAsync(onlinePollMs);
    expect(t.count(id(1))).toBe(1);
  });

  test("a network that stays up does nothing", async () => {
    const t = setup({ entries: [machine(1)] });
    fail(t, id(1));
    await vi.advanceTimersByTimeAsync(onlinePollMs * 3);
    expect(t.count(id(1))).toBe(1);
  });
});

describe("things at once", () => {
  test("a state change of a machine that is not chosen reaches the page", async () => {
    const t = setup({ entries: [machine(1)] });
    const before = t.pageStates.length;
    await connected(t, id(1));
    expect(t.pageStates).toHaveLength(before + 1);
    expect(t.pageStates.at(-1)).toMatchObject({ machine: id(1), connection: 1 });
  });

  test("switching back and forth keeps events on their original link", async () => {
    const t = setup({ entries: [machine(1)] });
    await connected(t, "local");
    await connected(t, id(1));
    t.last("local").send(directoryChanged);
    t.machines.choose(id(1));
    t.last("local").send({
      ...directoryChanged,
      data: { ...directoryChanged.data, seq: 2, previous: 1 },
    });
    t.machines.choose("local");
    t.last(id(1)).send(directoryChanged);
    t.machines.choose(id(1));
    expect(t.pageStates.at(-1)).toMatchObject({ machine: id(1) });
    expect(t.pageEvents.map((event) => event.machine)).toEqual(["local", "local", id(1)]);
  });

  test("a machine removed and then chosen is not chosen", () => {
    const t = setup({ entries: [machine(1)] });
    t.machines.remove(id(1));
    t.machines.choose(id(1));
    expect(t.machines.chosen()).toBeNull();
  });

  test("an entry added and removed at once leaves no link behind", () => {
    const t = setup();
    const result = t.machines.save({ name: "a", host: "a.test", connectAtStart: true });
    t.machines.remove((result as { id: string }).id);
    expect(t.machines.list()).toHaveLength(1);
    expect(t.machines.chosen()).toBeNull();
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
    t.machines.save({ ...machine(1), name: "N" });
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
  t.registry.save({ ...machine(1), name: "Renamed" });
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
  t.registry.save({ name: "New", host: "new.test", connectAtStart: false });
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
    const added = t.machines.save({ name: "New", host: "new.test", connectAtStart: true });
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

test("changing filters while opening a recording preserves the result", async () => {
  const t = setup({ entries: [machine(1)] });
  await connected(t, "local");
  await connected(t, id(1));
  const socket = t.last("local");
  const pending = t.server.request("dictation.begin", {}, undefined, "local", 1);
  t.machines.choose(id(1));
  t.machines.choose("local");
  socket.send({
    type: "reply",
    id: socket.requests()[0]!.id,
    result: { dictation: "voice", model: "nano", liveText: false },
  });
  expect(await pending).toMatchObject({ outcome: "result" });
  expect(socket.requests().map((r) => r.method)).toEqual(["dictation.begin"]);
  expect(t.last(id(1)).requests()).toEqual([]);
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
    const input = { name: "Box", host: "box.test", connectAtStart: false };
    t.store.fail = true;
    expect(t.machines.save(input).ok).toBe(false);
    await empty();
    t.store.fail = false;
    t.server.attachPage(undefined);
    t.server.pageReset();
    const added = t.machines.save(input);
    if (!added.ok) throw Error(added.message);
    expect(t.machines.chosen()).toBe(added.id);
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
    expect(t.machines.remove(added.id).ok).toBe(false);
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
