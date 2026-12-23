import {
  accessCommitment,
  accessRandom,
  otherComputersFeature,
  type AccessOpening,
  type AccessRequest,
} from "../packages/protocol/src/index";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { processesWith } from "../apps/desktop/src/ssh/test-support";
import { withoutSshd } from "../apps/server/src/phones/test-phones-sshd";
import {
  killStartedServers,
  removeIsolatedEnvironment,
  temporaryFolder,
} from "../apps/server/src/test-support";
import type { DesktopServer, ServerEventMessage, ServerState } from "../apps/web/src/desktop";
import type { Connecting } from "../apps/web/src/other-computers/asking";
import { until } from "./desktop-support";
import {
  startComputer,
  startDevice,
  type Computer,
  type Device,
  type DeviceOptions,
} from "./person-computers";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });

let root: string;
let removeRoot: () => Promise<void>;
let one: Computer;
let two: Computer;
let computers: Computer[];
let devices: Device[];

beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
  devices = [];
  computers = await Promise.all([startComputer(root, "Lathe"), startComputer(root, "Kiln")]);
  [one, two] = computers as [Computer, Computer];
});

afterEach(async () => {
  for (const device of devices) device.close();
  for (const computer of computers) computer.close();
  killStartedServers();
  await until(() => processesWith(root).length === 0, "every process of the test to end");
  await removeRoot();
});
afterAll(removeIsolatedEnvironment);

async function device(name: string, options: DeviceOptions) {
  const started = await startDevice(root, name, options);
  devices.push(started);
  return started;
}

/** Device A has access to both computers, and device B only to Lathe. */
async function twoDevices(more: { a?: Partial<DeviceOptions>; b?: Partial<DeviceOptions> } = {}) {
  const a = await device("Anvil", { knows: [one, two], ...more.a });
  const b = await device("Bellows", { knows: [one], ...more.b });
  await Promise.all([
    ...(more.a?.knows ?? [one, two]).map((computer) => a.connected(computer)),
    b.connected(one),
  ]);
  return { a, b };
}

async function listed(on: Device, computer: Computer) {
  await until(() => !!on.sees(computer), `${on.name} to see ${computer.name}`);
  return on.sees(computer)!;
}

const step = (connecting: Connecting, wanted: string) =>
  until(() => connecting.state().step === wanted, `the step ${wanted}`, 30_000);

async function numberOn(connecting: Connecting): Promise<string> {
  const read = () => {
    const state = connecting.state();
    return state.step === "asking" ? state.number : undefined;
  };
  await until(() => read() !== undefined, "the number", 30_000);
  return read()!;
}

async function cardOn(on: Device) {
  await until(() => on.others.answering.cards().length > 0, `a card on ${on.name}`);
  return on.others.answering.cards()[0]!;
}

async function ask(b: Device, computer = two) {
  const connecting = b.others.connect([await listed(b, computer)]);
  return { connecting, number: await numberOn(connecting) };
}

test.skipIf(withoutSshd)(
  "a device sees the other's computer, asks, is let in and connects with a pinned host key",
  async () => {
    const { a, b } = await twoDevices();
    const entry = await listed(b, two);
    expect(entry).toMatchObject({
      name: "Kiln",
      addresses: [{ address: "127.0.0.1", port: two.port }],
    });
    expect(a.others.others()).toEqual([]);
    expect(b.row(two)).toBeUndefined();

    const { connecting, number } = await ask(b);
    const card = await cardOn(a);
    expect(card).toMatchObject({ name: "Bellows", number, computers: ["Kiln"], step: "asked" });
    expect(number).toMatch(/^\d{6}$/);
    expect(two.keys()).not.toContain("whaleshark-phone-");
    expect(b.others.answering.cards()).toEqual([]);

    await a.others.answering.answer(card.id, true);
    await step(connecting, "ended");
    expect(connecting.state()).toMatchObject({ end: "connected", connected: ["Kiln"] });
    await b.connected(two);
    expect(a.others.answering.cards()).toEqual([]);
    expect(b.others.others()).toEqual([]);
    expect(two.keys()).toMatch(/^restrict,command=.* whaleshark-phone-[0-9a-f]{32}$/m);
    expect(one.keys()).not.toContain("whaleshark-phone-");
    expect((await two.client.call("phones.subscribe", {})).phones).toMatchObject([
      { name: "Bellows", connected: true },
    ]);

    const store = readFileSync(join(b.folder, "data/machines.json"), "utf8");
    expect(store).toContain(two.hostKey.split(" ")[1]!.trim());
    const key = join(b.folder, "data/ssh/id_ed25519");
    expect(statSync(key).mode & 0o777).toBe(0o600);
    expect(statSync(join(b.folder, "data/ssh")).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(b.folder, "known_hosts"), "utf8")).not.toContain(String(two.port));
    expect(existsSync(join(b.folder, ".ssh"))).toBe(false);

    const { id } = b.row(two)!;
    b.machines.remove(id);
    const again = b.others.connect([await listed(b, two)]);
    await step(again, "ended");
    expect(again.state()).toMatchObject({ end: "connected" });
    expect(a.others.answering.cards()).toEqual([]);
  },
);

