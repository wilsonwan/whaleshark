import { once } from "node:events";
import { ConnectionPool } from "../connections.ts";
import { BuiltInSsh, serverSsh } from "./built-in-ssh.ts";
import { phoneAttach } from "./ssh-command.ts";
import { appendFileSync, chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  androidAppName,
  byeReason,
  ClientConnection,
  deviceChange,
  maxPhones,
  pairingLifetimeMs,
  phoneSignOutFeature,
  phoneSshPort,
} from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { temporaryFolder } from "../test-support.ts";
import { setupConnection, setupHandlers } from "../test-connection.ts";
import {
  computerLineText,
  encodedKey,
  publicKeyOf,
  instanceOf,
  pairLineText,
  phoneLineText,
} from "./key-lines.ts";
import { phoneNumber } from "./code.ts";
import { phoneName } from "./phone-name.ts";
import {
  connectDevice,
  deviceKey,
  execute,
  memorySsh,
  fakeSsh,
  hostKey,
  phoneKey,
  PhonesWorld,
  TestPeer,
} from "./test-phones.ts";

let root: string;
let remove: () => Promise<void>;
let world: PhonesWorld;
let app: TestPeer;
let phone: TestPeer;

const mine = "# mine\nssh-rsa AAAA me";

beforeEach(async () => {
  ({ path: root, remove } = await temporaryFolder());
  world = new PhonesWorld(root);
  world.write(mine);
  app = new TestPeer();
  phone = new TestPeer();
});

afterEach(() => remove());

const ask = (name = "Pixel", byte = 2, from = phone, pairing = world.onceId()) =>
  world.phones.ask({ pairing, key: phoneKey(byte), name }, from);

test("a phone asks, a person lets it in, and it connects", async () => {
  const code = await world.code(app);
  expect(code).toMatchObject({ name: "studio", user: "sam", expiresInMs: pairingLifetimeMs });
  const [before, once] = world.keys().split(/\n(?=restrict)/);
  expect(before).toBe(mine);
  expect(once).toMatch(
    /^restrict,expiry-time="20300101000000Z",command="sh -c 'exec \/p\/node \/p\/main\.js pair [0-9a-f]{32}'" ssh-ed25519 \S+ whaleshark-pair-/,
  );
  const publicKey = Buffer.from(/ssh-ed25519 (\S+)/.exec(once!)![1]!, "base64").subarray(-32);

  expect(ask()).toEqual({ state: "waiting" });
  expect(world.keys()).toBe(mine);
  expect(app.changes).toEqual([
    { state: "asked", name: "Pixel", number: phoneNumber(publicKey, Buffer.alloc(32, 2)) },
  ]);
  expect(phone.answers).toEqual([]);

  world.phones.answer({ pairing: code.pairing, letIn: true }, app);
  expect(phone.answers).toEqual(["let-in"]);
  expect(world.keys()).toContain(encodedKey(Buffer.alloc(32, 2)));
  const [entry] = world.phones.list().phones;
  expect(entry).toMatchObject({
    name: "Pixel",
    addedAt: world.clock.time,
    lastConnectedAt: null,
    connected: false,
  });

  world.phones.disconnected(phone.transfers);
  world.clock.advance(1000);
  const ended = world.phones.connected(entry!.id, () => {})!;
  expect(app.changes.slice(1)).toEqual([
    { state: "let-in", name: "Pixel" },
    { state: "connected", name: "Pixel" },
  ]);
  expect(world.phones.list().phones[0]).toMatchObject({
    lastConnectedAt: world.clock.time,
    connected: true,
  });
  world.clock.advance(5000);
  ended();
  expect(world.phones.list().phones[0]).toMatchObject({
    lastConnectedAt: world.clock.time,
    connected: false,
  });
  expect(world.clock.pending).toBe(0);
});

test("a refused phone gets no key", async () => {
  const { pairing } = await world.code(app);
  ask();
  world.phones.answer({ pairing, letIn: false }, app);
  expect(phone.answers).toEqual(["refused"]);
  expect(world.keys()).toBe(mine);
  expect(world.phones.list().phones).toEqual([]);
  expect(() => world.phones.answer({ pairing, letIn: true }, app)).toThrow(/no longer waiting/);
  expect(world.keys()).toBe(mine);
});

test("only the connection that made the code answers and closes it", async () => {
  const { pairing } = await world.code(app);
  const other = new TestPeer();
  ask();
  expect(() => world.phones.answer({ pairing, letIn: true }, other)).toThrow(/no longer waiting/);
  world.phones.cancel({ pairing }, other);
  expect(phone.answers).toEqual([]);
  expect(other.changes).toEqual([]);
  world.phones.answer({ pairing, letIn: true }, app);
  expect(phone.answers).toEqual(["let-in"]);
});

test("a code lets one phone ask, and a second one is told that it is used", async () => {
  await world.code(app);
  const id = world.onceId();
  ask();
  const second = new TestPeer();
  expect(ask("Other", 3, second, id)).toEqual({ state: "used" });
  expect(app.changes).toHaveLength(1);
  world.phones.disconnected(second.transfers);
  expect(app.changes).toHaveLength(1);
});

