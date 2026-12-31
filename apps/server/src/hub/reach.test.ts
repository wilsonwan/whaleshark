import { BuiltInSsh } from "../phones/built-in-ssh.ts";
import { fakeSsh, memorySsh } from "../phones/test-phones.ts";
import { ComputerDescription } from "../other-computers/description.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  computerStreamWindow,
  encodeFrame,
  encodeStreamControl,
  encodeStreamData,
  preamble,
} from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { firstLineMs, maxAllStreams, maxComputerStreams, openingMs } from "./reach-desk.ts";
import { lookMs, maxOpenings, pausesMs, restMs } from "./reach-here.ts";
import { answerMs, askMs, silentMs } from "./reach-pipe.ts";
import { deskId, hubId, lampId, ReachWorld, strangerId, way } from "./test-reach.ts";

let root: string;
let world: ReachWorld;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "whaleshark-reach-"));
  world = new ReachWorld(root);
});
afterEach(async () => {
  await world.end();
  rmSync(root, { recursive: true, force: true });
});

const firstLine = '{"reach":1}\n';
const minute = 60_000;

async function oneComputer() {
  const sshd = await world.echo("lamp");
  const { kiln, joined } = await world.hubWith({ id: lampId, server: sshd.endpoint });
  const lamp = joined[0]!;
  return { sshd, kiln, lamp, device: world.device(kiln.hub) };
}

test("a device reaches the SSH server of each computer, and nothing else", async () => {
  const [lampSshd, deskSshd] = [await world.echo("lamp"), await world.echo("desk")];
  const { kiln } = await world.hubWith(
    { id: lampId, server: lampSshd.endpoint },
    { id: deskId, server: deskSshd.endpoint },
  );
  const device = world.device(kiln.hub);
  const [one, two] = [device.open(lampId), device.open(deskId)];
  expect([await one.result, await two.result]).toEqual(["ok", "ok"]);
  one.send("hello");
  two.send("there");
  await world.until(() => one.text === "lamp\nhello" && two.text === "desk\nthere");
  one.end();
  await world.until(() => one.isEnded && one.isGone);
  two.send("!");
  await world.until(() => two.text === "desk\nthere!");
  expect(await device.open(hubId).result).toBe("not_found");
  expect(await device.open(strangerId).result).toBe("not_found");
});

test("what was sent before the end arrives whole, also when much of it was on its way", async () => {
  const { device } = await oneComputer();
  const stream = device.open(lampId);
  await stream.result;
  const size = 3_000_000;
  stream.send(Buffer.alloc(size, 7));
  stream.end();
  await world.until(() => stream.isEnded);
  expect(stream.bytes).toBe(size + "lamp\n".length);
});

test("nothing begins before a person switches it on, and a setting alone never does", async () => {
  const sshd = await world.echo("lamp");
  const kiln = world.computer(hubId, undefined);
  kiln.set("hub.computer", hubId);
  kiln.set("hub.reach", true);
  expect(kiln.shown().reach).toEqual({ on: false, computers: [] });
  const lamp = world.computer(lampId, sshd.endpoint);
  lamp.set("hub.computer", hubId);
  lamp.set("hub.reach", true);
  expect(lamp.shown().reachHere).toEqual({ on: false, state: "off" });
  expect(await world.device(kiln.hub).open(lampId).result).toBe("forwarding_disabled");
  expect(() => lamp.call("hub.reach", { hub: strangerId, on: true })).toThrow("Another hub");
  expect(world.calls).toBe(0);
});

