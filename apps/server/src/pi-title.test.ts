import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test, expect, vi } from "vite-plus/test";
import { piAdapter } from "./pi.ts";
import { titleModel } from "./pi-models.ts";
import { piStandIn } from "./test-setups.ts";
import { TitleQueue } from "./title-queue.ts";
import { TestClock } from "./test-sessions.ts";
import {
  useSessionServers,
  home,
  dataDir,
  root,
  start,
  connect,
  startSession,
  timeline,
  turn,
  entityData,
  stop,
  isRunning,
} from "./test-session-server.ts";

useSessionServers();

test("prices use output, input, then Pi order on the initial provider", () => {
  const model = { provider: "p", id: "default" };
  const row = (id: string, output: unknown, input: unknown) => ({
    provider: "p",
    id,
    cost: { output, input },
  });
  const rows = [row("high", 2, 0), row("cheaper", 1, 8), row("first", 1, 2), row("tie", 1, 2)];
  expect(titleModel({ model }, rows)).toBe("p/first");
  const image = { ...row("picture", 0, 0), input: ["image"] };
  expect(titleModel({ model }, [image, { ...rows[0], input: ["image", "text"] }])).toBe("p/high");
  const invalid: unknown[] = [
    image,
    { ...image, input: [] },
    { ...image, input: "text" },
    null,
    model,
    { ...row("free", 0, 0), provider: "other" },
    row("x".repeat(99), 0, 0),
    row("", 0, 0),
    row("bad name", 0, 0),
  ];
  for (const price of [-1, NaN, Infinity, "0", null, undefined])
    invalid.push(row("bad", price, 0), row("bad", 0, price));
  expect(titleModel({ model }, invalid)).toBeUndefined();
  const id = "x".repeat(98);
  expect(titleModel({ model }, [...invalid, row(id, 0, 0)])).toBe("p/" + id);
  expect(titleModel({}, rows)).toBeUndefined();
});

const adapter = (scenario: string) => piAdapter(() => piStandIn(undefined, 0, scenario));
function calls(): { pid: number; folder: string }[] {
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

test.each(["early", "unicode"])(
  "a started title accepts %s output and counts code points",
  async (scenario) => {
    const title = await write(scenario);
    expect(title).toBe(scenario === "early" ? "Task " + "🐋".repeat(2000) : "🐋".repeat(10000));
    expect(calls()).toMatchObject([{ points: 2000 }]);
  },
);

test("a branch name is asked for like a title", async () => {
  const name = await adapter("early").branchName!({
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

test.each([
  "unconfirmed",
  "level-change",
  "late-dialog",
  "late-bad-dialog",
  "late-retry",
  "late-level",
  "unpriced",
  "no-default",
  "bad-text",
  "missing-text",
  "no-text",
  "bad-dialog",
  "refused",
  "retry",
  "aborted",
  "error",
])("title fails on %s", async (scenario) => {
  await expect(write(scenario)).rejects.toThrow();
  if (scenario === "late-dialog") expect(existsSync(join(home, "title-cancelled"))).toBe(true);
  expect(calls()).toHaveLength(
    ["unconfirmed", "unpriced", "no-default", "level-change"].includes(scenario) ? 0 : 1,
  );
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
      { timeout: 5000 },
    );
    clock.advance(69999);
    expect(isRunning(call.pid)).toBe(true);
    expect(logs).toEqual([]);
    clock.advance(1);
    expect(logs).toEqual(["The title of session s timed out"]);
    await vi.waitFor(() => expect(existsSync(call.folder)).toBe(false));
    expect(isRunning(call.pid)).toBe(false);
  } finally {
    await queue.close();
  }
});

test.each(["normal", "long", "empty", "failure", "dialog", "hang", "unpriced"])(
  "the server handles a %s Pi title independently of the turn",
  async (answer) => {
    const server = await start("titles-" + answer);
    const client = await connect();
    const session = await startSession(client, "pi");
    const original = "Describe the meeting";
    expect(await turn(client, session, original)).toBe("done");
    if (answer === "normal" || answer === "long") {
      await expect
        .poll(async () => (await entityData(client, "session", session)).title, { timeout: 10000 })
        .toBe(answer === "normal" ? "Task " + original : "Fix the build");
    } else {
      if (answer === "hang") await expect.poll(() => calls().length, { timeout: 10000 }).toBe(1);
      else await server.waitForLog(/could not write the title|gave an empty title/);
      expect((await entityData(client, "session", session)).title).toBe(original);
    }
    expect(await turn(client, session, "another")).toBe("done");
    if (answer === "dialog") {
      const { models } = await client.client.call("agents.models", { agent: "pi" });
      expect(models.length).toBeGreaterThan(0);
      expect(existsSync(join(home, "listing-cancelled"))).toBe(true);
      expect((await timeline(client, session)).some((item) => item.kind === "request")).toBe(false);
    }
    await stop(server);
    expect(server.stderr()).not.toMatch(/Describe the meeting|Fix the build/);
    expect(readdirSync(join(home, "pi-sessions"))).toHaveLength(1);
    expect(calls()).toHaveLength(answer === "unpriced" ? 0 : 1);
    if (answer === "unpriced") return;
    const [call] = calls();
    expect(call).toMatchObject({
      mode: 0o700,
      files: [],
      model: "example/plain",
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
    expect(dirname(call!.folder)).toBe(dataDir);
    expect(existsSync(call!.folder)).toBe(false);
    expect(isRunning(call!.pid)).toBe(false);
    expect(existsSync(join(home, "title-cancelled"))).toBe(answer === "dialog");
  },
  20000,
);