test("a code stops working after five minutes", async () => {
  await world.code(app);
  const id = world.onceId();
  world.clock.advance(pairingLifetimeMs - 1);
  expect(world.keys()).toContain("whaleshark-pair");
  world.clock.advance(1);
  expect(world.keys()).toBe(mine);
  expect(app.changes).toEqual([{ state: "expired" }]);
  expect(ask("Pixel", 2, phone, id)).toEqual({ state: "used" });
});

test("a code is over at its end when the computer slept past it", async () => {
  await world.code(app);
  world.clock.jump(pairingLifetimeMs);
  expect(ask()).toEqual({ state: "used" });
  expect(app.changes).toEqual([{ state: "expired" }]);
  expect(world.keys()).toBe(mine);
});

test("a phone does not wait for ever for an answer", async () => {
  await world.code(app);
  ask();
  world.clock.advance(pairingLifetimeMs);
  expect(phone.answers).toEqual(["expired"]);
  expect(app.changes.at(-1)).toEqual({ state: "expired" });
});

test("closing the dialog and losing the app both end the code", async () => {
  const { pairing } = await world.code(app);
  world.phones.cancel({ pairing }, app);
  expect(world.keys()).toBe(mine);

  await world.code(app);
  world.phones.disconnected(app.transfers);
  expect(world.keys()).toBe(mine);

  await world.code(app);
  ask();
  world.phones.disconnected(app.transfers);
  expect(phone.answers).toEqual(["closed"]);
  expect(world.clock.pending).toBe(0);
});

test("a new code replaces the one the same dialog had open", async () => {
  await world.code(app);
  const first = world.onceId();
  await world.code(app);
  expect(world.keys().match(/whaleshark-pair/g)).toHaveLength(1);
  expect(world.onceId()).not.toBe(first);
  await world.code(new TestPeer());
  expect(world.keys().match(/whaleshark-pair/g)).toHaveLength(2);
});

test("the dialog is told when the phone leaves before an answer", async () => {
  const { pairing } = await world.code(app);
  ask();
  world.phones.disconnected(phone.transfers);
  expect(app.changes.at(-1)).toEqual({ state: "left" });
  expect(() => world.phones.answer({ pairing, letIn: true }, app)).toThrow(/no longer waiting/);
  expect(world.keys()).toBe(mine);
});

test("a dialog that closes while the code is made leaves no line behind", async () => {
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => (started = resolve));
  world.restart({
    ssh: fakeSsh({
      accepts: (_server, _keys, _user, _line, signal) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => resolve("unknown"));
          started();
        }),
    }),
  });
  const made = world.phones.pair({}, app);
  await waiting;
  expect(world.keys()).toContain("whaleshark-pair");
  world.phones.disconnected(app.transfers);
  await expect(made).rejects.toThrow();
  expect(world.keys()).toBe(mine);
});

test("a server that starts again removes the codes the last one left, and keeps phones", async () => {
  await world.letIn(2, "Pixel");
  await world.code(app);
  const id = world.onceId();
  world.restart();
  expect(world.keys()).not.toContain("whaleshark-pair");
  expect(ask("Pixel", 2, phone, id)).toEqual({ state: "used" });
  expect(world.phones.list().phones).toMatchObject([{ name: "Pixel" }]);
});

test("a server that stops tells the phone and removes the code", async () => {
  await world.code(app);
  ask();
  await world.code(new TestPeer());
  world.phones.stop();
  expect(phone.answers).toEqual(["closed"]);
  expect(world.keys()).toBe(mine);
});

test("a phone the computer already lets in ends the code without a question", async () => {
  await world.code(app);
  const key = Buffer.from(/ssh-ed25519 (\S+)/.exec(world.keys())![1]!, "base64").subarray(-32);
  world.phones.arrived({ oneTimeKey: phoneKey(9) });
  expect(app.changes).toEqual([]);
  world.phones.arrived({ oneTimeKey: key.toString("base64") });
  expect(app.changes).toEqual([{ state: "already" }]);
  expect(world.keys()).toBe(mine);
});

test("letting the same phone in again replaces its line", async () => {
  const first = await world.letIn(2, "Old name");
  const second = await world.letIn(2, "New name");
  expect(second.id).not.toBe(first.id);
  expect(world.phones.list().phones).toMatchObject([{ id: second.id, name: "New name" }]);
  expect(world.phones.connected(first.id, () => {})).toBeUndefined();
});

test("Remove takes the key away and ends every open connection of that phone", async () => {
  const pixel = await world.letIn(2, "Pixel");
  const other = await world.letIn(3, "Other");
  const cut: string[] = [];
  const lists: string[][] = [];
  world.phones.follow((phones) => lists.push(phones.map(({ name }) => name)));
  for (const name of ["one", "two"]) world.phones.connected(pixel.id, () => void cut.push(name));
  world.phones.connected(other.id, () => void cut.push("other"));
  expect(await world.phones.remove({ id: pixel.id })).toEqual({ keyElsewhere: false });
  expect(cut).toEqual(["one", "two"]);
  expect(world.keys()).not.toContain(pixel.id);
  expect(world.keys()).toContain(other.id);
  expect(world.keys().startsWith(mine)).toBe(true);
  expect(lists.at(-1)).toEqual(["Other"]);
  expect(world.phones.connected(pixel.id, () => {})).toBeUndefined();
});

