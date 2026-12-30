import { plainText } from "./clean-text.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect, vi } from "vite-plus/test";
import { piAdapter } from "./pi.ts";
import { piStandIn } from "./test-setups.ts";
import { TitleQueue } from "./title-queue.ts";
import { TestClock } from "./test-sessions.ts";
import { useSessionServers, home, dataDir, root, isRunning } from "./test-session-server.ts";

useSessionServers();

const adapter = (scenario: string) => piAdapter(() => piStandIn(undefined, 0, scenario));
function calls(): {
  pid: number;
  folder: string;
  model?: string;
  thinkingLevel?: string;
  points?: number;
  args?: string[];
}[] {
  const path = join(home, "title-calls");
  return existsSync(path)
    ? readFileSync(path, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
}
function write(scenario: string, version?: string) {
  return piAdapter(() => piStandIn(version, 0, scenario)).title!({
    clean: plainText,
    text: "🐋".repeat(2000) + "!",
    env: { HOME: home },
    folder: root,
    signal: AbortSignal.timeout(5000),
    processes: { add() {}, remove() {} },
  });
}

test("a Pi below the minimum version never starts a title", async () => {
  await expect(write("normal", "1.8.0")).rejects.toThrow("older than 1.10.0");
  expect(calls()).toHaveLength(0);
});

test("a title runs Pi isolated, accepts unicode output and counts code points", async () => {
  expect(await write("unicode")).toBe("🐋".repeat(10000));
  const [call] = calls();
  expect(calls()).toHaveLength(1);
  expect(call).toMatchObject({
    points: 2000,
    model: "example/vision",
    thinkingLevel: "off",
    args: [
      "--mode",
      "rpc",
      "--no-session",
      "--no-tools",
      "--no-extensions",
      "--no-mcp",
      "--no-skills",
      "--no-prompt-templates",
      "--no-context-files",
      "--no-approve",
    ],
  });
  expect(isRunning(call!.pid)).toBe(false);
});

test("custom title preferences leave the quoted message on its own line", async () => {
  const text = 'Fix "search"\nNow';
  const answer = await adapter("normal").title!({
    clean: plainText,
    text,
    instructions: "Use uppercase.\nKeep punctuation.",
    env: { HOME: home },
    folder: root,
    signal: AbortSignal.timeout(5000),
    processes: { add() {}, remove() {} },
  });
  expect(answer).toBe('Task Fix "search" Now');
  expect(calls()).toEqual([expect.objectContaining({ points: text.length })]);
});

test("Pi checks and applies a title model and level before prompting", async () => {
  const writeTitle = (model: string, thinkingLevel: string) =>
    adapter("normal").title!({
      clean: plainText,
      text: "First",
      model,
      thinkingLevel,
      env: { HOME: home },
      folder: root,
      signal: AbortSignal.timeout(5000),
      processes: { add() {}, remove() {} },
    });
  await expect(writeTitle("other/missing", "high")).rejects.toThrow();
  await expect(writeTitle("example/plain", "high")).rejects.toThrow();
  expect(await writeTitle("other/reason/v2", "high")).toContain("Task ");
  expect(calls()).toEqual([
    expect.objectContaining({ model: "other/reason/v2", thinkingLevel: "high" }),
  ]);
});

test("a title uses the default model and its lowest offered level when it has no off", async () => {
  expect(await write("no-off")).toContain("Task ");
  const [call] = calls();
  expect(calls()).toHaveLength(1);
  expect(call).toMatchObject({ model: "example/vision", thinkingLevel: "low" });
  expect(call.model).not.toBe("other/reason/v2");
});

test("a level event at the asked level is allowed, and another level fails the title", async () => {
  expect(await write("no-off-same-level")).toContain("Task ");
  expect(calls().at(-1)).toMatchObject({ model: "example/vision", thinkingLevel: "low" });
  await expect(write("no-off-level-change")).rejects.toThrow("Pi could not write a title.");
});

test("a branch name is asked for like a title", async () => {
  const name = await adapter("early").branchName!({
    clean: plainText,
    text: "Add search",
    instructions: "Name a branch for the message.",
    env: { HOME: home },
    folder: root,
    signal: AbortSignal.timeout(5000),
    processes: { add() {}, remove() {} },
  });
  expect(name).toBe("Task Add search");
  expect(calls()).toHaveLength(1);
});

test.each(["no-default", "late-dialog", "bad-text", "aborted", "error", "length", "late-level"])(
  "title fails on %s",
  async (scenario) => {
    await expect(write(scenario)).rejects.toThrow();
    if (scenario === "late-dialog") expect(existsSync(join(home, "title-cancelled"))).toBe(true);
    expect(calls()).toHaveLength(scenario === "no-default" ? 0 : 1);
  },
);

test("a title and a branch name leave Pi's saved defaults alone", async () => {
  const settings = join(home, ".pi/agent/settings.json");
  mkdirSync(join(home, ".pi/agent"), { recursive: true });
  writeFileSync(settings, '{"defaultProvider":"example","defaultModel":"vision"}');
  expect(await write("normal")).toContain("Task ");
  const name = await adapter("semantic").branchName!({
    clean: plainText,
    text: "Add search",
    instructions: "Name a branch for the message.",
    env: { HOME: home },
    folder: root,
    signal: AbortSignal.timeout(5000),
    processes: { add() {}, remove() {} },
  });
  expect(name).toBe("feat/add-search");
  expect(readFileSync(settings, "utf8")).toBe(
    '{"defaultProvider":"example","defaultModel":"vision"}',
  );
  expect(calls()).toMatchObject([
    { model: "example/vision", thinkingLevel: "off" },
    { model: "example/vision", thinkingLevel: "off" },
  ]);
});

test("the queue ends a hung title at the deadline from send", async () => {
  mkdirSync(dataDir);
  const clock = new TestClock();
  const logs: string[] = [];
  const queue = new TitleQueue({
    clock,
    environment: async () => ({ HOME: home }),
    dataDir,
    processes: { add() {}, remove() {} },
    log: (line) => logs.push(line),
    apply: () => {
      throw new Error("late title");
    },
    fail: (error) => {
      throw error;
    },
  });
  try {
    queue.add("s", "private", clock.now() - 50000, adapter("hang"));
    const call = await vi.waitFor(
      () => {
        const [call] = calls();
        expect(call).toBeDefined();
        return call!;
      },
      { timeout: 5000, interval: 5 },
    );
    clock.advance(69999);
    expect(isRunning(call.pid)).toBe(true);
    expect(logs).toEqual([]);
    clock.advance(1);
    expect(logs).toEqual(["The title of session s timed out"]);
    await vi.waitFor(() => expect(existsSync(call.folder)).toBe(false), { interval: 5 });
    expect(isRunning(call.pid)).toBe(false);
  } finally {
    await queue.close();
  }
});
