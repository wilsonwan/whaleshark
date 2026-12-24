import { once } from "node:events";
import { connect, type Socket } from "node:net";
import { PassThrough } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { TestClock } from "../test-sessions.ts";
import type { Audience } from "./addresses.ts";
import {
  Allowance,
  bytesInASecond,
  connectionsASecond,
  connectionsAtOnce,
  connectionsOfOne,
  connectionsOfWide,
  Door,
  idleMs,
  mostConnections,
  newOfOne,
  Violation,
  type Entrance,
} from "./door.ts";
import { LocalWay } from "./local-way.ts";
import { connectionWindow, maxPieceBytes, type Order } from "./program/wire.ts";

let door: Door;
let way: LocalWay;
let clock: TestClock;
let orders: Order[];
let pieces: { connection: number; bytes: number }[];
let held: boolean[];
let reads: boolean;
let port: number;
const sockets: Socket[] = [];
const patient = { timeout: 4000, interval: 5 };

beforeEach(async () => {
  clock = new TestClock();
  orders = [];
  pieces = [];
  held = [];
  reads = true;
  door = new Door(clock);
  way = new LocalWay(door.entrance("here"));
  port = await way.listen(0);
  door.attach({
    send: (order) => orders.push(order),
    data(connection, bytes) {
      pieces.push({ connection, bytes: bytes.length });
      return reads;
    },
    hold: (isHeld) => held.push(isHeld),
  });
});
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.destroy();
  door.detach();
  way.close();
});

function arrive(): Socket {
  const socket = connect(port, "127.0.0.1");
  socket.on("error", () => {});
  sockets.push(socket);
  return socket;
}

async function guest(): Promise<Socket> {
  const before = door.connections;
  const socket = arrive();
  await expect.poll(() => door.connections, patient).toBe(before + 1);
  return socket;
}

function arrivedAs(): number {
  const [order] = orders;
  if (order?.kind !== "open") throw new Error("Nobody arrived");
  return order.connection;
}

const received = () => pieces.reduce((sum, { bytes }) => sum + bytes, 0);

test("it listens on this computer alone", async () => {
  const other = connect(port, "::1");
  const [error] = (await once(other, "error")) as [NodeJS.ErrnoException];
  expect(error.code).toBe("ECONNREFUSED");
});

/** Lets connections from this address come, and gives those that were taken. */
function come(entrance: Entrance, count: number, address: (n: number) => string): PassThrough[] {
  const taken = [];
  for (let n = 0; n < count; n++) {
    const socket = new PassThrough();
    if (entrance.arrived(socket, address(n))) taken.push(socket);
  }
  return taken;
}
const stranger = (n: number) => `198.51.${n >> 8}.${n & 255}`;

test("it takes only so many connections in a second, and holds only so many", async () => {
  const entrance = door.entrance("anyone");
  expect(come(entrance, 500, stranger)).toHaveLength(connectionsAtOnce);
  clock.advance(1000);
  expect(come(entrance, 500, (n) => stranger(1000 + n))).toHaveLength(connectionsASecond);
  for (let second = 0; second < 20; second++) {
    clock.advance(1000);
    come(entrance, 60, (n) => stranger(2000 + second * 100 + n));
  }
  expect(door.connections).toBe(mostConnections);
});

test("one address has its own bounds, which come before those for all", () => {
  const entrance = door.entrance("anyone");
  const one = come(entrance, 500, () => "203.0.113.7");
  expect(one).toHaveLength(connectionsOfOne);
  expect(come(entrance, 20, stranger)).toHaveLength(20);
  const open: number[] = orders.flatMap((order) =>
    order.kind === "open" ? [order.connection] : [],
  );
  /** Ends one connection and lets the next come, until the next is refused. */
  function replaced(): number {
    for (let count = 0; ; count++) {
      door.ended(open.shift() as number);
      if (!come(entrance, 1, () => "::ffff:203.0.113.7").length) return count;
      const last = orders.at(-1);
      if (last?.kind === "open") open.push(last.connection);
    }
  }
  expect(connectionsOfOne + replaced()).toBe(newOfOne.atOnce);
  clock.advance(1000);
  expect(replaced()).toBe(newOfOne.aSecond);
});

test("an IPv6 address counts with its /64, and with a wider bound with its /48", () => {
  const entrance = door.entrance("anyone");
  expect(come(entrance, 60, (n) => `2001:db8:1:1::${n + 1}`)).toHaveLength(connectionsOfOne);
  clock.advance(10_000);
  expect(come(entrance, 90, (n) => `2001:db8:1:${100 + n}::1`)).toHaveLength(
    connectionsOfWide - connectionsOfOne,
  );
  expect(come(entrance, 1, () => "2001:db8:2:1::1")).toHaveLength(1);
});