test("Remove says when the person also added the phone's key by hand", async () => {
  const { id } = await world.letIn(2, "Pixel");
  appendFileSync(world.keysPath, `\nssh-ed25519 ${encodedKey(Buffer.alloc(32, 2))} by hand`);
  expect(await world.phones.remove({ id })).toEqual({ keyElsewhere: true });
  expect(world.keys()).toContain("by hand");
});

function phoneConnections() {
  const handlers = setupHandlers({
    home: world.home,
    dataDir: join(root, "data"),
    phones: {
      home: world.home,
      program: () => ({ node: "/p/node", entry: "/p/main.js", dataDir: undefined }),
      ssh: fakeSsh(),
      user: "sam",
    },
  });
  return (id?: string, features = ["phones", phoneSignOutFeature]) => {
    const peer = setupConnection({ handlers });
    if (id) {
      peer.connection.phone = id;
      expect(
        handlers.phoneConnected!(
          id,
          () => peer.connection.pairingEnded(),
          () => peer.connection.closed(),
        ),
      ).toBeDefined();
    }
    peer.hello(features);
    peer.request(1, "phones.subscribe", {});
    return peer;
  };
}

test("lists and changes identify each subscriber and only the authenticated pairing stays", async () => {
  const first = await world.letIn(2, "Same");
  const second = await world.letIn(3, "Same");
  const connect = phoneConnections();
  const a = connect(first.id);
  const b = connect(second.id);
  const older = connect(second.id, ["phones"]);
  const local = connect();
  a.request(2, "phones.introduce", { key: phoneKey(3), name: "Same" });
  local.request(2, "phones.letIn", { key: phoneKey(4), name: "New" });
  await local.reply(2);
  for (const [peer, id] of [
    [a, first.id],
    [b, second.id],
    [older, second.id],
    [local, null],
  ] as const) {
    expect(await peer.reply(1)).toMatchObject({ result: { currentId: id } });
    expect(
      peer.sent.findLast((m) => m.type === "event" && m.name === "phones.changed"),
    ).toMatchObject({ data: { currentId: id, phones: [{}, {}, { name: "New" }] } });
  }
  a.request(3, "phones.remove", { id: first.id });
  expect((await a.reply(3)).error?.message).toMatch(/current pairing/);
  a.request(4, "phones.signOutOthers", { currentId: second.id });
  expect((await a.reply(4)).error).toBeDefined();
  expect(world.phones.list().phones).toHaveLength(3);
  a.request(5, "phones.signOutOthers", {});
  b.request(2, "phones.letIn", { key: phoneKey(3), name: "Same" });
  expect(await a.reply(5)).toMatchObject({
    result: { removed: 2, keyElsewhere: false, keptByHub: 0 },
  });
  expect(b.sent.at(-1)).toMatchObject({ type: "bye", reason: "pairing_ended" });
  expect(b.closes()).toBe(1);
  expect(older.destroys()).toBe(1);
  expect(world.phones.list().phones.map(({ id }) => id)).toEqual([first.id]);
  for (const peer of [local, a]) {
    peer.request(6, "ping", {});
    expect((await peer.reply(6)).error).toBeUndefined();
    peer.connection.closed();
  }
});

test("a computer connected by hand stays connected but its introduction cannot exempt a managed key", async () => {
  const paired = await world.letIn(2, "Desk");
  const connect = phoneConnections();
  const remote = connect(paired.id);
  const byHand = connect();
  const introduction = { name: "Desk", device: "computer", key: phoneKey(2) };
  byHand.request(2, "phones.introduce", introduction);
  await byHand.reply(2);
  expect(await byHand.reply(1)).toMatchObject({ result: { currentId: null } });
  byHand.request(3, "phones.signOutOthers", {});
  expect(await byHand.reply(3)).toMatchObject({
    result: { removed: 1, keyElsewhere: false, keptByHub: 0 },
  });
  expect(remote.closes()).toBe(1);
  byHand.request(4, "phones.subscribe", {});
  expect(await byHand.reply(4)).toMatchObject({
    result: { currentId: null, phones: [], byHand: [introduction] },
  });
  byHand.connection.closed();
});

test("sign out keeps all connections of a replaced caller and ends all others, including replaced connections", async () => {
  const cut: string[] = [];
  const open = async (byte: number, name: string) => {
    const { id } = await world.letIn(byte, name);
    world.phones.connected(id, () => void cut.push(name));
    return id;
  };
  const caller = await open(2, "Original");
  world.phones.greeted(caller, "desktop");
  const replacement = await open(2, "New");
  await open(3, "Other");
  const other = await open(3, "Replaced");
  world.phones.connected(other, () => void cut.push("Again"));
  await open(4, "Second");
  expect(world.phones.currentId(caller, world.phones.list().phones)).toBe(replacement);
  await expect(world.phones.remove({ id: replacement }, { phone: caller })).rejects.toThrow(
    /current pairing/,
  );
  const call = { phone: caller };
  expect(await world.phones.signOutOthers(call)).toEqual({
    removed: 2,
    keptByHub: 0,
    keyElsewhere: false,
  });
  expect(cut.sort()).toEqual(["Again", "Other", "Replaced", "Second"]);
  expect(world.phones.list().phones).toMatchObject([
    { id: replacement, connected: true, device: "computer" },
  ]);
  expect(world.phones.connected(other, () => {})).toBeUndefined();
  expect(await world.phones.signOutOthers(call)).toMatchObject({ removed: 0 });
  expect((await world.letIn(3, "Back")).id).not.toBe(other);
});