test.skipIf(withoutSshd)(
  "a refused device gets no key, and has to be asked for again",
  async () => {
    const { a, b } = await twoDevices();
    const { connecting } = await ask(b);
    await a.others.answering.answer((await cardOn(a)).id, false);
    await step(connecting, "ended");
    expect(connecting.state()).toMatchObject({ end: "refused", connected: [], problems: [] });
    expect(two.keys()).not.toContain("whaleshark-phone-");
    expect(b.row(two)).toBeUndefined();
    expect(a.others.answering.cards()).toEqual([]);

    const again = await ask(b);
    expect((await cardOn(a)).number).toBe(again.number);
  },
);

test.skipIf(withoutSshd)("a request that nobody answers ends by itself", async () => {
  one.close();
  one = await startComputer(root, "Drill", 2000);
  computers.push(one);
  const { a, b } = await twoDevices();
  const { connecting } = await ask(b);
  await cardOn(a);
  await step(connecting, "ended");
  expect(connecting.state()).toMatchObject({ end: "expired" });
  await until(() => a.others.answering.cards().length === 0, "the card to go");
  expect(two.keys()).not.toContain("whaleshark-phone-");
});

test.skipIf(withoutSshd)("the card goes when the asking device goes away or gives up", async () => {
  const { a, b } = await twoDevices();
  const first = await ask(b);
  await cardOn(a);
  first.connecting.close();
  await until(() => a.others.answering.cards().length === 0, "the card to go");
  await ask(b);
  const { id } = await cardOn(a);
  b.close();
  devices = [a];
  await until(() => a.others.answering.cards().length === 0, "the card to go");
  await a.others.answering.answer(id, true);
  expect(two.keys()).not.toContain("whaleshark-phone-");
});

test.skipIf(withoutSshd)(
  "a device that is not connected there shows nothing until it is",
  async () => {
    const { a, b } = await twoDevices();
    const entry = await listed(b, two);
    const { id } = a.row(two)!;
    a.machines.disconnect(id);
    const connecting = b.others.connect([entry]);
    await step(connecting, "asking");
    await one.client.call("ping", {});
    expect(connecting.state()).not.toHaveProperty("number");
    expect(a.others.answering.cards()).toEqual([]);
    a.machines.connect(id);
    const card = await cardOn(a);
    expect(card.number).toBe(await numberOn(connecting));
  },
);

test.skipIf(withoutSshd)("every device connected there shows the same number", async () => {
  const { a, b } = await twoDevices();
  const c = await device("Crucible", { knows: [one, two] });
  await Promise.all([c.connected(one), c.connected(two)]);
  const { connecting, number } = await ask(b);
  const [first, second] = await Promise.all([cardOn(a), cardOn(c)]);
  expect([first.number, second.number]).toEqual([number, number]);
  const late = await device("Dolly", { knows: [one, two] });
  expect((await cardOn(late)).number).toBe(number);
  await c.others.answering.answer(second.id, true);
  await step(connecting, "ended");
  expect(connecting.state()).toMatchObject({ end: "connected" });
  await until(
    () => [a, late].every((other) => other.others.answering.cards().length === 0),
    "the other cards to go",
  );
});

/** A server in between that puts a key of its own in place of the asking device's. */
function swappingKeys(server: DesktopServer): DesktopServer {
  const own = new Map<string, AccessOpening>();
  const random = accessRandom();
  const swapped = async (request: AccessRequest): Promise<AccessRequest> => {
    const kept = own.get(request.request);
    const guess: AccessOpening = kept ?? {
      random,
      key: accessRandom(),
      name: "Bellows",
      computers: await Promise.all(
        request.computers.map(async (id) => ({
          id,
          hostKeys: [{ type: "ssh-ed25519", encoded: two.hostKey.split(" ")[1]!.trim() }],
        })),
      ),
    };
    own.set(request.request, guess);
    return {
      ...request,
      commitment: await accessCommitment(guess),
      ...(request.opened && { opened: { value: request.opened.value, opening: guess } }),
    };
  };
  return {
    ...server,
    onEvent: (listener) =>
      server.onEvent((event: ServerEventMessage) => {
        if (event.kind === "invalid" || event.name !== "access.changed") return listener(event);
        void Promise.all(event.data.requests.map(swapped)).then((requests) =>
          listener({ ...event, data: { requests } }),
        );
      }),
  };
}