test.each([
  ["the hub is told so", ({ kiln }) => kiln.call("hub.reach", { hub: hubId, on: false })],
  ["the setting on the hub says so", ({ kiln }) => kiln.set("hub.reach", false)],
  ["the computer is told so", ({ lamp }) => lamp.call("hub.reach", { hub: hubId, on: false })],
  ["the setting on the computer says so", ({ lamp }) => lamp.set("hub.reach", false)],
  ["the hub hears that it is left out", ({ kiln }) => kiln.set("hub.reachOut", [lampId])],
  ["the computer hears that it is left out", ({ lamp }) => lamp.set("hub.reachOut", [lampId])],
  [
    "the computer is removed",
    ({ kiln }) => kiln.call("hub.remove", { computer: lampId, name: "Lamp" }),
  ],
  ["the hub is turned off on the hub", ({ kiln }) => kiln.set("hub.computer", null)],
  ["the hub is turned off on the computer", ({ lamp }) => lamp.set("hub.computer", null)],
  ["the computer gets another hub", ({ lamp }) => lamp.set("hub.computer", deskId)],
] satisfies [string, (at: Awaited<ReturnType<typeof oneComputer>>) => unknown][])(
  "the line and its streams end at once when %s",
  async (_name, change) => {
    const at = await oneComputer();
    const stream = at.device.open(lampId);
    await world.until(() => stream.text === "lamp\n");
    change(at);
    await world.until(() => stream.isGone && at.sshd.sockets.size === 0);
    await world.until(() => !at.kiln.shown().reach?.computers.length);
    expect(await at.device.open(lampId).result).not.toBe("ok");
  },
);

test("a choice stays after a restart, and ends with its hub", async () => {
  const { lamp } = await oneComputer();
  await lamp.hub.stop();
  const again = world.computer(lampId, lamp.state.server, lamp.db);
  expect(again.shown().reachHere).toBeUndefined();
  again.set("hub.computer", hubId);
  expect(lamp.db.prepare("SELECT hub FROM hub_reach").all()).toEqual([]);
});

test("a stream ends on every side when the device goes", async () => {
  const { sshd, device, kiln } = await oneComputer();
  const [one, two] = [device.open(lampId), device.open(lampId)];
  await world.until(() => sshd.sockets.size === 2 && two.text === "lamp\n");
  one.reset();
  await world.until(() => sshd.sockets.size === 1);
  device.leave();
  await world.until(() => sshd.sockets.size === 0);
  const next = world.device(kiln.hub);
  const all = Array.from({ length: maxComputerStreams }, () => next.open(lampId));
  expect(await Promise.all(all.map(({ result }) => result))).toEqual(all.map(() => "ok"));
});

test("a stream that nobody reads holds little, and does not slow the others", async () => {
  const { device, sshd } = await oneComputer();
  const stuck = Array.from({ length: 5 }, () => device.open(lampId, false));
  await Promise.all(stuck.map(({ result }) => result));
  const size = 8_000_000;
  for (const socket of sshd.sockets) socket.unpipe();
  await world.until(() => sshd.sockets.size === stuck.length);
  const much = Buffer.alloc(30_000_000);
  for (const socket of sshd.sockets) socket.write(much);
  const stream = device.open(lampId);
  await stream.result;
  stream.send(Buffer.alloc(size));
  await world.until(() => stream.bytes === size + "lamp\n".length);
  for (const { bytes } of stuck) expect(bytes).toBeLessThanOrEqual(computerStreamWindow);
  const waiting = [...sshd.sockets].filter(({ writableLength }) => writableLength > 0);
  expect(waiting).toHaveLength(stuck.length);
});

test("the hub limits the streams of one computer and of all", async () => {
  const ids = Array.from({ length: 5 }, (_, at) => `${at}5555555-0000-4000-8000-000000000000`);
  const { kiln } = await world.hubWith();
  const callers: Awaited<ReturnType<ReachWorld["caller"]>>[] = [];
  for (const [at, id] of ids.entries()) {
    await world.admit(kiln, id, Buffer.alloc(32, at + 1).toString("base64"));
    const caller = await world.caller(world.lineOf(id));
    caller.say(firstLine, preamble);
    callers.push(caller);
  }
  await world.until(() => kiln.shown().reach!.computers.length === ids.length);
  const device = world.device(kiln.hub);
  const others = world.device(kiln.hub);
  const settled: string[] = [];
  const open = (id: string, from = device) =>
    void from.open(id).result.then((code) => settled.push(code));
  for (let at = 0; at < maxComputerStreams; at++) open(ids[0]!);
  open(ids[0]!, others);
  await world.until(() => settled.length === 1);
  for (const id of ids.slice(1, 4)) for (let at = 0; at < maxComputerStreams; at++) open(id);
  await world.until(() => callers[3]!.frames().length === 1 + maxComputerStreams);
  open(ids[4]!, others);
  await world.until(() => settled.length === 2);
  expect(settled).toEqual(["limit_reached", "limit_reached"]);
  expect(maxAllStreams).toBe(4 * maxComputerStreams);
  world.clock.advance(openingMs);
  await world.until(() => settled.filter((code) => code === "timed_out").length === maxAllStreams);
});