test("only this server's one-time keys expire and the keys between computers stay intact", async () => {
  const instance = instanceOf(join(root, "data"));
  const id = "f".repeat(32);
  const untouched = [
    ...(["link", "hub"] as const).map((kind) =>
      computerLineText({
        instance,
        kind,
        id,
        command: `run ${kind}-take ${id}`,
        publicKey: Buffer.alloc(32, 3),
      }),
    ),
    pairLineText({
      instance: instanceOf(join(root, "another")),
      id,
      command: `run pair ${id}`,
      publicKey: Buffer.alloc(32, 4),
      expires: "20300101000000Z",
    }),
  ].join("\n");
  await world.letIn(2, "Other");
  appendFileSync(world.keysPath, "\n" + untouched);
  await world.code(app);
  expect(await world.phones.signOutOthers({})).toEqual({
    removed: 1,
    keyElsewhere: false,
    keptByHub: 0,
  });
  expect(world.keys()).toBe(mine + "\n" + untouched);
  expect(app.changes).toEqual([{ state: "expired" }]);
});

test("a local caller leaves handwritten entries and hub grants alone and reports both", async () => {
  const hub = await world.letIn(2, "Shared");
  const direct = await world.letIn(3, "Shared");
  const hand = `ssh-ed25519 ${encodedKey(Buffer.alloc(32, 3))} hand`;
  appendFileSync(world.keysPath, "\n" + hand);
  world.phones.grantedByHub = () =>
    new Map([
      [phoneKey(2), "phone"],
      [phoneKey(9), "computer"],
    ] as const);
  const cut: string[] = [];
  world.phones.connected(hub.id, () => void cut.push("hub"));
  world.phones.connected(direct.id, () => void cut.push("direct"));
  await expect(world.phones.remove({ id: hub.id }, {})).rejects.toThrow(/hub/);
  expect(await world.phones.signOutOthers({})).toEqual({
    removed: 1,
    keyElsewhere: true,
    keptByHub: 1,
  });
  expect(world.keys()).toContain(hand);
  expect(world.keys()).toContain(mine);
  expect(cut).toEqual(["direct"]);
  expect(world.phones.list().phones).toMatchObject([{ id: hub.id, byHub: true, connected: true }]);
  expect(await world.phones.signOutOthers({ phone: hub.id })).toMatchObject({ keptByHub: 0 });
});

test("sign out expires codes and waiting approvals, including a phone let in but still connecting", async () => {
  const accepted = new TestPeer();
  const previous = await world.code(accepted);
  ask("Connecting", 5, new TestPeer());
  world.phones.answer({ pairing: previous.pairing, letIn: true }, accepted);
  const { pairing } = await world.code(app);
  ask();
  const unused = new TestPeer();
  await world.code(unused);
  const id = world.onceId();
  expect(await world.phones.signOutOthers({})).toMatchObject({ removed: 1 });
  expect(world.keys()).toBe(mine);
  for (const peer of [app, unused, accepted])
    expect(peer.changes.at(-1)).toEqual({ state: "expired" });
  expect(phone.answers).toEqual(["expired"]);
  expect(world.clock.pending).toBe(0);
  expect(ask("Late", 6, new TestPeer(), id)).toEqual({ state: "used" });
  expect(() => world.phones.answer({ pairing, letIn: true }, app)).toThrow(/no longer waiting/);
  expect(world.phones.list().phones).toHaveLength(0);
});

test.each(["expiry", "accepts"] as const)(
  "late completion during %s cannot restore a signed-out code",
  async (stage) => {
    let ready!: () => void;
    let finish!: () => void;
    const started = new Promise<void>((resolve) => (ready = resolve));
    const pause = new Promise<void>((resolve) => (finish = resolve));
    const wait = async () => {
      ready();
      await pause;
    };
    world.restart({
      ssh: fakeSsh(
        stage === "expiry"
          ? {
              expiry: async () => {
                await wait();
                return "20300101000000Z";
              },
            }
          : {
              accepts: async () => {
                await wait();
                return "accepted";
              },
            },
      ),
    });
    const made = world.phones.pair({}, app);
    await started;
    expect(await world.phones.signOutOthers({})).toMatchObject({ removed: 0 });
    finish();
    await expect(made).rejects.toThrow(/closed/);
    expect(app.changes).toEqual([{ state: "expired" }]);
    expect(world.keys()).toBe(mine);
    expect(world.clock.pending).toBe(0);
  },
);

test("unknown callers and failed key updates leave pairings and codes intact", async () => {
  const caller = await world.letIn(2, "Here");
  const other = await world.letIn(3, "Elsewhere");
  const cut: string[] = [];
  world.phones.connected(caller.id, () => void cut.push(caller.id));
  world.phones.connected(other.id, () => void cut.push(other.id));
  await world.code(app);
  const before = world.keys();
  await expect(world.phones.signOutOthers({ phone: "a".repeat(32) })).rejects.toThrow(/identify/);
  expect(world.keys()).toBe(before);
  world.write(before.replace(encodedKey(Buffer.alloc(32, 2)), encodedKey(Buffer.alloc(32, 4))));
  await expect(world.phones.signOutOthers({ phone: caller.id })).rejects.toThrow(/identify/);
  world.write(before);
  chmodSync(world.keysPath, 0o400);
  await expect(world.phones.signOutOthers({ phone: caller.id })).rejects.toThrow(/read-only/);
  expect(world.keys()).toBe(before);
  expect(cut).toEqual([]);
  expect(app.changes).toEqual([]);
  chmodSync(world.keysPath, 0o600);
  expect(ask()).toEqual({ state: "waiting" });
});