test("the program is told a word for an address, the same each time, and never the address", () => {
  const entrance = door.entrance("anyone");
  for (const address of ["203.0.113.7", "::ffff:203.0.113.7", "203.0.113.8"])
    expect(entrance.arrived(new PassThrough(), address)).toBe(true);
  const words = orders.flatMap((order) => (order.kind === "open" ? [order.address] : []));
  expect(words[0]).toMatch(/^[\w-]{43}$/);
  expect(words[1]).toBe(words[0]);
  expect(words[2]).not.toBe(words[0]);
  expect(JSON.stringify(orders)).not.toContain("203.0");
});

test.each<[Audience, string, boolean]>([
  ["here", "127.0.0.1", true],
  ["here", "100.64.0.1", false],
  ["network", "100.64.0.1", true],
  ["network", "203.0.113.7", false],
  ["network", "127.0.0.1", false],
  ["anyone", "203.0.113.7", true],
  ["anyone", "no address", false],
])("a way in for %s and a connection from %s: %s", (audience, address, isTaken) => {
  expect(door.entrance(audience).arrived(new PassThrough(), address)).toBe(isTaken);
  expect(door.connections).toBe(isTaken ? 1 : 0);
});

test("a way in that ended takes its connections along, and lets nobody through any more", async () => {
  const entrance = door.entrance("anyone");
  const other = door.entrance("network");
  const [gone] = come(entrance, 1, stranger) as [PassThrough];
  const [stays] = come(other, 1, () => "100.64.0.1") as [PassThrough];
  entrance.end();
  expect(gone.destroyed).toBe(true);
  expect(stays.destroyed).toBe(false);
  expect(come(entrance, 1, stranger)).toEqual([]);
  expect(come(other, 1, () => "100.64.0.1")).toHaveLength(1);
});

test("a connection on which nobody says anything ends, and one that is used stays", () => {
  const [quiet, used] = come(door.entrance("anyone"), 2, stranger) as [PassThrough, PassThrough];
  const connection = arrivedAs() + 1;
  for (let passed = 0; passed <= idleMs; passed += 5000) {
    clock.advance(5000);
    if (passed % 20_000 === 0) door.data(connection, Buffer.from("a"));
  }
  expect(quiet.destroyed).toBe(true);
  expect(used.destroyed).toBe(false);
});

test("a guest who sends without end is slowed for everybody and never held in memory", async () => {
  const socket = await guest();
  const all = 8 * bytesInASecond;
  socket.write(Buffer.alloc(all));
  await sleep(300);
  expect(received()).toBeLessThan(bytesInASecond + 1024 * 1024);
  expect(Math.max(...pieces.map(({ bytes }) => bytes))).toBeLessThanOrEqual(maxPieceBytes);
  await expect
    .poll(() => {
      clock.advance(100);
      return received();
    }, patient)
    .toBe(all);
});

test("nothing is read while the program does not read", async () => {
  const socket = await guest();
  reads = false;
  socket.write(Buffer.alloc(4 * bytesInASecond));
  await sleep(100);
  const before = received();
  expect(before).toBeLessThanOrEqual(1024 * 1024);
  clock.advance(5000);
  await sleep(50);
  expect(received()).toBe(before);
  reads = true;
  door.drained();
  await expect.poll(received, patient).toBeGreaterThan(before);
});

test("a program that sends more than a guest took is a violation", async () => {
  const socket = await guest();
  socket.pause();
  const connection = arrivedAs();
  expect(() => {
    for (let sent = 0; sent <= connectionWindow; sent += maxPieceBytes)
      door.data(connection, Buffer.alloc(maxPieceBytes));
  }).toThrow(Violation);
  expect(() => door.data(99, Buffer.alloc(1))).toThrow(Violation);
  expect(() => door.ended(99)).toThrow(Violation);
});

test("a program that sends without end is held", async () => {
  const socket = await guest();
  socket.resume();
  const connection = arrivedAs();
  for (let sent = 0; sent <= 9 * 1024 * 1024; sent += connectionWindow / 2) {
    door.data(connection, Buffer.alloc(connectionWindow / 2));
    await expect
      .poll(() => socket.bytesRead, { ...patient, interval: 1 })
      .toBe(sent + connectionWindow / 2);
  }
  expect(held).toEqual([true]);
  clock.advance(1000);
  expect(held).toEqual([true, false]);
});

test("an allowance pays back what it lent, and a clock set back gives nothing", () => {
  const allowance = new Allowance(clock, 100);
  expect(allowance.spend(300)).toBe(true);
  clock.advance(1000);
  expect(allowance.open).toBe(false);
  clock.time -= 60_000;
  expect(allowance.open).toBe(false);
  clock.advance(1500);
  expect(allowance.open).toBe(true);
});
