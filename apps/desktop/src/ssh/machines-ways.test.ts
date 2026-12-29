import type { ListedComputer } from "@whaleshark/protocol";
import { otherComputersFeature, phoneSignOutFeature } from "@whaleshark/protocol";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { FakeSocket } from "../fake-socket";
import {
  connectionNumbers,
  leftNetworkMs,
  ServerConnection,
  sshBackoff,
  type AttemptKind,
  type Carrier,
} from "../server-connection";
import type { FailureOutcome } from "../server-state";
import type { MachineEntry } from "./entry";
import { MachineRegistry, type RegistryOptions } from "./machines";
import { MachineStore, parseStore, storeFileName } from "./store";
import { entry, temporaryFolder } from "./test-support";
import { leadsElsewhere, type LearnedWay } from "../../../../packages/ways/src/ways";

const kiln = "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10";
const oven = "2f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10";
const local: LearnedWay = { address: "192.168.1.5", port: 22 };
const tailnet: LearnedWay = { address: "100.101.1.5", port: 22 };
const changed = {
  state: "needs-person",
  reason: "host-key-changed",
  message: "changed",
} as const;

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

const settle = () => vi.advanceTimersByTimeAsync(0);

function computer(addresses: LearnedWay[], id = kiln): ListedComputer {
  return { id, name: "Kiln", user: "sam", addresses, hostKeys: [] };
}

function setup(saved: Partial<MachineEntry> = {}, typedWay?: RegistryOptions["typedWay"]) {
  new MachineStore(folder).write({ machines: [{ ...entry, ...saved }] });
  const attempts: { socket: FakeSocket; kind?: AttemptKind; carrier: Carrier }[] = [];
  /** What the next attempt goes by. */
  const next: { carrier: Partial<Carrier> } = { carrier: {} };
  let network = "192.168.1.7";
  const registry = new MachineRegistry({
    store: new MachineStore(folder),
    gate: { refresh: async () => ({ ok: true }) },
    connect: ({ id, socket }) =>
      new ServerConnection({
        socket,
        machine: id,
        backoff: sshBackoff,
        app: { name: "whaleshark-desktop", version: "0.0.0" },
        random: () => 0,
        nextConnection: connectionNumbers(),
        openCarrier: (events, kind) => {
          const fake = new FakeSocket(events);
          const carrier: Carrier = {
            ...next.carrier,
            unsentBytes: () => 0,
            write: (bytes) => fake.write(bytes),
            close: () => fake.end(),
          };
          attempts.push({ socket: fake, kind, carrier });
          return carrier;
        },
      }),
    describe: async () => ({ error: "" }),
    online: () => true,
    network: () => network,
    pollMs: 100,
    typedWay,
    acceptsWay: (way) =>
      leadsElsewhere(way, {
        eth0: [{ address: "192.168.1.7", internal: false }],
      } as unknown as Parameters<typeof leadsElsewhere>[1]),
  });
  const last = () => attempts.at(-1)!;
  const reply = async (method: string, result: Record<string, unknown>) => {
    const asked = last()
      .socket.requests()
      .findLast((request) => request.method === method);
    if (!asked) throw new Error(`Nobody asked ${method}`);
    last().socket.send({ type: "reply", id: asked.id, result });
    await settle();
  };
  const isServer = (id: string) => ({
    epoch: "e",
    seq: 1,
    reset: true,
    entities: [{ kind: "machine", id: "m", seq: 1, data: { name: "Kiln", serverId: id } }],
  });
  const connects = async (addresses: LearnedWay[] | undefined, id = kiln, told = id) => {
    last().socket.hello(undefined, undefined, addresses ? [otherComputersFeature] : []);
    await settle();
    if (addresses) await reply("computers.subscribe", { computer: computer(addresses, told) });
    last().socket.send({
      type: "event",
      name: "directory.changed",
      data: { ...isServer(id), previous: 0 },
    });
    await settle();
  };
  const tells = async (told: ListedComputer | null) => {
    last().socket.send({ type: "event", name: "computers.changed", data: { computer: told } });
    await settle();
  };
  const fails = async (outcome: FailureOutcome) => {
    last().socket.events.failed({ message: "", outcome });
    await settle();
  };
  const stored = () =>
    JSON.parse(readFileSync(join(folder, storeFileName), "utf8")).machines[0] as MachineEntry;
  const summary = () => registry.list()[0]!;
  registry.start();
  return {
    registry,
    attempts,
    next,
    last,
    reply,
    isServer,
    connects,
    tells,
    fails,
    stored,
    summary,
    join: (value: string) => (network = value),
  };
}