test("sign out rechecks the caller and counts on competing edits", async () => {
  const caller = await world.letIn(2, "Current");
  await world.letIn(3, "Other");
  const extra = phoneLineText("a".repeat(32), Buffer.alloc(32, 4));
  let edited = false;
  world.restart({
    keysStep: (step) => {
      if (step === "before" && !edited) {
        edited = true;
        appendFileSync(world.keysPath, "\n" + extra);
      }
    },
  });
  expect(await world.phones.signOutOthers({ phone: caller.id })).toMatchObject({ removed: 2 });
  expect(world.phones.list().phones).toMatchObject([{ id: caller.id }]);
});

test("sign out withdraws requests first and waits for every transport to finish closing", async () => {
  const { id } = await world.letIn(2, "On two connections");
  let closing!: () => void;
  let fail!: () => void;
  const started = new Promise<void>((resolve) => (closing = resolve));
  const gate = new Promise<void>((resolve) => (fail = resolve));
  const order: string[] = [];
  let stalled = true;
  world.phones.connected(
    id,
    async () => {
      order.push("first");
      if (stalled) {
        closing();
        await gate;
        throw new Error("socket did not close");
      }
    },
    () => order.push("withdrawn"),
  );
  world.phones.connected(id, () => void order.push("second"));
  const done = world.phones.signOutOthers({}).finally(() => order.push("finished"));
  expect(order).toEqual(["withdrawn"]);
  expect(world.phones.connected(id, () => {})).toBeUndefined();
  await started;
  expect(order).toEqual(["withdrawn", "first", "second"]);
  fail();
  await expect(done).rejects.toThrow(/some connections may still be open/);
  stalled = false;
  expect(await world.phones.signOutOthers({})).toMatchObject({ removed: 0 });
  expect(order).toEqual(["withdrawn", "first", "second", "finished", "withdrawn", "first"]);
});

test("a failed disconnect does not prevent other cuts and can be retried after the key is gone", async () => {
  const first = await world.letIn(2, "First");
  const second = await world.letIn(3, "Second");
  appendFileSync(world.keysPath, `\nssh-ed25519 ${encodedKey(Buffer.alloc(32, 2))} mine`);
  const cut: string[] = [];
  world.phones.connected(first.id, () => {
    cut.push(first.id);
    if (cut.length === 1) throw new Error("Cannot disconnect");
  });
  world.phones.connected(second.id, () => void cut.push(second.id));
  await expect(world.phones.signOutOthers({})).rejects.toThrow(/still be open/);
  expect(world.phones.list().phones).toEqual([]);
  expect(cut).toEqual([first.id, second.id]);
  expect(await world.phones.signOutOthers({})).toEqual({
    removed: 0,
    keyElsewhere: true,
    keptByHub: 0,
  });
  expect(cut).toEqual([first.id, second.id, first.id]);
});

test("Remove that cannot write says so and does not claim that the phone is gone", async () => {
  const { id } = await world.letIn(2, "Pixel");
  let cut = false;
  world.phones.connected(id, () => {
    cut = true;
  });
  chmodSync(world.keysPath, 0o400);
  await expect(world.phones.remove({ id })).rejects.toThrow(/read-only.*by hand/);
  expect(cut).toBe(false);
  expect(world.phones.list().phones).toHaveLength(1);
});

test("a phone whose key cannot be written is told, and so is the dialog", async () => {
  const { pairing } = await world.code(app);
  ask();
  chmodSync(world.keysPath, 0o400);
  world.phones.answer({ pairing, letIn: true }, app);
  expect(phone.answers).toEqual(["failed"]);
  expect(app.changes.at(-1)).toMatchObject({
    state: "failed",
    message: expect.stringMatching(/read-only/),
  });
  expect(world.keys()).toBe(mine);
});

test("a phone taken out of the file by hand leaves the list, and one without notes stays", async () => {
  await world.letIn(2, "Pixel");
  writeFileSync(join(root, "data/phones.json"), "{broken");
  world.restart();
  expect(world.logs.at(-1)).toMatch(/could not be read/);
  expect(world.phones.list().phones).toMatchObject([
    { name: "Phone", addedAt: null, lastConnectedAt: null },
  ]);
  world.write(mine);
  expect(world.phones.list().phones).toEqual([]);
});