test("the computer counts openings itself, whatever the hub lets through", async () => {
  const { device, sshd } = await oneComputer();
  for (let at = 0; at < maxOpenings; at++) {
    const stream = device.open(lampId);
    expect(await stream.result).toBe("ok");
    stream.reset();
  }
  await world.until(() => sshd.sockets.size === 0);
  expect(await device.open(lampId).result).toBe("limit_reached");
  expect(sshd.taken()).toBe(maxOpenings);
  await world.pass(minute - 1);
  expect(await device.open(lampId).result).toBe("limit_reached");
  world.clock.advance(2);
  expect(await device.open(lampId).result).toBe("ok");
});

const openComputer = (computer: string) =>
  encodeStreamControl({ type: "open-computer", stream: 1, computer });
const openSsh = encodeStreamControl({ type: "open-ssh", stream: 1 });

test("a computer that opens a stream loses its line and learns nothing of the others", async () => {
  const { kiln } = await oneComputer();
  await world.admit(kiln, deskId, Buffer.alloc(32, 9).toString("base64"));
  const seen: string[][] = [[], []];
  const openings = {
    joined: openComputer(lampId),
    itself: openComputer(deskId),
    unknown: openComputer(strangerId),
    ssh: openSsh,
    broken: encodeFrame(3, Buffer.from('{"type":"open-computer","stream":1,"port":22}')),
  };
  for (const [name, opening] of Object.entries(openings)) {
    const early = await world.caller(world.lineOf(deskId));
    early.say(opening);
    await world.until(() => early.isClosed());
    seen[0]!.push(early.bytes().toString("hex"));

    const late = await world.caller(world.lineOf(deskId));
    late.say(firstLine, preamble);
    await world.until(() => late.frames().length === 1);
    late.say(opening);
    await world.until(() => late.isClosed());
    expect(late.frames(), name).toEqual(['{"type":"ready"}']);
    seen[1]!.push(late.bytes().toString("hex"));
  }
  for (const answers of seen) expect(new Set(answers).size).toBe(1);
  expect(kiln.shown().reach!.computers).toEqual([lampId]);
  expect(await world.device(kiln.hub).open(lampId).result).toBe("ok");
});

test.each([
  ["no line at all", () => ["x".repeat(2000)]],
  ["a long first line", () => ["{", "x".repeat(2000)]],
  ["a first line with more in it", () => ['{"reach":1,"computer":"x"}\n']],
  ["no preamble", () => [firstLine, "GET / HTTP/1.1\r\n\r\n"]],
  ["a frame over the limit", () => [firstLine, preamble, Buffer.from([0x7f, 0, 0, 0, 1])]],
  ["an unknown kind", () => [firstLine, preamble, encodeFrame(9, Buffer.from("{}"))]],
  ["an unknown word", () => [firstLine, preamble, encodeFrame(1, Buffer.from('{"type":"list"}'))]],
  ["a word of a hub", () => [firstLine, preamble, encodeFrame(1, Buffer.from('{"type":"ready"}'))]],
  [
    "a method",
    () => [firstLine, preamble, encodeFrame(1, Buffer.from('{"type":"request","id":1}'))],
  ],
] satisfies [string, () => (string | Uint8Array)[]][])(
  "a computer that sends %s loses its line",
  async (_name, bytes) => {
    const { kiln } = await world.hubWith();
    await world.admit(kiln, lampId, Buffer.alloc(32, 1).toString("base64"));
    const caller = await world.caller(world.lineOf(lampId));
    caller.say(...bytes());
    await world.until(() => caller.isClosed());
    expect(kiln.shown().reach!.computers).toEqual([]);
  },
);

test("a line that was never given, or was taken back, opens nothing", async () => {
  const { kiln } = await world.hubWith();
  const stranger = await world.caller("a".repeat(32));
  await world.until(() => stranger.isClosed());
  await world.admit(kiln, lampId, Buffer.alloc(32, 1).toString("base64"));
  kiln.call("hub.remove", { computer: lampId, name: "Lamp" });
  const removed = await world.caller(world.lineOf(lampId));
  await world.until(() => removed.isClosed());
  expect([stranger, removed].map((one) => one.bytes().length)).toEqual([0, 0]);
});