test("a remote desktop connection introduces itself without claiming a pairing", async () => {
  const t = setup();
  t.last().socket.hello(undefined, undefined, [phoneSignOutFeature]);
  await settle();
  const introductions = t
    .last()
    .socket.requests()
    .filter((r) => r.method === "phones.introduce");
  expect(introductions.map((r) => r.params)).toEqual([{ name: "Computer", device: "computer" }]);
  t.registry.close();
});

describe("the addresses that a server tells", () => {
  test("are kept with the connection, and follow its computer", async () => {
    const t = setup();
    await t.connects([tailnet, local]);
    expect(t.stored()).toMatchObject({ serverId: kiln, ways: [tailnet, local] });
    await t.tells(computer([tailnet, { address: "10.0.0.5", port: 22 }]));
    expect(t.stored().ways).toEqual([tailnet, { address: "10.0.0.5", port: 22 }]);
    await t.tells(null);
    await t.tells(computer([]));
    expect(t.stored().ways).toHaveLength(2);
    t.registry.close();
  });

  test("lead nowhere that is this device, loopback or on neither network", async () => {
    const t = setup();
    const lies = ["127.0.0.1", "::1", "0.0.0.0", "169.254.169.254", "192.168.1.7", "localhost"];
    await t.connects([...lies.map((address) => ({ address, port: 22 })), local]);
    expect(t.stored().ways).toEqual([local]);
    t.registry.close();
  });

  test("count only for the server that this connection leads to", async () => {
    const t = setup({ serverId: kiln });
    await t.connects([local], kiln, oven);
    expect(t.stored()).not.toHaveProperty("ways");
    t.registry.close();
  });

  test("go when another server answers at the host, or the person changes it", async () => {
    const t = setup({ serverId: kiln, ways: [local] });
    await t.connects(undefined, oven);
    expect(t.stored()).toMatchObject({ serverId: oven });
    expect(t.stored()).not.toHaveProperty("ways");
    await t.tells(computer([tailnet], oven));
    expect(t.stored().ways).toEqual([tailnet]);
    t.registry.save({ id: entry.id, host: "other.example", connectAtStart: true, ways: [local] });
    expect(t.stored()).not.toHaveProperty("ways");
    t.registry.close();
  });

  test("are not asked of an older server, and what is kept stays", async () => {
    const t = setup({ serverId: kiln, ways: [local] });
    await t.connects(undefined);
    expect(t.last().socket.requests()).toEqual([]);
    expect(t.stored().ways).toEqual([local]);
    t.registry.close();
  });
});

test("a saved file without ways, or with ways that make no sense, is read all the same", () => {
  const read = (extra: object) =>
    parseStore(JSON.stringify({ machines: [{ ...entry, ...extra }] }))?.machines[0];
  expect(read({})).toEqual(entry);
  expect(read({ ways: "home", lastWay: 4 })).toEqual(entry);
  expect(read({ ways: [{ address: "-oProxyCommand=x", port: 22 }, { address: "::1" }] })).toEqual(
    entry,
  );
  expect(read({ ways: [local], lastWay: tailnet })).toEqual({ ...entry, ways: [local] });
  expect(read({ ways: [local, tailnet], lastWay: tailnet })?.lastWay).toEqual(tailnet);
});

test("each way has a row that says which one is in use", async () => {
  const t = setup({ serverId: kiln, ways: [tailnet, local] }, async () => ({
    ...tailnet,
    isDirect: true,
  }));
  expect(t.summary().ways).toEqual([
    { kind: "named", name: entry.host },
    { kind: "tailnet", ...tailnet },
    { kind: "local", ...local },
  ]);
  await t.connects([tailnet, local]);
  expect(t.summary().ways).toEqual([
    { kind: "named", name: entry.host, ...tailnet, inUse: true },
    { kind: "local", ...local },
  ]);
  t.registry.close();
});

