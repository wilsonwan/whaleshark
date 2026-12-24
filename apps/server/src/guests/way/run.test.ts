import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { TestClock } from "../../test-sessions.ts";
import { ofGuests, ofStrangers } from "../bounds.ts";
import { Door, idleMs } from "../door.ts";
import { connectionsOfOne, connectionWindow, maxPieceBytes, type Order } from "../program/wire.ts";
import { WayRun, type WayEnd } from "./run.ts";
import { playedWay, type PlayedWay } from "./test-way.ts";
import { maxWayConnections } from "./wire.ts";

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

test("the program has more places than the door, and fewer than would break a rule", () => {
  const visitors = new URL("../../../../guest-way/visitors.go", import.meta.url);
  const places = Number(/maxVisitors = (\d+)/.exec(readFileSync(visitors, "utf8"))?.[1]);
  const own = 1;
  expect(places).toBeGreaterThan(ofStrangers.most + ofGuests.most + own);
  expect(places + own).toBeLessThan(maxWayConnections);
});
