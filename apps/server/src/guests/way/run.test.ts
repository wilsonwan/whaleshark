import { readFileSync } from "node:fs";
import type { Duplex } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { TestClock } from "../../test-sessions.ts";
import { Door, idleMs, type Entrance } from "../door.ts";
import { connectionsOfOne, connectionWindow, maxPieceBytes, type Order } from "../program/wire.ts";
import { maxWayConnections, WayRun, type WayEnd } from "./run.ts";
import { playedWay, type PlayedWay } from "./test-way.ts";

const guest = "100.64.0.9";
let clock: TestClock;
let door: Door;
let run: WayRun;
let way: PlayedWay;
let orders: Order[];
let got: Map<number, Buffer[]>;
let reads: boolean;
let ends: WayEnd[];

const settle = () => sleep(10);

beforeEach(async () => {
  clock = new TestClock();
  door = new Door(clock);
  orders = [];
  got = new Map();
  reads = true;
  ends = [];
  door.attach({
    send: (order) => orders.push(order),
    data(connection, bytes) {
      got.set(connection, [...(got.get(connection) ?? []), Buffer.from(bytes)]);
      return reads;
    },
  });
  const launcher = playedWay(
    () => undefined,
    () => clock.now(),
  );
  run = new WayRun({
    clock,
    outside: "/nowhere/proof",
    up: () => {},
    heard: () => {},
    failed: (why) => ends.push(why),
  });
  run.begin(launcher.start("/nowhere/program", "/nowhere/own"));
  way = launcher.ways[0] as PlayedWay;
  await settle();
  expect(run.isUp).toBe(true);
  run.prepare(door.entrance("network"));
  run.open();
});
afterEach(() => {
  run.end();
  door.detach();
});

const arrive = async (connection: number, address = guest, own = false) => {
  way.say({ kind: "connection", connection, address, own });
  await settle();
};
const closes = () => way.orderOf("close").map(({ connection }) => connection);
const bytesTo = (connection: number) => way.textOf(connection).length;

test("bytes go through both ways, and the end comes after the last of them", async () => {
  await arrive(1);
  way.bytes(1, Buffer.from("a question"));
  await settle();
  expect(Buffer.concat(got.get(1) ?? []).toString()).toBe("a question");
  expect(way.orderOf("sent")).toEqual([{ kind: "sent", connection: 1, bytes: 10 }]);
  door.data(1, Buffer.from("an answer"));
  door.ended(1);
  await settle();
  expect(way.textOf(1)).toBe("an answer");
  expect(closes()).toEqual([1]);
  way.say({ kind: "sent", connection: 1, bytes: 9 });
  way.bytes(1, Buffer.from("late"));
  way.say({ kind: "close", connection: 1 });
  await settle();
  expect(ends).toEqual([]);
  expect(door.connections).toBe(0);
});

test("a visitor who does not read holds back no more than one window", async () => {
  await arrive(1);
  for (let sent = 0; sent < connectionWindow; sent += maxPieceBytes)
    door.data(1, Buffer.alloc(maxPieceBytes));
  await settle();
  door.data(1, Buffer.alloc(maxPieceBytes));
  await settle();
  expect(bytesTo(1)).toBe(connectionWindow);
  way.say({ kind: "sent", connection: 1, bytes: maxPieceBytes });
  await settle();
  expect(bytesTo(1)).toBe(connectionWindow + maxPieceBytes);
});

test("bytes that nobody here reads are not asked for again", async () => {
  await arrive(1);
  reads = false;
  way.bytes(1, Buffer.alloc(maxPieceBytes));
  await settle();
  const before = way.orderOf("sent").reduce((sum, { bytes }) => sum + bytes, 0);
  for (let count = 0; count < 3; count++) way.bytes(1, Buffer.alloc(maxPieceBytes));
  await settle();
  const after = way.orderOf("sent").reduce((sum, { bytes }) => sum + bytes, 0);
  expect(after - before).toBeLessThanOrEqual(maxPieceBytes);
  expect(ends).toEqual([]);
  for (let count = 0; count < 3; count++) way.bytes(1, Buffer.alloc(maxPieceBytes));
  await settle();
  expect(ends).toEqual(["broken"]);
});

test("a visitor who leaves is told to the page for guests once", async () => {
  await arrive(1);
  way.say({ kind: "close", connection: 1 });
  await settle();
  expect(orders.at(-1)).toEqual({ kind: "close", connection: 1 });
  expect(closes()).toEqual([]);
});

test("only addresses of the network come in where only they may", async () => {
  await arrive(1, "192.0.2.7");
  await arrive(2, "2001:db8::7");
  await arrive(3, "fd7a:115c:a1e0::7");
  expect(closes()).toEqual([1, 2]);
  expect(door.connections).toBe(1);
});

test("its own visit has a place when an address or everybody took all others", async () => {
  let last = 0;
  for (let one = 0; one < 12; one++) {
    for (let count = 0; count < connectionsOfOne; count++)
      way.say({ kind: "connection", connection: ++last, address: `100.64.1.${one}`, own: false });
    await settle();
    clock.advance(3000);
  }
  const refused = closes();
  expect(refused.length).toBeGreaterThan(0);
  await arrive(++last, guest);
  expect(closes().at(-1)).toBe(last);
  await arrive(++last, "100.64.1.0", true);
  expect(closes()).not.toContain(last);
  expect(orders.at(-1)).toMatchObject({ kind: "open", guest: false, own: true });
  expect(door.takeTurnedAway()).toBe(refused.length + 1);
  expect(door.takeTurnedAway()).toBe(0);
});