test("a computer that breaks the rules of a stream harms only that stream", async () => {
  const { kiln } = await world.hubWith();
  await world.admit(kiln, lampId, Buffer.alloc(32, 1).toString("base64"));
  const caller = await world.caller(world.lineOf(lampId));
  caller.say(firstLine, preamble);
  await world.until(() => kiln.shown().reach!.computers.length === 1);
  const device = world.device(kiln.hub);
  const [one, two] = [device.open(lampId, false), device.open(lampId)];
  await world.until(() => caller.frames().length === 3);
  caller.result(1);
  caller.result(2);
  expect([await one.result, await two.result]).toEqual(["ok", "ok"]);
  const piece = new Uint8Array(16 * 1024);
  for (let sent = 0; sent <= 4 * computerStreamWindow; sent += piece.length)
    caller.say(encodeStreamData(1, piece));
  await world.until(() => one.isGone);
  caller.say(encodeStreamData(2, Buffer.from("still here")));
  await world.until(() => two.text === "still here");
  expect(kiln.shown().reach!.computers).toEqual([lampId]);
});

test("a computer without an SSH server makes no line and says so", async () => {
  const sshd = await world.echo("lamp");
  const { kiln } = await world.hubWith();
  const lamp = world.computer(lampId, undefined);
  lamp.set("hub.computer", hubId);
  const { key } = (await lamp.call("hub.key", { hub: hubId })) as { key: string };
  await world.admit(kiln, lampId, key);
  const hostKeys = [{ type: "ssh-ed25519", encoded: "AAAA" }];
  const addresses = [{ address: "192.0.2.1", port: 22 }];
  lamp.call("hub.join", { hub: hubId, user: "sam", addresses, hostKeys });
  lamp.call("hub.reach", { hub: hubId, on: true });
  await world.until(() => lamp.shown().reachHere!.state === "no-ssh");
  expect(lamp.shown().reachHere!.message).toContain("no SSH server");
  expect(world.calls).toBe(0);
  expect(await world.device(kiln.hub).open(lampId).result).toBe("offline");

  lamp.state.server = sshd.endpoint;
  lamp.serverChanged();
  world.clock.advance(1000);
  await world.until(() => lamp.shown().reachHere!.state === "open");
  lamp.state.server = undefined;
  await sshd.stop();
  expect(await world.device(kiln.hub).open(lampId).result).toBe("connect_failed");
  await world.until(() => lamp.shown().reachHere!.state === "no-ssh");
});

test("the line follows an SSH server that moved to another port", async () => {
  const { lamp, sshd, device } = await oneComputer();
  const moved = await world.echo("moved");
  await sshd.stop();
  lamp.state.server = moved.endpoint;
  expect(await device.open(lampId).result).toBe("connect_failed");
  await expect.poll(() => device.open(lampId).result).toBe("ok");
  expect(moved.taken()).toBe(1);
});

