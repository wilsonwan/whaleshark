import { expect, test } from "vite-plus/test";
import { TestClock } from "../test-sessions.ts";
import { betweenConnectionsMs, ComputerLimits, connectionsAtOnce, Share } from "./share.ts";

const limits = { atOnce: 4 * 1024 * 1024, perSecond: 512 * 1024 };
const burstMs = (limits.atOnce / limits.perSecond) * 1000;

test("a flood of connections owes one burst at most", () => {
  const clock = new TestClock();
  const computer = new ComputerLimits(clock, limits);
  let wait = 0;
  for (let n = 0; n < 20_000; n++) wait = computer.connect();
  expect(wait).toBe(burstMs);
  clock.advance(burstMs);
  expect(computer.connect()).toBeLessThan(1000);
});

test("a connection adds nothing to a debt that is over one burst, and takes nothing off it", () => {
  const clock = new TestClock();
  const computer = new ComputerLimits(clock, limits);
  const owed = computer.share.take(4 * limits.atOnce, 0);
  expect(owed).toBe(3 * burstMs);
  expect(computer.connect()).toBe(owed);
});

test("the pace of connections stays when the debt is small", () => {
  const clock = new TestClock();
  const computer = new ComputerLimits(clock, limits);
  for (let n = 0; n < connectionsAtOnce; n++) {
    expect(computer.connect()).toBe(0);
    computer.reads();
  }
  expect(computer.connect()).toBe(betweenConnectionsMs);
});

test("bytes that were taken are owed in full", () => {
  const share = new Share(new TestClock(), limits);
  expect(share.take(limits.atOnce, 0)).toBe(0);
  expect(share.take(2 * limits.atOnce, 0)).toBe(2 * burstMs);
});
