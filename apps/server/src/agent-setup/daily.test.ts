import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vite-plus/test";
import { memoryDatabase } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { DailyUpdates } from "./daily.ts";
import { setupAdapter } from "./test-adapter.ts";

const day = 86_400_000;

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
    removed: () => false,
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

test("a restart between updates resumes with the next agent", async () => {
  const clock = new TestClock();
  const attempt = vi.fn(async (_agent: string) => true);
  const options = {
    db: memoryDatabase(),
    clock,
    attempt,
    home: "/nonexistent/home",
    adapters: [setupAdapter, { ...setupAdapter, id: "other" }],
    enabled: () => true,
    removed: () => false,
    busy: () => false,
  };
  for (let i = 0; i < 3; i++) {
    const updates = new DailyUpdates(options);
    updates.schedule();
    clock.advance(60_000);
    await Promise.resolve();
    updates.close();
  }
  expect(attempt.mock.calls).toEqual([[setupAdapter.id], ["other"]]);
});

test.each([
  { name: "older history keeps the daily pause", remaining: undefined, calls: [] },
  {
    name: "a saved queue skips agents the server no longer offers",
    remaining: ["removed", setupAdapter.id],
    calls: [[setupAdapter.id]],
  },
])("$name", async ({ remaining, calls }) => {
  const db = memoryDatabase();
  const clock = new TestClock();
  db.prepare("INSERT INTO settings(name,value) VALUES ('agentUpdateHistory',?)").run(
    JSON.stringify({ last: clock.now(), failures: [], remaining }),
  );
  const attempt = vi.fn(async (_agent: string) => true);
  const updates = new DailyUpdates({
    db,
    clock,
    attempt,
    home: "/nonexistent/home",
    adapters: [setupAdapter],
    enabled: () => true,
    removed: () => false,
    busy: () => false,
  });
  updates.schedule();
  clock.advance(60_000);
  await Promise.resolve();
  expect(attempt.mock.calls).toEqual(calls);
  updates.close();
});

test("a removed agent is skipped, and one that is added back is not", async () => {
  const removed = new Set([setupAdapter.id, "third"]);
  const clock = new TestClock();
  const attempt = vi.fn(async (_agent: string) => true);
  const updates = new DailyUpdates({
    db: memoryDatabase(),
    clock,
    attempt,
    home: "/nonexistent/home",
    adapters: ["", "other", "third"].map((id) => ({ ...setupAdapter, id: id || setupAdapter.id })),
    enabled: () => true,
    removed: (agent) => removed.has(agent),
    busy: () => false,
  });
  updates.schedule();
  clock.advance(60_000);
  await vi.waitFor(() => expect(attempt.mock.calls).toEqual([["other"]]));
  removed.delete(setupAdapter.id);
  clock.advance(day);
  await vi.waitFor(() => expect(attempt.mock.calls).toEqual([["other"], [setupAdapter.id]]));
  updates.close();
});