test("a phone that let itself in gets its date when it first connects, and its name once it tells it", async () => {
  const id = "ab".repeat(16);
  world.write(`${mine}\n${phoneLineText(id, Buffer.alloc(32, 7))}\n`);
  const lines = world.keys();
  const changes: string[][] = [];
  world.phones.follow((phones) => changes.push(phones.map(({ name }) => name)));
  const entry = () => world.phones.list().phones[0];
  expect(entry()).toMatchObject({ name: "Phone", addedAt: null });

  const addedAt = world.clock.time;
  const ended = world.phones.connected(id, () => {})!;
  world.phones.introduce({ name: " \u202e\n" }, { phone: id });
  expect(entry()).toMatchObject({ name: "Phone", addedAt });
  world.phones.introduce({ name: 'Pixel"\r\nssh-rsa EVIL' }, { phone: id });
  expect(changes).toEqual([["Phone"], ['Pixel" ssh-rsa EVIL']]);
  world.phones.introduce({ name: "Other" }, { phone: id });
  world.clock.advance(5000);
  ended();
  world.restart();
  expect(entry()).toMatchObject({
    name: 'Pixel" ssh-rsa EVIL',
    addedAt,
    lastConnectedAt: addedAt + 5000,
  });
  expect(world.keys()).toBe(lines);
});

test("a name does not replace the one a person let in, or come from what is no phone", async () => {
  const { id } = await world.letIn(2, "Pixel");
  world.phones.connected(id, () => {});
  world.phones.introduce({ name: "Other" }, { phone: id });
  world.phones.introduce({ name: "Other" }, {});
  world.phones.introduce({ name: "Other" }, { phone: "cd".repeat(16) });
  expect(world.phones.list().phones).toMatchObject([{ name: "Pixel" }]);
});

test("the list has the key of each line, and the kind of app that connected with it", async () => {
  const { id, key, device } = await world.letIn(2, "Pixel");
  expect(key).toBe(phoneKey(2));
  expect(device).toBeUndefined();
  world.phones.connected(id, () => {});
  world.phones.greeted(id, androidAppName);
  world.restart();
  expect(world.phones.list().phones).toMatchObject([{ device: "phone" }]);
  world.phones.greeted(id, "whaleshark-desktop");
  expect(world.phones.list().phones).toMatchObject([{ device: "computer" }]);
});

test("there is a limit to the phones a computer lets in", async () => {
  for (let byte = 1; byte <= maxPhones; byte++) await world.letIn(byte, `Phone ${byte}`);
  const { pairing } = await world.code(app);
  ask("One more", 100);
  world.phones.answer({ pairing, letIn: true }, app);
  expect(app.changes.at(-1)).toMatchObject({
    state: "failed",
    message: expect.stringMatching(/Remove one first/),
  });
  await world.letIn(maxPhones, "Again");
  expect(world.phones.list().phones).toHaveLength(maxPhones);
});

