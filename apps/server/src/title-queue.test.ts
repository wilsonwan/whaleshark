import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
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
