import { once } from "node:events";
import { connect, type Socket } from "node:net";
import { Duplex, PassThrough } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { TestClock } from "../test-sessions.ts";
import type { Audience } from "./addresses.ts";
import { Allowance, newcomers, ofOne, ofStrangers, ofWide } from "./bounds.ts";
import { Door, idleMs, Violation, type Entrance } from "./door.ts";
import { LocalWay } from "./local-way.ts";
import { connectionWindow, maxPieceBytes, type Order } from "./program/wire.ts";

let door: Door;
let way: LocalWay;
let clock: TestClock;
let orders: Order[];
let pieces: { connection: number; bytes: number }[];
let reads: boolean;
let port: number;
const sockets: Socket[] = [];
const patient = { timeout: 4000, interval: 5 };

beforeEach(async () => {
  clock = new TestClock();
  orders = [];
  pieces = [];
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

test("it takes only so many connections in a second, and holds only so many", () => {
  const entrance = door.entrance("anyone");
  const { atOnce, aSecond } = newcomers;
  expect(come(entrance, 500, stranger)).toHaveLength(atOnce);
  clock.advance(1000);
  expect(come(entrance, 500, (n) => stranger(1000 + n))).toHaveLength(aSecond);
  for (let second = 0; second < 20; second++) {
    clock.advance(1000);
    come(entrance, 60, (n) => stranger(2000 + second * 100 + n));
  }
  expect(door.connections).toBe(ofStrangers.most);
});

test("strangers take nothing of what is there for the addresses of guests", () => {
  const entrance = door.entrance("anyone");
  const home = () => "203.0.113.7";
  come(entrance, 2, home);
  door.linked("kite");
  door.guest(arrivedAs(), "kite");
  expect(() => door.guest(arrivedAs(), "kite")).toThrow(Violation);
  for (let second = 0; second < 20; second++) {
    come(entrance, 500, (n) => stranger(second * 500 + n));
    clock.advance(1000);
  }
  come(entrance, 500, (n) => stranger(20_000 + n));
  expect(door.connections).toBe(ofStrangers.most + 2);
  expect(come(entrance, 10, home)).toHaveLength(10);
  expect(orders.at(-1)).toMatchObject({ kind: "open", guest: true });
  expect(() => door.guest(99_999, "kite")).toThrow(Violation);
});

test("an address with a right key is still a guest's after many others came and went", () => {
  const entrance = door.entrance("anyone");
  const visit = (address: string) => {
    expect(come(entrance, 1, () => address)).toHaveLength(1);
    const last = orders.at(-1);
    if (last?.kind !== "open") throw new Error("Nobody arrived");
    clock.advance(100);
    return last;
  };
  const home = visit("203.0.113.7");
  door.linked("kite");
  door.guest(home.connection, "kite");
  door.ended(home.connection);
  for (let n = 0; n < 1100; n++) door.ended(visit(stranger(n)).connection);
  expect(visit("203.0.113.7").guest).toBe(true);
});

test("an address is a stranger's again once the last link that made it known ended", () => {
  const entrance = door.entrance("anyone");
  const last = () => orders.flatMap((order) => (order.kind === "open" ? [order] : [])).at(-1);
  const comes = () => {
    expect(come(entrance, 1, () => "203.0.113.7")).toHaveLength(1);
    return last() as Extract<Order, { kind: "open" }>;
  };
  for (const link of ["kite", "boat"]) {
    door.linked(link);
    door.guest(comes().connection, link);
  }
  expect(comes().guest).toBe(true);
  door.unlinked("kite");
  expect(comes().guest).toBe(true);
  door.unlinked("boat");
  const { guest: isGuest, connection } = comes();
  expect(isGuest).toBe(false);
  door.guest(connection, "boat");
  expect(comes().guest).toBe(false);
  come(entrance, 5000, stranger);
  for (let second = 0; second < 20; second++) {
    clock.advance(1000);
    come(entrance, 200, (n) => stranger(5000 + second * 200 + n));
  }
  expect(door.connections).toBe(ofStrangers.most);
});

test("who comes seldom does not wait behind those who connect and hang up without end", () => {
  const entrance = door.entrance("anyone");
  for (let passed = 0; passed < 5000; passed += 100) {
    const came = come(entrance, 200, (n) => stranger(n % 20));
    for (const order of orders.splice(0)) if (order.kind === "open") door.ended(order.connection);
    if (passed > 2000) {
      expect(came.length).toBeLessThan(20);
      expect(come(entrance, 1, () => stranger(1000 + passed))).toHaveLength(1);
    }
    clock.advance(100);
  }
});

test("one address has its own bounds, which come before those for all", () => {
  const entrance = door.entrance("anyone");
  expect(come(entrance, 500, () => "203.0.113.7")).toHaveLength(ofOne.most);
  expect(come(entrance, 20, stranger)).toHaveLength(20);
  const open: number[] = orders.flatMap((order) =>
    order.kind === "open" ? [order.connection] : [],
  );
  /** Ends one connection and lets the next come, until the next is refused. */
  function replaced(): number {
    for (let count = 0; ; count++) {
      door.ended(open.shift() as number);
      if (!come(entrance, 1, () => "::ffff:203.0.113.7").length) return count;
    }
  }
  expect(ofOne.most + replaced()).toBe(ofOne.arrivals.atOnce);
  clock.advance(1000);
  expect(replaced()).toBe(ofOne.arrivals.aSecond);
});

test("an IPv6 address counts with its /64, and with a wider bound with its /48", () => {
  const entrance = door.entrance("anyone");
  expect(come(entrance, 60, (n) => `2001:db8:1:1::${n + 1}`)).toHaveLength(ofOne.most);
  clock.advance(10_000);
  expect(come(entrance, 190, (n) => `2001:db8:1:${100 + n}::1`)).toHaveLength(
    ofWide.most - ofOne.most,
  );
  expect(come(entrance, 1, () => "2001:db8:2:1::1")).toHaveLength(1);
  const [first, other] = orders
    .flatMap((order) => (order.kind === "open" ? [order] : []))
    .slice(-2);
  expect(first?.wide).toMatch(/^[\w-]{43}$/);
  expect(other?.wide).not.toBe(first?.wide);
});

test("the devices of the person's network count each for itself", () => {
  const entrance = door.entrance("network");
  const taken = come(entrance, 190, (n) => `fd7a:115c:a1e0::${(n + 1).toString(16)}`);
  expect(taken).toHaveLength(190);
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

/** Somebody of whom a test sees both directions. */
class Visitor extends Duplex {
  readonly connection: number;
  got = 0;

  constructor(entrance: Entrance, address: string) {
    super({ readableHighWaterMark: maxPieceBytes });
    if (!entrance.arrived(this, address)) throw new Error("Nobody arrived");
    const last = orders.at(-1);
    this.connection = last?.kind === "open" ? last.connection : 0;
  }

  #left = 0;
  sends(bytes: number): void {
    this.#left += bytes;
    this._read();
  }

  override _read(): void {
    const next = Math.min(this.#left, maxPieceBytes);
    this.#left -= next;
    if (next) this.push(Buffer.alloc(next));
  }

  override _write(chunk: Buffer, _encoding: string, done: () => void): void {
    this.got += chunk.length;
    done();
  }
}
const receivedOf = ({ connection }: Visitor) =>
  pieces.reduce((sum, piece) => sum + (piece.connection === connection ? piece.bytes : 0), 0);
const megabyte = 1024 * 1024;

test("a visitor who sends without end is slowed and never held in memory", async () => {
  const socket = await guest();
  const { atOnce, aSecond } = ofOne.bytesIn;
  socket.write(Buffer.alloc(megabyte));
  await sleep(200);
  expect(received()).toBeLessThan(atOnce + 128 * 1024);
  expect(Math.max(...pieces.map(({ bytes }) => bytes))).toBeLessThanOrEqual(maxPieceBytes);
  for (let second = 0; second < megabyte / aSecond; second++) {
    clock.advance(1000);
    await sleep(5);
  }
  await expect.poll(received, patient).toBe(megabyte);
});

test("a busy visitor waits alone, and each of its own connections has its turn", async () => {
  const entrance = door.entrance("anyone");
  const busy = Array.from({ length: 4 }, () => new Visitor(entrance, "203.0.113.7"));
  for (const visitor of busy) visitor.sends(megabyte);
  await sleep(20);
  const other = new Visitor(entrance, "203.0.113.8");
  other.sends(1000);
  await sleep(5);
  expect(receivedOf(other)).toBe(1000);
  const before = busy.map(receivedOf);
  for (let passed = 0; passed < 200; passed++) {
    clock.advance(100);
    await sleep(0);
  }
  for (const [index, visitor] of busy.entries())
    expect(receivedOf(visitor)).toBeGreaterThan((before[index] as number) + 100 * 1024);
});

test("a visitor with little to say does not wait while many others send without end", async () => {
  const entrance = door.entrance("anyone");
  const busy = Array.from({ length: 60 }, (_, n) => new Visitor(entrance, stranger(n)));
  for (const visitor of busy) visitor.sends(megabyte);
  await sleep(50);
  const paused = received();
  await sleep(20);
  expect(received()).toBe(paused);
  expect(paused).toBeLessThan(60 * 200 * 1024);
  const other = new Visitor(entrance, "203.0.113.8");
  other.sends(1000);
  await sleep(5);
  expect(receivedOf(other)).toBe(1000);
});

async function askedByEight(entrance: Entrance): Promise<Visitor[]> {
  const others = Array.from({ length: 8 }, (_, n) => new Visitor(entrance, stranger(n)));
  for (const visitor of others) visitor.sends(100);
  await sleep(5);
  for (const visitor of others) expect(receivedOf(visitor)).toBe(100);
  return others;
}

test("while the program has much to answer, a stranger's address asks one thing at a time", async () => {
  const entrance = door.entrance("anyone");
  const [first] = await askedByEight(entrance);
  const next = new Visitor(entrance, stranger(0));
  const other = new Visitor(entrance, "203.0.113.8");
  next.sends(100);
  other.sends(100);
  await sleep(5);
  expect(receivedOf(next)).toBe(0);
  expect(receivedOf(other)).toBe(100);
  door.data(first?.connection as number, Buffer.alloc(10));
  clock.advance(100);
  await sleep(5);
  expect(receivedOf(next)).toBe(100);
});

test("connections that came before the program had much to answer wait too", async () => {
  const entrance = door.entrance("anyone");
  const early = new Visitor(entrance, stranger(0));
  await askedByEight(entrance);
  early.sends(100);
  await sleep(5);
  expect(receivedOf(early)).toBe(0);
});

test("a guest never waits for what the program has to answer to strangers", async () => {
  const entrance = door.entrance("anyone");
  const home = "203.0.113.7";
  const guests = [new Visitor(entrance, home), new Visitor(entrance, home)];
  door.linked("kite");
  door.guest(guests[0]?.connection as number, "kite");
  await askedByEight(entrance);
  for (const visitor of guests) visitor.sends(100);
  await sleep(5);
  expect(guests.map(receivedOf)).toEqual([100, 100]);
});

test("requests that stay unanswered hold nobody back for longer than a second", async () => {
  const entrance = door.entrance("anyone");
  await askedByEight(entrance);
  const next = new Visitor(entrance, stranger(0));
  next.sends(100);
  await sleep(5);
  expect(receivedOf(next)).toBe(0);
  clock.advance(1100);
  await sleep(5);
  expect(receivedOf(next)).toBe(100);
});

test("what goes out has bounds for each address, and one that waits is not cut short", async () => {
  const entrance = door.entrance("anyone");
  const { atOnce } = ofOne.bytesOut;
  const busy = Array.from({ length: 30 }, () => new Visitor(entrance, "203.0.113.7"));
  for (const { connection } of busy)
    for (let sent = 0; sent < connectionWindow; sent += maxPieceBytes)
      door.data(connection, Buffer.alloc(maxPieceBytes));
  for (const { connection } of busy) door.ended(connection);
  const got = () => busy.reduce((sum, visitor) => sum + visitor.got, 0);
  expect(got()).toBeLessThanOrEqual(atOnce + maxPieceBytes);
  const other = new Visitor(entrance, "203.0.113.8");
  door.data(other.connection, Buffer.alloc(1000));
  expect(other.got).toBe(1000);
  expect(() => door.data(busy[29]?.connection as number, Buffer.alloc(1))).toThrow(Violation);
  clock.advance(1000);
  clock.advance(1000);
  expect(got()).toBe(30 * connectionWindow);
  await expect.poll(() => busy.every(({ writableEnded }) => writableEnded), patient).toBe(true);
  expect(door.connections).toBe(1);
});

test("strangers who read much share one bound, and who reads little does not wait for it", async () => {
  const entrance = door.entrance("anyone");
  const busy = Array.from({ length: 128 }, (_, n) => new Visitor(entrance, stranger(n % 16)));
  for (const { connection } of busy)
    for (let sent = 0; sent < connectionWindow; sent += maxPieceBytes)
      door.data(connection, Buffer.alloc(maxPieceBytes));
  const got = () => busy.reduce((sum, visitor) => sum + visitor.got, 0);
  expect(got()).toBeLessThan(9 * megabyte);
  const other = new Visitor(entrance, "203.0.113.8");
  door.data(other.connection, Buffer.alloc(1000));
  expect(other.got).toBe(1000);
  for (let second = 0; second < 5; second++) clock.advance(1000);
  expect(got()).toBe(16 * megabyte);
});

test("nothing is read while the program does not read", async () => {
  const socket = await guest();
  reads = false;
  socket.write(Buffer.alloc(2 * megabyte));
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

test("a connection that is over makes room, first the one that was served the longest ago", () => {
  const entrance = door.entrance("anyone");
  const visitors = Array.from({ length: ofOne.most }, () => new Visitor(entrance, "203.0.113.7"));
  clock.advance(10_000);
  expect(come(entrance, 1, () => "203.0.113.7")).toHaveLength(0);
  for (let sent = 0; sent < connectionWindow; sent += maxPieceBytes)
    for (const { connection } of visitors) door.data(connection, Buffer.alloc(maxPieceBytes));
  const over = visitors.slice(-3);
  for (const { connection } of over.toReversed()) door.ended(connection);
  expect(door.connections).toBe(ofOne.most);
  expect(come(entrance, 2, () => "203.0.113.7")).toHaveLength(2);
  expect(over.map(({ destroyed }) => destroyed)).toEqual([true, true, false]);
  expect(visitors.slice(0, -3).some(({ destroyed }) => destroyed)).toBe(false);
  expect(door.connections).toBe(ofOne.most);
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
