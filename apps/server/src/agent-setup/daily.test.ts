import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vite-plus/test";
import { memoryDatabase } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { DailyUpdates } from "./daily.ts";
import { setupAdapter } from "./test-adapter.ts";

test("a restart keeps the daily limit and the failed version on that computer alone", async () => {
  const db = memoryDatabase();
  const clock = new TestClock();
  const attempt = vi.fn(async () => true);
  const options = {
    db,
    clock,
    attempt,
    home: "/nonexistent/home",
    adapters: [setupAdapter],
    enabled: () => true,
    busy: () => false,
  };
  const first = new DailyUpdates(options);
  first.schedule();
  clock.advance(60_000);
  await Promise.resolve();
  expect(attempt).toHaveBeenCalledTimes(1);
  const failure = {
    agent: setupAdapter.id,
    action: "install" as const,
    id: randomUUID(),
    state: "failed" as const,
    check: "outdated" as const,
    started: clock.now(),
    ended: clock.now(),
    exitCode: 1,
    reason: "No space.",
    log: "Disk full.\n",
  };
  first.ended(failure, "1", true);
  first.close();
  const next = new DailyUpdates(options);
  expect(next.failures).toEqual([failure]);
  expect(next.failed(setupAdapter.id, "1")).toBe(true);
  expect(next.failed(setupAdapter.id, "2")).toBe(false);
  const other = new DailyUpdates({ ...options, db: memoryDatabase() });
  expect(other.failures).toEqual([]);
  next.schedule();
  clock.advance(86_399_999);
  expect(attempt).toHaveBeenCalledTimes(1);
  clock.advance(1);
  expect(attempt).toHaveBeenCalledTimes(2);
  next.close();
});