test.skipIf(withoutSshd)(
  "the numbers differ when the server in between swaps the key",
  async () => {
    const { a, b } = await twoDevices({
      a: { between: (server, machine) => (machine.endsWith("1") ? swappingKeys(server) : server) },
    });
    const { connecting, number } = await ask(b);
    const card = await cardOn(a);
    expect(card).toMatchObject({ name: "Bellows", computers: ["Kiln"] });
    expect(card.number).not.toBe(number);
    await a.others.answering.answer(card.id, false);
    await step(connecting, "ended");
    expect(connecting.state()).toMatchObject({ end: "refused" });
  },
);

test.skipIf(withoutSshd)(
  "another host key at the address is said, and nothing connects",
  async () => {
    const { a, b } = await twoDevices();
    const entry = await listed(b, two);
    a.close();
    devices = [b];
    await two.takeOver();
    const connecting = b.others.connect([entry]);
    await step(connecting, "ended");
    expect(connecting.state()).toMatchObject({
      end: "problems",
      problems: [{ name: "Kiln", problem: "other-key" }],
    });
    expect(b.row(two)).toBeUndefined();
  },
);

test.skipIf(withoutSshd)(
  "a joined computer whose host key changes is not connected to",
  async () => {
    const { a, b } = await twoDevices();
    const { connecting } = await ask(b);
    await a.others.answering.answer((await cardOn(a)).id, true);
    await step(connecting, "ended");
    await b.connected(two);
    await two.takeOver();
    const { id } = b.row(two)!;
    b.machines.disconnect(id);
    b.machines.connect(id);
    await until(() => b.row(two)?.state.state === "needs-person", "the changed key to be noticed");
    expect(b.row(two)?.state).toMatchObject({
      reason: "host-key-changed",
      message: expect.stringContaining("Another computer than Kiln answered"),
    });
  },
);

/** The server in between is one from before there was a list. */
function older(server: DesktopServer): DesktopServer {
  const without = (state: ServerState): ServerState =>
    state.state === "connected"
      ? { ...state, features: state.features.filter((one) => one !== otherComputersFeature) }
      : state;
  return {
    ...server,
    getState: async () => without(await server.getState()),
    onStateChange: (listener) => server.onStateChange((state) => listener(without(state))),
  };
}

test.skipIf(withoutSshd)(
  "the list passes an older server, and asking says that it is old",
  async () => {
    const between = (server: DesktopServer, machine: string) =>
      machine.endsWith("1") ? older(server) : server;
    const { b } = await twoDevices({ a: { between }, b: { between } });
    const connecting = b.others.connect([await listed(b, two)]);
    await step(connecting, "ended");
    expect(connecting.state()).toMatchObject({ end: "old-servers", waiting: ["Kiln"] });
  },
);

test.skipIf(withoutSshd)(
  "several are asked for with one number, and what was not done has a name",
  async () => {
    const three = await startComputer(root, "Press");
    computers.push(three);
    const { a, b } = await twoDevices();
    const c = await device("Crucible", { knows: [one, three] });
    await c.connected(three);
    const wanted = [await listed(b, two), await listed(b, three)];
    c.close();
    devices = [a, b];
    const connecting = b.others.connect(wanted);
    const number = await numberOn(connecting);
    const card = await cardOn(a);
    expect(card).toMatchObject({ number, computers: ["Kiln"] });
    await a.others.answering.answer(card.id, true);
    await step(connecting, "ended");
    expect(connecting.state()).toMatchObject({
      end: "problems",
      connected: ["Kiln"],
      problems: [{ name: "Press", problem: "not-connected" }],
    });
    await b.connected(two);
  },
);

test.skipIf(withoutSshd)(
  "hiding is for one device and forgetting for all, until someone connects anew",
  async () => {
    const { a, b } = await twoDevices();
    const { id } = await listed(b, two);
    b.others.hide(id);
    expect(b.sees(two)).toBeUndefined();
    a.machines.remove(a.row(two)!.id);
    await until(() => !!a.sees(two), "the removed computer to be on the list");
    a.others.forget(id);
    await until(
      () => b.kept.get(`computer.${id}`)?.value === null,
      "the other device to forget it",
    );
    expect(a.others.others()).toEqual([]);
    const saved = a.machines.save({
      host: "127.0.0.1",
      port: two.port,
      user: a.row(one)!.user,
      connectAtStart: true,
    });
    if (!saved.ok) throw new Error(saved.message);
    a.others.connectedByHand(saved.id);
    await until(() => !!b.kept.get(`computer.${id}`)?.value, "the computer to be back");
  },
);
