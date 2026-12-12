import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import type { TitleOptions } from "./adapter.ts";
import { claudeCodeAdapter } from "./claude-code.ts";
import { fakeAdapterWith } from "./fake-agent.ts";
import { isRunning } from "./test-session-server.ts";
import { MemoryProcesses, TestClock } from "./test-sessions.ts";
import { standIn, standInVersion } from "./test-setups.ts";
import { temporaryFolder } from "./test-support.ts";
import { TitleQueue } from "./title-queue.ts";

test("sleep expires hanging agents and all waiters without another send or answer", async ({
  onTestFinished,
}) => {
  const home = await temporaryFolder();
  const dataDir = join(home.path, "data");
  mkdirSync(dataDir);
  const clock = new TestClock();
  const processes = new MemoryProcesses();
  const logs: string[] = [];
  const answers: string[] = [];
  const queue = new TitleQueue({
    clock,
    dataDir,
    processes,
    environment: async () => ({ HOME: home.path, PATH: process.env.PATH ?? "" }),
    log: (line) => logs.push(line),
    apply: (_, title) => answers.push(title),
    fail: (error) => {
      throw error;
    },
  });
  onTestFinished(async () => {
    await queue.close();
    await home.remove();
  });
  const fake = fakeAdapterWith({ titleAnswer: "hang" });
  const claude = claudeCodeAdapter({ locate: () => standIn(standInVersion, "title-hang") });
  queue.add("fake", "First", clock.now(), fake);
  queue.add("claude", "Second", clock.now(), claude);
  for (let i = 0; i < 50; i++) queue.add(String(i), "Waiting", clock.now(), fake);
  const calls = join(home.path, "title-calls");
  await expect
    .poll(() => existsSync(calls) && readFileSync(calls, "utf8").trim().split("\n").length, {
      timeout: 10_000,
    })
    .toBe(2);
  const pids = [...processes.pids];
  expect(pids).toHaveLength(2);
  expect(pids.every(isRunning)).toBe(true);
  clock.jump(125_000);
  clock.advance(30_000);
  expect(logs.filter((line) => line.endsWith("timed out"))).toHaveLength(52);
  await expect.poll(() => processes.pids.size, { timeout: 5000 }).toBe(0);
  expect(pids.some(isRunning)).toBe(false);
  await expect.poll(() => readdirSync(dataDir)).toEqual([]);
  expect(readFileSync(calls, "utf8").trim().split("\n")).toHaveLength(2);
  expect(answers).toEqual([]);
  expect(clock.pending).toBe(0);
}, 20_000);

test("titles and proposals share FIFO slots, expire from arrival and hold slots through cleanup", async ({
  onTestFinished,
}) => {
  const home = await temporaryFolder();
  const clock = new TestClock();
  const started: string[] = [];
  const applied: string[] = [];
  const running = new Map<string, { signal: AbortSignal; finish: (value: string) => void }>();
  const queue = new TitleQueue({
    clock,
    dataDir: home.path,
    processes: new MemoryProcesses(),
    environment: async () => ({ HOME: home.path }),
    log: () => {},
    apply: (_, text) => applied.push(text),
    fail: (e) => {
      throw e;
    },
  });
  onTestFinished(async () => {
    for (const job of running.values()) job.finish("");
    await queue.close();
    await home.remove();
  });
  const adapter = fakeAdapterWith({});
  const write: NonNullable<typeof adapter.title> = ({ text, signal }) =>
    new Promise((resolve) => {
      started.push(text);
      running.set(text, { signal, finish: resolve });
      if (signal.aborted) resolve("");
    });
  const sent = clock.now();
  clock.advance(30_000);
  queue.add("s", "title", clock.now(), { ...adapter, title: write });
  const long = "x".repeat(60000);
  const first = queue.pullRequest(long, sent, write);
  const second = queue.pullRequest("second", clock.now(), write);
  const waiters = Array.from({ length: 49 }, () => queue.pullRequest("expired", sent, write));
  expect(await queue.pullRequest("full", clock.now(), write)).toBeUndefined();
  await expect.poll(() => started.length).toBe(2);
  expect(running.has(long)).toBe(true);
  clock.advance(89_999);
  expect(running.get(long)?.signal.aborted).toBe(false);
  clock.advance(1);
  expect(running.get(long)?.signal.aborted).toBe(true);
  expect(await first).toBeUndefined();
  expect((await Promise.all(waiters)).every((value) => value === undefined)).toBe(true);
  expect(started).toHaveLength(2);
  const third = queue.pullRequest("third", clock.now(), write);
  running.get(long)?.finish("late");
  await expect.poll(() => started[2]).toBe("second");
  running.get("second")?.finish('{"title":"raw"}');
  expect(await second).toBe('{"title":"raw"}');
  await expect.poll(() => started[3]).toBe("third");
  running.get("title")?.finish("Title: Task.");
  await expect.poll(() => applied).toEqual(["Task"]);
  clock.jump(121_000);
  const fresh = queue.pullRequest("fresh", clock.now(), async () => "ready");
  expect(await third).toBeUndefined();
  expect(await fresh).toBe("ready");
  running.get("third")?.finish("late");
  await queue.close();
  expect(await queue.pullRequest("closed", clock.now(), write)).toBeUndefined();
  expect(clock.pending).toBe(0);
});

test("arrival after sleep frees all fifty waiting places and closing settles every proposal", async ({
  onTestFinished,
}) => {
  const home = await temporaryFolder();
  const clock = new TestClock();
  const queue = new TitleQueue({
    clock,
    dataDir: home.path,
    processes: new MemoryProcesses(),
    environment: async () => ({ HOME: home.path }),
    log: () => {},
    apply: () => {},
    fail: (error) => {
      throw error;
    },
  });
  onTestFinished(async () => {
    await queue.close();
    await home.remove();
  });
  const started: string[] = [];
  const write = ({ text, signal }: TitleOptions) =>
    new Promise<string>((resolve) => {
      started.push(text);
      signal.addEventListener("abort", () => resolve("late"), { once: true });
    });
  const elapsed = Array.from({ length: 52 }, () => queue.pullRequest("old", clock.now(), write));
  await expect.poll(() => started.length).toBe(2);
  clock.jump(120_000);
  const fresh = queue.pullRequest("fresh", clock.now(), write);
  await expect.poll(() => started).toEqual(["old", "old", "fresh"]);
  expect(await Promise.all(elapsed)).toEqual(Array(52).fill(undefined));
  const other = queue.pullRequest("other", clock.now(), write);
  const waiting = queue.pullRequest("waiting", clock.now(), write);
  await expect.poll(() => started.at(-1)).toBe("other");
  await queue.close();
  expect(await Promise.all([fresh, other, waiting])).toEqual([undefined, undefined, undefined]);
  expect(started).not.toContain("waiting");
  expect(readdirSync(home.path)).toEqual([]);
  expect(clock.pending).toBe(0);
});