describe("a learned address that leads there", () => {
  test("is remembered as the first to try, until another way works", async () => {
    const t = setup({ serverId: kiln, ways: [local] });
    t.next.carrier = { way: local, server: kiln };
    t.registry.machines.disconnect(entry.id);
    t.registry.machines.connect(entry.id);
    t.last().socket.hello();
    await settle();
    expect(t.summary().state.state).toBe("connecting");
    await t.reply("directory.subscribe", t.isServer(kiln));
    expect(t.summary()).toMatchObject({
      state: { state: "connected" },
      ways: [{ kind: "named" }, { kind: "local", inUse: true }],
    });
    expect(t.stored().lastWay).toEqual(local);
    t.next.carrier = {};
    t.registry.machines.disconnect(entry.id);
    t.registry.machines.connect(entry.id);
    await t.connects(undefined);
    expect(t.stored()).not.toHaveProperty("lastWay");
    t.registry.close();
  });

  test("is dropped at once, without a word to the page, when another server answers", async () => {
    const t = setup({ serverId: kiln, ways: [local] });
    const refuse = vi.fn();
    t.next.carrier = { way: local, server: kiln, refuse };
    t.registry.machines.disconnect(entry.id);
    t.registry.machines.connect(entry.id);
    const states: string[] = [];
    t.registry.server.attachPage({ state: ({ state }) => states.push(state), event: () => {} });
    t.last().socket.hello();
    await settle();
    const before = t.attempts.length;
    await t.reply("directory.subscribe", t.isServer(oven));
    expect(refuse).toHaveBeenCalledOnce();
    expect(t.attempts).toHaveLength(before + 1);
    expect(states).toEqual([]);
    expect(t.stored()).toMatchObject({ serverId: kiln, ways: [local] });
    t.registry.close();
  });
});

describe("another network", () => {
  test("ends a connection over the local one soon when it does not answer", async () => {
    const t = setup({ host: local.address, serverId: kiln, ways: [tailnet] });
    await t.connects([tailnet, local]);
    t.join("10.9.9.7");
    await vi.advanceTimersByTimeAsync(100 + leftNetworkMs + 1);
    expect(t.attempts).toHaveLength(2);
    t.registry.close();
  });

  test("leaves one that answers as it is", async () => {
    const t = setup({ host: local.address, serverId: kiln, ways: [tailnet] });
    await t.connects([tailnet, local]);
    t.join("10.9.9.7");
    await vi.advanceTimersByTimeAsync(100);
    await t.reply("ping", {});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.attempts).toHaveLength(1);
    t.registry.close();
  });

  test("gives a connection over Tailscale the usual time, because it moves along", async () => {
    const t = setup({ host: tailnet.address, serverId: kiln, ways: [local] });
    await t.connects([tailnet, local]);
    t.join("10.9.9.7");
    await vi.advanceTimersByTimeAsync(2 * leftNetworkMs);
    expect(t.attempts).toHaveLength(1);
    t.registry.close();
  });

  test("begins an attempt again that did not get through yet", async () => {
    const t = setup({ serverId: kiln, ways: [local] });
    t.join("10.9.9.7");
    await vi.advanceTimersByTimeAsync(100);
    expect(t.attempts).toHaveLength(2);
    expect(t.attempts[0]!.socket.closed).toBe(true);
    t.registry.close();
  });

  test("opens all ways again after another computer answered at the host", async () => {
    const t = setup({ serverId: kiln, ways: [local] });
    await t.fails(changed);
    expect(t.summary().state).toMatchObject({ state: "needs-person" });
    t.join("192.168.1.9");
    await vi.advanceTimersByTimeAsync(100);
    expect(t.attempts.map(({ kind }) => kind)).toEqual(["background", "background"]);
    t.registry.close();
  });

  test("changes nothing for a connection with one way that waits for a person", async () => {
    const t = setup();
    await t.fails(changed);
    t.join("192.168.1.9");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.attempts).toHaveLength(1);
    t.registry.close();
  });
});

test("an app that does not know ways reads what this one saved", () => {
  const store = new MachineStore(folder);
  store.write({ machines: [{ ...entry, serverId: kiln, ways: [local], lastWay: local }] });
  const { machines } = JSON.parse(readFileSync(store.path, "utf8")) as { machines: MachineEntry[] };
  const { ways: _ways, lastWay: _lastWay, ...known } = machines[0]!;
  expect(known).toEqual({ ...entry, serverId: kiln });
  writeFileSync(store.path, JSON.stringify({ machines: [known] }));
  expect(store.read()).toEqual({ data: { machines: [known] }, problem: false });
});