test("tries at a hub that is off for days are few, and stop when this is switched off", async () => {
  const { lamp } = await oneComputer();
  world.isHubAway = true;
  world.calls = 0;
  lamp.call("hub.reach", { hub: hubId, on: false });
  lamp.call("hub.reach", { hub: hubId, on: true });
  const pauses: number[] = [];
  let last = world.clock.now();
  for (let at = 1; at <= pausesMs.length + 3; at++) {
    await world.until(() => world.calls === at && lamp.shown().reachHere!.state === "unreachable");
    pauses.push(world.clock.now() - last);
    last = world.clock.now();
    while (world.calls === at) {
      world.clock.advance(1000);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
  const steady = pausesMs.at(-1)!;
  for (const [at, pause] of pauses.slice(1).entries())
    expect(Math.abs(pause - (pausesMs[at] ?? steady))).toBeLessThanOrEqual(1000);
  lamp.call("hub.reach", { hub: hubId, on: false });
  const { calls } = world;
  world.clock.advance(60 * minute);
  expect(world.calls).toBe(calls);
});

test("another computer at one address of the hub does not end the tries while the hub is off", async () => {
  const { lamp, kiln } = await oneComputer();
  const [home, away] = ["10.98.7.1", "100.99.98.97"];
  const addresses = [home, away].map((address) => ({ address, port: 22 }));
  const hostKeys = [{ type: "ssh-ed25519", encoded: "AAAA" }];
  lamp.call("hub.join", { hub: hubId, user: "sam", addresses, hostKeys });
  const begin = async (state: string) => {
    lamp.call("hub.reach", { hub: hubId, on: false });
    lamp.call("hub.reach", { hub: hubId, on: true });
    await world.until(() => lamp.shown().reachHere!.state === state);
  };
  world.isHubAway = true;
  world.strangers.add(home!);
  await begin("other-key");
  world.isHubAway = false;
  world.clock.advance(pausesMs[0]!);
  await world.until(() => lamp.shown().reachHere!.state === "open");
  expect(kiln.shown().reach!.computers).toEqual([lampId]);

  for (const { address } of [...addresses, ...way.addresses]) world.strangers.add(address);
  await begin("other-key");
  world.strangers.clear();
  world.clock.advance(pausesMs[0]!);
  await world.until(() => lamp.shown().reachHere!.state === "other-key");
  world.clock.advance(restMs);
  await world.until(() => lamp.shown().reachHere!.state === "open");
});

test("a new network or a sleep brings the line back without waiting for the pause", async () => {
  const { lamp, kiln } = await oneComputer();
  world.isHubAway = true;
  lamp.call("hub.reach", { hub: hubId, on: false });
  lamp.call("hub.reach", { hub: hubId, on: true });
  for (let failed = 0; failed < 8; failed++) {
    await world.until(() => lamp.shown().reachHere!.state === "unreachable");
    world.clock.advance(6 * minute);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await world.until(() => kiln.shown().reach!.computers.length === 0);
  world.isHubAway = false;
  lamp.state.network = "office";
  world.clock.advance(lookMs);
  world.clock.advance(1000);
  await world.until(() => kiln.shown().reach!.computers.length === 1);
});

test("a hub that says nothing more is noticed, and a quiet one that is there is kept", async () => {
  const { lamp, kiln } = await oneComputer();
  world.calls = 0;
  await world.pass(10 * minute);
  expect(world.calls).toBe(0);
  expect(kiln.shown().reach!.computers).toEqual([lampId]);
  world.clock.advance(askMs + answerMs);
  world.clock.advance(answerMs);
  expect(lamp.shown().reachHere!.state).toBe("unreachable");
  await world.pass(pausesMs[0]!);
  await world.until(() => lamp.shown().reachHere!.state === "open");
});

test("the hub lets go of a computer that says nothing, and of one that never began", async () => {
  const { kiln } = await world.hubWith();
  await world.admit(kiln, lampId, Buffer.alloc(32, 1).toString("base64"));
  const silent = await world.caller(world.lineOf(lampId));
  silent.say(firstLine, preamble);
  await world.until(() => kiln.shown().reach!.computers.length === 1);
  world.clock.advance(silentMs - 1000);
  expect(kiln.shown().reach!.computers).toHaveLength(1);
  world.clock.advance(2000);
  expect(kiln.shown().reach!.computers).toHaveLength(0);
  await world.until(() => silent.isClosed());
  const mute = await world.caller(world.lineOf(lampId));
  await world.until(() => kiln.log.length > 0 && !mute.isClosed());
  await new Promise((resolve) => setTimeout(resolve, 20));
  world.clock.advance(firstLineMs);
  await world.until(() => mute.isClosed());
});

test("a dead line does not keep a computer from coming back", async () => {
  const { kiln, lamp } = await oneComputer();
  const dead = await world.caller(world.lineOf(lampId));
  dead.say(firstLine, preamble);
  await world.until(() => lamp.shown().reachHere!.state === "unreachable");
  await world.until(() => kiln.shown().reach!.computers.length === 1);
  world.clock.advance(pausesMs[0]!);
  await world.until(() => lamp.shown().reachHere!.state === "open");
  await world.until(() => dead.isClosed());
});

test("a computer hears that the hub does not lead to it, and that one side needs an update", async () => {
  const { kiln, lamp } = await oneComputer();
  kiln.call("hub.reach", { hub: hubId, on: false });
  await world.until(() => lamp.shown().reachHere!.state === "unreachable");
  world.clock.advance(pausesMs[0]!);
  await world.until(() => lamp.shown().reachHere!.state === "off-at-hub");
  kiln.call("hub.reach", { hub: hubId, on: true });
  world.clock.advance(restMs);
  await world.until(() => lamp.shown().reachHere!.state === "open");
  const newer = await world.caller(world.lineOf(lampId));
  newer.say('{"reach":2}\n');
  await world.until(() => newer.isClosed());
  expect(newer.frames()).toEqual(['{"type":"closed","reason":"version"}']);
});

test("joining the same hub keeps a device connected", async () => {
  const { lamp, device } = await oneComputer();
  const stream = device.open(lampId);
  expect(await stream.result).toBe("ok");
  await world.until(() => stream.text === "lamp\n");
  lamp.call("hub.join", { hub: hubId, ...way });
  expect(lamp.shown().reachHere!.state).toBe("open");
  stream.send("still here");
  await world.until(() => stream.text === "lamp\nstill here");
});

function describeWindows(server: BuiltInSsh) {
  const description = new ComputerDescription({
    id: lampId,
    user: server.user,
    shown: () => ({ name: "Lamp" }),
    clock: world.clock,
    ssh: fakeSsh({
      find: async () => {
        throw new Error("Unexpected discovery");
      },
    }),
    outside: { list: [], add: () => false },
    inWindows: false,
    builtInSsh: server,
    log: () => {},
    osRelease: () => "",
  });
  description.door(null);
  return description;
}

test("a Windows door advertises only outward addresses with the built-in host key", async () => {
  const { server } = memorySsh(root);
  await server.start();
  const description = describeWindows(server);
  try {
    await description.settled();
    expect(description.current).toMatchObject({ addresses: [], hostKeys: [server.publicKey] });
    description.door({ port: 28222, addresses: ["127.0.0.1", "::1", "192.0.2.5"] });
    await description.settled();
    expect(description.current).toMatchObject({
      addresses: [{ address: "192.0.2.5", port: 28222 }],
      hostKeys: [server.publicKey],
    });
    description.door(null);
    await description.settled();
    expect(await description.sshServer(new AbortController().signal)).toBe(server.endpoint);
  } finally {
    description.stop();
    await server.stop();
  }
});

test("hub reach leads to built-in SSH with the desktop door closed", async () => {
  const server = new BuiltInSsh({ dataDir: root, log: () => {}, port: 0 });
  await server.start();
  const description = describeWindows(server);
  try {
    const endpoint = await description.sshServer(new AbortController().signal);
    if (!endpoint || endpoint === "blocked") throw new Error("No built-in listener");
    const { kiln } = await world.hubWith({ id: lampId, server: endpoint });
    const device = world.device(kiln.hub);
    const stream = device.open(lampId);
    expect(await stream.result).toBe("ok");
    await world.until(() => stream.text.startsWith("SSH-2.0-Whaleshark"));
    await server.stop();
    stream.end();
    await world.until(() => stream.isGone);
    expect(await device.open(lampId).result).toBe("connect_failed");
  } finally {
    description.stop();
    await server.stop();
  }
});

test("hub reach stays offline if another listener has the inner port", async () => {
  const other = await world.echo("other");
  const server = new BuiltInSsh({ dataDir: root, log: () => {}, port: other.endpoint.port });
  await server.start();
  const description = describeWindows(server);
  try {
    const endpoint = await description.sshServer(new AbortController().signal);
    expect(endpoint).toBeUndefined();
    const { kiln } = await world.hubWith();
    const lamp = world.computer(lampId, endpoint === "blocked" ? undefined : endpoint);
    lamp.set("hub.computer", hubId);
    const { key } = (await lamp.call("hub.key", { hub: hubId })) as { key: string };
    await world.admit(kiln, lampId, key);
    lamp.call("hub.join", { hub: hubId, ...way });
    lamp.call("hub.reach", { hub: hubId, on: true });
    await world.until(() => lamp.shown().reachHere?.state === "no-ssh");
    expect(await world.device(kiln.hub).open(lampId).result).toBe("offline");
    expect(other.taken()).toBe(0);
  } finally {
    description.stop();
    await server.stop();
  }
});