test("shutting it ends every connection and takes no other", async () => {
  await arrive(1);
  await arrive(2, guest, true);
  run.shut();
  expect(closes()).toEqual([1, 2]);
  await arrive(3);
  await arrive(4, guest, true);
  expect(closes()).toEqual([1, 2, 3, 4]);
  expect(ends).toEqual([]);
});

test("a connection on which nothing is said ends", async () => {
  await arrive(1);
  for (let ms = 0; ms <= idleMs; ms += 5000) {
    clock.advance(5000);
    await sleep(1);
  }
  await settle();
  expect(closes()).toEqual([1]);
});

test.each<[string, () => void]>([
  [
    "a number twice",
    () => way.say({ kind: "connection", connection: 1, address: guest, own: false }),
  ],
  ["bytes before the connection", () => way.bytes(9, Buffer.from("x"))],
  ["bytes of number 0", () => way.bytes(0, Buffer.from("x"))],
  ["the way of bytes it never got", () => way.say({ kind: "sent", connection: 1, bytes: 1 })],
  ["what is no frame", () => way.stdout.write(Buffer.from([0, 0, 0, 0]))],
  [
    "far too much at once",
    () => {
      for (let count = 0; count < 200; count++) way.say({ kind: "certificate", failed: count });
    },
  ],
])("a program that says %s is ended with every connection", async (_, say) => {
  await arrive(1);
  say();
  await settle();
  expect(ends).toEqual(["broken"]);
  expect(way.killed).toBe(true);
  expect(door.connections).toBe(1);
  expect(orders.at(-1)).toEqual({ kind: "close", connection: 1 });
});

test("many short connections beside held ones keep nobody out", async () => {
  let last = 0;
  const come = (address: string) =>
    way.say({ kind: "connection", connection: ++last, address, own: false });
  door.linked("kite");
  come(guest);
  await settle();
  door.guest(orders.at(-1)?.kind === "open" ? 1 : 0, "kite");
  for (let one = 0; one < 10; one++)
    for (let count = 0; count < connectionsOfOne; count++) come(`100.64.1.${one}`);
  await settle();
  const held = door.connections;
  expect(held).toBeGreaterThan(100);
  const answered = new Set(orders.map((order) => ("connection" in order ? order.connection : 0)));
  const answer = () => {
    for (const order of orders)
      if (order.kind === "open" && !answered.has(order.connection)) {
        answered.add(order.connection);
        door.ended(order.connection);
      }
  };
  for (let round = 0; round < 30; round++) {
    for (let one = 0; one < 60; one++) come(`100.64.2.${one}`);
    come(guest);
    await settle();
    expect(orders.at(-1)).toMatchObject({ kind: "open", guest: true });
    answer();
    await settle();
    expect(run.connections).toBe(held);
    clock.advance(200);
  }
  expect(answered.size).toBeGreaterThan(maxWayConnections);
  expect(ends).toEqual([]);
  expect(run.isUp).toBe(true);
});

/** Takes everybody, where the door would have a limit. */
const takesAll = () => {
  const sockets: Duplex[] = [];
  const entrance: Entrance = { arrived: (socket) => sockets.push(socket) > 0, end: () => {} };
  run.prepare(entrance);
  run.open();
  return sockets;
};

test("above the limit goes who only waits for its end, and then the newest", async () => {
  const sockets = takesAll();
  for (let count = 1; count <= maxWayConnections; count++)
    way.say({ kind: "connection", connection: count, address: guest, own: false });
  await settle();
  for (const socket of sockets.slice(4, 6)) {
    socket.write(Buffer.alloc(connectionWindow + 1));
    socket.end();
  }
  await settle();
  expect(closes()).toEqual([]);
  for (let more = 1; more <= 3; more++)
    way.say({
      kind: "connection",
      connection: maxWayConnections + more,
      address: guest,
      own: false,
    });
  await settle();
  expect(closes()).toEqual([5, 6, maxWayConnections + 3]);
  expect(run.connections).toBe(maxWayConnections);
  expect(ends).toEqual([]);
});

test("bytes wait while the program is slow to read, and none is lost", async () => {
  const sockets = takesAll();
  const count = 200;
  for (let connection = 1; connection <= count; connection++)
    way.say({ kind: "connection", connection, address: guest, own: false });
  await settle();
  way.stdin.pause();
  for (const socket of sockets) socket.end(Buffer.alloc(connectionWindow));
  await settle();
  expect(way.stdin.writableLength).toBeLessThan(2 * 1024 * 1024);
  expect(closes()).toEqual([]);
  way.stdin.resume();
  await expect.poll(() => closes().length).toBe(count);
  expect(sockets.every((_, at) => bytesTo(at + 1) === connectionWindow)).toBe(true);
  expect(ends).toEqual([]);
});

test("the program has more places than the server", () => {
  const visitors = new URL("../../../../guest-way/visitors.go", import.meta.url);
  const places = Number(/maxVisitors = (\d+)/.exec(readFileSync(visitors, "utf8"))?.[1]);
  expect(places).toBeGreaterThan(maxWayConnections);
});