test("a hostile name never reaches authorized_keys and shows as one short line", async () => {
  const { pairing } = await world.code(app);
  ask(`Pixel" ssh-rsa EVIL\r\ncommand="sh" ssh-ed25519 AAAA\u202e\u0000\u001b[31m`);
  world.phones.answer({ pairing, letIn: true }, app);
  expect(world.keys()).not.toMatch(/EVIL|Pixel/);
  expect(world.keys().split("\n")).toHaveLength(3);
  const { name } = world.phones.list().phones[0]!;
  expect(name).toMatch(/^Pixel" ssh-rsa EVIL command="sh"/);
  expect(name).not.toMatch(/[\p{Cc}\p{Cf}]/u);
});

test.each([
  ["", "Phone"],
  [" \n\t ", "Phone"],
  ["\u200b\u2060\u00ad", "Phone"],
  ["  a \n b  ", "a b"],
  ["\u202eevil\u2066", "evil"],
  ["\u{1f433} Pixel", "\u{1f433} Pixel"],
  ["\ud800x", "x"],
])("cleans the phone's name %j", (given, shown) => {
  expect(phoneName(given)).toBe(shown);
});

test("a long name is cut between characters", () => {
  expect(phoneName("\u{1f433}".repeat(100))).toBe("\u{1f433}".repeat(64));
});

test("nothing about the private half reaches the log or the disk", async () => {
  const { text } = await world.code(app);
  const seed = /^once (\S+)$/m.exec(text)![1]!;
  const forms = [seed, Buffer.from(seed, "base64").toString("hex")];
  const written = world.keys() + world.logs.join("\n");
  for (const form of forms) expect(written).not.toContain(form);
  ask();
  world.phones.answer({ pairing: 1, letIn: true }, app);
  const notes = readFileSync(join(root, "data/phones.json"), "utf8");
  for (const form of forms) expect(notes + world.logs.join("\n")).not.toContain(form);
});

const reached = { host: "studio.example", port: 2222, keys: [hostKey] };

test("the address the app came in by is in the code when its host key is the computer's", async () => {
  const made = await world.phones.pair({ port: 22, reached }, app);
  expect(made).toMatchObject({
    addresses: [
      { address: "studio.example", port: 2222 },
      { address: "192.168.1.20", port: 22 },
    ],
  });
});

test.each([
  [
    "another key",
    { ...reached, keys: [{ ...hostKey, encoded: `${hostKey.encoded.slice(0, -1)}A` }] },
  ],
  ["no key", { ...reached, keys: [] }],
  ["this computer's own loopback", { ...reached, host: "localhost" }],
  ["a name of the tailnet", { ...reached, host: "studio.tail1234.ts.net" }],
  ["an address the server found itself", { ...reached, host: "192.168.1.20", port: 22 }],
])("leaves out the address the app came in by with %s", async (_name, other) => {
  const made = await world.phones.pair({ port: 22, reached: other }, app);
  expect(made).toMatchObject({ addresses: [{ address: "192.168.1.20" }] });
  expect((made as { addresses: unknown[] }).addresses).toHaveLength(1);
});

const refusals: [string, Parameters<typeof fakeSsh>[0], object][] = [
  ["no SSH server", { find: async () => undefined }, { reason: "no-ssh" }],
  [
    "another SSH server",
    { find: async () => ({ host: "127.0.0.1", port: 22, software: "dropbear_2022" }) },
    { reason: "not-openssh" },
  ],
  ["no ssh-keyscan", { scan: async () => "missing" }, { reason: "missing" }],
  ["no address", { reachable: async () => [] }, { reason: "no-address" }],
  ["keys off", { accepts: async () => "no-keys" }, { reason: "keys-off" }],
  ["a refused key", { accepts: async () => "refused" }, { reason: "key-refused" }],
];

test.each(refusals)("says why there is no code: %s", async (_name, ssh, expected) => {
  world.restart({ ssh: fakeSsh(ssh) });
  const made = await world.phones.pair({}, app);
  expect(made).toMatchObject({
    state: "unavailable",
    message: expect.stringMatching(/studio/),
    ...expected,
  });
  expect(world.keys()).toBe(mine);
});

test("says why there is no code when the file cannot be changed", async () => {
  chmodSync(world.keysPath, 0o400);
  expect(await world.phones.pair({}, app)).toMatchObject({
    state: "unavailable",
    reason: "keys-file",
    message: expect.stringMatching(/read-only/),
  });
});

test("a user name that a code cannot hold gets an explanation", async () => {
  world.restart({ user: "Sam Smith" });
  expect(await world.phones.pair({}, app)).toMatchObject({
    reason: "user",
    message: expect.stringMatching(/Sam Smith/),
  });
});

const door = {
  port: 28222,
  addresses: [
    { address: "100.101.102.103", tailnet: true },
    { address: "192.168.1.30", tailnet: false },
  ],
};

test("a code for the door of a client holds its addresses with the keys of our own SSH server", async () => {
  const asked: (number | undefined)[] = [];
  world.restart({
    ssh: fakeSsh({
      find: async (port) => {
        asked.push(port);
        return { host: "127.0.0.1", port: port!, software: "OpenSSH_10.0" };
      },
    }),
  });
  const reached = { host: "studio.example", port: 22, keys: [hostKey] };
  const made = await world.phones.pair({ door, port: 22, reached }, app);
  expect(asked).toEqual([phoneSshPort]);
  expect(made).toMatchObject({
    state: "code",
    addresses: [
      { address: "100.101.102.103", port: 28222 },
      { address: "192.168.1.30", port: 28222 },
    ],
    omitted: [],
  });
});

test("a door without our own SSH server behind it gives no code", async () => {
  world.restart({ ssh: fakeSsh({ find: async () => undefined }) });
  expect(await world.phones.pair({ door }, app)).toMatchObject({ reason: "no-door" });
  world.restart({ ssh: fakeSsh({ accepts: async () => "refused" }) });
  expect(await world.phones.pair({ door }, app)).toMatchObject({ reason: "key-refused" });
  expect(world.keys()).toBe(mine);
});

test("a device that a person let in on another device is one of the phones", async () => {
  const letIn = (byte: number, name: string) => world.phones.letIn({ key: phoneKey(byte), name });
  const first = letIn(5, "Desk\u202etop");
  expect(first).toMatchObject({ state: "let-in" });
  expect(world.keys()).toContain(encodedKey(Buffer.alloc(32, 5)));
  expect(world.phones.list().phones).toMatchObject([{ name: "Desktop", connected: false }]);
  expect(letIn(5, "Other name")).toEqual(first);
  expect(world.phones.list().phones).toMatchObject([{ name: "Desktop" }]);
  for (let byte = 10; byte < 10 + maxPhones - 1; byte++) letIn(byte, "Pixel");
  expect(letIn(99, "Pixel")).toMatchObject({
    state: "failed",
    message: expect.stringContaining("Remove one first"),
  });
  expect(world.phones.list().phones).toHaveLength(maxPhones);
});

test("a device that is let in is told of once, with its name and the app that let it in", async () => {
  const by = "00000000000a";
  const change = deviceChange(phoneKey(5));
  const letIn = () => world.phones.letIn({ key: phoneKey(5), name: "Desk", by });
  letIn();
  letIn();
  expect(world.notices).toEqual([{ change, cause: "device-let-in", title: "Desk was let in", by }]);
  const { pairing } = await world.code(app);
  ask("Pixel", 6);
  expect(world.notices).toHaveLength(1);
  world.phones.answer({ pairing, letIn: true, by }, app);
  expect(world.notices[1]).toMatchObject({ title: "Pixel was let in", by });
});

test("a hub admission writes an ordinary restricted line removable without the hub", async () => {
  let marked: string | undefined;
  const result = world.phones.letIn({ key: phoneKey(8), name: "Pixel" }, (id) => {
    marked = id;
  });
  expect(result).toEqual({ state: "let-in", id: marked });
  expect(world.keys()).toContain(phoneLineText(marked!, Buffer.alloc(32, 8)));
  const restarted = world.restart();
  expect(restarted.list().phones).toMatchObject([{ id: marked, key: phoneKey(8) }]);
  await restarted.remove({ id: marked! });
  expect(world.keys().trim()).toBe(mine);
});

test("removal by key clears duplicate device lines and leaves a handwritten line alone", async () => {
  const key = Buffer.alloc(32, 9);
  const ids = ["a".repeat(32), "b".repeat(32)];
  const hand = `ssh-ed25519 ${encodedKey(key)} mine\n`;
  world.write(hand + ids.map((id) => phoneLineText(id, key) + "\n").join(""));
  const ended: string[] = [];
  for (const id of ids) world.phones.connected(id, () => void ended.push(id));
  expect(await world.phones.removeKeys([phoneKey(9)])).toEqual([phoneKey(9)]);
  expect(ended.sort()).toEqual(ids);
  expect(world.keys()).toBe(hand);
  expect(await world.phones.removeKeys([phoneKey(9)])).toEqual([phoneKey(9)]);
});

test("a pairing code cannot readmit a device removed by the hub", async () => {
  world.phones.removedByHub = (key) => key === phoneKey(2);
  const code = await world.code(app);
  expect(ask()).toEqual({ state: "waiting" });
  world.phones.answer({ pairing: code.pairing, letIn: true }, app);
  expect(phone.answers).toEqual(["failed"]);
  expect(world.phones.list().phones).toEqual([]);
});

test("only native Windows selects built-in SSH by default", () => {
  const options = { dataDir: root, log: () => {} };
  expect(serverSsh(options, undefined, { platform: "win32" })).toBeInstanceOf(BuiltInSsh);
  expect(serverSsh(options, false, { platform: "win32" })).toBeUndefined();
  for (const platform of ["linux", "darwin"] as const) {
    expect(serverSsh(options, undefined, { platform })).toBeUndefined();
    expect(serverSsh(options, true, { platform })).toBeInstanceOf(BuiltInSsh);
  }
});

test.each(["loopback", "in memory"])(
  "a Windows phone signs in through SSH and loses access on removal over %s",
  async (transport) => {
    const dataDir = join(root, "data");
    const memory = transport === "in memory" ? memorySsh(dataDir) : undefined;
    const server =
      memory?.server ??
      serverSsh({ dataDir, port: 0, log: () => {} }, undefined, { platform: "win32" })!;
    const key = deviceKey();
    const connect = () =>
      memory
        ? memory.connect({ privateKey: key.privateKey })
        : connectDevice(server, { privateKey: key.privateKey });
    const stops: (() => Promise<void>)[] = [];
    await server.start();
    try {
      const handlers = setupHandlers({
        home: world.home,
        dataDir,
        phones: {
          home: world.home,
          builtInSsh: server,
          program: () => {
            throw new Error("No key command");
          },
        },
        onStop: (stop) => stops.push(stop),
      });
      const pool = new ConnectionPool({
        app: { name: "server", version: "1" },
        handlers,
        log: () => {},
      });
      server.attach = (stream, id) => pool.accept(stream, id);
      const local = setupConnection({ handlers });
      local.hello(["phones", phoneSignOutFeature]);
      local.request(1, "phones.pair", {});
      expect(await local.reply(1)).toMatchObject({
        result: {
          state: "unavailable",
          reason: "code-unavailable",
          message: expect.stringContaining("by code"),
        },
      });
      local.request(2, "phones.letIn", { name: "Desk", key: publicKeyOf(key.key) });
      expect(await local.reply(2)).toMatchObject({ result: { state: "let-in" } });
      const id = server.keys.read().own[0]!.id;
      const signedIn = await connect();
      const channel = await execute(signedIn, phoneAttach);
      const client = new ClientConnection({
        app: { name: androidAppName, version: "1" },
        write: (bytes) => channel.write(bytes),
        close: () => channel.end(),
        onEvent: () => {},
      });
      const prefix = Buffer.from("WHALESHARK-ATTACH 1 ok\n");
      let greeting = Buffer.alloc(0);
      channel.on("data", (chunk: Buffer) => {
        if (greeting.length === prefix.length) return client.receive(chunk);
        const length = Math.min(prefix.length - greeting.length, chunk.length);
        greeting = Buffer.concat([greeting, chunk.subarray(0, length)]);
        if (chunk.length > length) client.receive(chunk.subarray(length));
      });
      channel.once("close", () => client.streamClosed());
      client.open();
      await client.ready;
      expect(greeting).toEqual(prefix);
      expect(await client.call("phones.subscribe", {})).toMatchObject({
        currentId: id,
        phones: [{ id, name: "Desk" }],
      });
      expect(pool.served).toBe(1);
      const closed = once(signedIn, "close");
      local.request(3, "phones.remove", { id });
      expect(await local.reply(3)).toMatchObject({ result: { keyElsewhere: false } });
      await closed;
      expect(await client.ended).toMatchObject({
        kind: "bye",
        bye: { reason: byeReason.pairingEnded },
      });
      expect(pool.served).toBe(0);
      await expect(connect()).rejects.toThrow();
      expect(world.keys()).toBe(mine);
      local.connection.closed();
    } finally {
      await server.stop();
      await Promise.all(stops.map((stop) => stop()));
    }
  },
);
