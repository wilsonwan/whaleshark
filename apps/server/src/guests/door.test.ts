import { once } from "node:events";
import { connect, type Socket } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { TestClock } from "../test-sessions.ts";
import { Allowance, bytesInASecond, connectionsASecond, Door, Violation } from "./door.ts";
import { connectionWindow, maxConnections, maxPieceBytes, type Order } from "./program/wire.ts";

let door: Door;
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
  port = await door.listen(0);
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
  door.close();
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

test("it holds only so many connections and takes only so many in a second", async () => {
  const settled = (kept: number) =>
    expect
      .poll(() => sockets.filter(({ closed }) => closed).length, patient)
      .toBe(sockets.length - kept);
  for (let n = 0; n < maxConnections * 3; n++) arrive().resume();
  await settled(maxConnections);
  expect(door.connections).toBe(maxConnections);
  const closed = () => orders.filter((order) => order.kind === "close");
  for (const socket of sockets.splice(0)) socket.destroy();
  await expect.poll(() => closed().length, patient).toBe(maxConnections);
  for (const { connection } of closed()) door.ended(connection);
  expect(door.connections).toBe(0);
  for (let n = 0; n < maxConnections; n++) arrive().resume();
  await settled(0);
  expect(door.connections).toBe(0);
  sockets.splice(0);
  clock.advance(1000);
  for (let n = 0; n < maxConnections; n++) arrive().resume();
  await settled(connectionsASecond);
  expect(door.connections).toBe(connectionsASecond);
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
