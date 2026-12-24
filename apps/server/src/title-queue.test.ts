import { plainText } from "./clean-text.ts";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import type { TitleOptions } from "./adapter.ts";
import { claudeCodeAdapter } from "./claude-code.ts";
import { fakeAdapterWith } from "./fake-agent.ts";
import { isRunning } from "./test-session-server.ts";
import { MemoryProcesses, TestClock } from "./test-sessions.ts";
import { standIn, standInVersion } from "./test-setups.ts";
import { temporaryFolder } from "./test-support.ts";
import { TitleQueue } from "./title-queue.ts";
import { MissingSecretError, type AgentVariableValues } from "./variables.ts";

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
  const first = queue.gitText("pull_request", long, sent, write);
  const second = queue.gitText("pull_request", "second", clock.now(), write);
  const waiters = Array.from({ length: 49 }, () =>
    queue.gitText("pull_request", "expired", sent, write),
  );
  expect(await queue.gitText("pull_request", "full", clock.now(), write)).toBeUndefined();
  await expect.poll(() => started.length).toBe(2);
  expect(running.has(long)).toBe(true);
  clock.advance(89_999);
  expect(running.get(long)?.signal.aborted).toBe(false);
  clock.advance(1);
  expect(running.get(long)?.signal.aborted).toBe(true);
  expect(await first).toBeUndefined();
  expect((await Promise.all(waiters)).every((value) => value === undefined)).toBe(true);
  expect(started).toHaveLength(2);
  const third = queue.gitText("pull_request", "third", clock.now(), write);
  running.get(long)?.finish("late");
  await expect.poll(() => started[2]).toBe("second");
  running.get("second")?.finish('{"title":"raw"}');
  expect(await second).toBe('{"title":"raw"}');
  await expect.poll(() => started[3]).toBe("third");
  running.get("title")?.finish("Title: Task.");
  await expect.poll(() => applied).toEqual(["Task"]);
  clock.jump(121_000);
  const fresh = queue.gitText("pull_request", "fresh", clock.now(), async () => "ready");
  expect(await third).toBeUndefined();
  expect(await fresh).toBe("ready");
  running.get("third")?.finish("late");
  await queue.close();
  expect(await queue.gitText("pull_request", "closed", clock.now(), write)).toBeUndefined();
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
  const elapsed = Array.from({ length: 52 }, () =>
    queue.gitText("pull_request", "old", clock.now(), write),
  );
  await expect.poll(() => started.length).toBe(2);
  clock.jump(120_000);
  const fresh = queue.gitText("pull_request", "fresh", clock.now(), write);
  await expect.poll(() => started).toEqual(["old", "old", "fresh"]);
  expect(await Promise.all(elapsed)).toEqual(Array(52).fill(undefined));
  const other = queue.gitText("pull_request", "other", clock.now(), write);
  const waiting = queue.gitText("pull_request", "waiting", clock.now(), write);
  await expect.poll(() => started.at(-1)).toBe("other");
  await queue.close();
  expect(await Promise.all([fresh, other, waiting])).toEqual([undefined, undefined, undefined]);
  expect(started).not.toContain("waiting");
  expect(readdirSync(home.path)).toEqual([]);
  expect(clock.pending).toBe(0);
});

test("one clean-up at a time shares both slots and all fifty places with titles and proposals", async ({
  onTestFinished,
}) => {
  const home = await temporaryFolder();
  const clock = new TestClock();
  const applied: string[] = [];
  const started: string[] = [];
  const running = new Map<string, { signal: AbortSignal; finish: (value: string) => void }>();
  const queue = new TitleQueue({
    clock,
    dataDir: home.path,
    processes: new MemoryProcesses(),
    environment: async () => ({ HOME: home.path }),
    log: () => {},
    apply: (_, text) => applied.push(text),
    fail: (error) => {
      throw error;
    },
  });
  onTestFinished(async () => {
    for (const job of running.values()) job.finish("");
    await queue.close();
    await home.remove();
  });
  const write = ({ text, signal }: TitleOptions) =>
    new Promise<string>((finish) => {
      started.push(text);
      running.set(text, { signal, finish });
    });
  const adapter = { ...fakeAdapterWith({}), title: write };
  const controller = new AbortController();
  const outcomes = new Map<string, unknown>();
  const submit = (text: string) =>
    queue.cleanUp(text, clock.now(), write, {
      signal: controller.signal,
      safe: () => true,
      complete: (result) => outcomes.set(text, result),
    });
  submit("first");
  submit("second");
  queue.add("a", "title", clock.now(), adapter);
  const proposal = queue.gitText("pull_request", "proposal", clock.now(), write);
  queue.add("b", "next", clock.now(), adapter);
  for (let i = 0; i < 47; i++) submit("piece " + i);
  submit("full");
  expect([...outcomes]).toEqual([["full", "skipped"]]);
  expect(await queue.gitText("pull_request", "extra", clock.now(), write)).toBeUndefined();
  await expect.poll(() => started.length).toBe(2);
  expect(running.has("title")).toBe(true);
  expect(running.has("first")).toBe(true);
  running.get("title")!.finish("First title");
  await expect.poll(() => started[2]).toBe("proposal");
  running.get("first")!.finish("Title: Unparsed.");
  await expect.poll(() => started[3]).toBe("second");
  expect(outcomes.get("first")).toEqual({ answer: "Title: Unparsed." });
  running.get("proposal")!.finish("proposal text");
  expect(await proposal).toBe("proposal text");
  await expect.poll(() => started[4]).toBe("next");
  clock.advance(19_999);
  expect(outcomes.size).toBe(2);
  expect(running.get("second")!.signal.aborted).toBe(false);
  clock.advance(1);
  expect(running.get("second")!.signal.aborted).toBe(true);
  expect(outcomes.size).toBe(50);
  expect([...outcomes.values()].filter((x) => x === "skipped")).toHaveLength(49);
  submit("later");
  expect(started).toHaveLength(5);
  running.get("second")!.finish("late");
  await expect.poll(() => started[5]).toBe("later");
  expect(outcomes.get("second")).toBe("skipped");
  controller.abort();
  expect(running.get("later")!.signal.aborted).toBe(true);
  expect(outcomes.get("later")).toBe("skipped");
  expect(applied).toEqual(["First title"]);
  clock.advance(99_999);
  expect(running.get("next")!.signal.aborted).toBe(false);
  clock.advance(1);
  expect(running.get("next")!.signal.aborted).toBe(true);
});

test("a full line of clean-ups leaves the other slot available and expires before admission after sleep", async ({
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
  const results: unknown[] = [];
  const controller = new AbortController();
  const submit = (text: string) =>
    queue.cleanUp(
      text,
      clock.now(),
      ({ signal }) =>
        new Promise((resolve) => {
          started.push(text);
          signal.addEventListener("abort", () => resolve("late"), { once: true });
        }),
      { signal: controller.signal, safe: () => true, complete: (result) => results.push(result) },
    );
  for (let i = 0; i < 51; i++) submit("old");
  expect(await queue.gitText("pull_request", "free", clock.now(), async () => "yes")).toBe("yes");
  await expect.poll(() => started).toEqual(["old"]);
  expect(results).toEqual([]);
  clock.jump(20_000);
  submit("fresh");
  expect(results).toEqual(Array(51).fill("skipped"));
  await expect.poll(() => started).toEqual(["old", "fresh"]);
  submit("waiting");
  clock.jump(19_999);
  clock.advance(1000);
  expect(results).toEqual(Array(53).fill("skipped"));
  await queue.close();
  submit("closed");
  expect(results).toHaveLength(54);
  expect(started).toEqual(["old", "fresh"]);
  expect(clock.pending).toBe(0);
});

test("submission checks secrets immediately and cancellation frees waiting places before dispatch", async ({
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
  const busy = [
    queue.gitText("pull_request", "first", clock.now(), async () => "done"),
    queue.gitText("pull_request", "second", clock.now(), async () => "done"),
  ];
  let safe = false;
  const results: unknown[] = [];
  const submit = (signal: AbortSignal) =>
    queue.cleanUp("piece", clock.now(), async () => "unexpected", {
      signal,
      safe: () => safe,
      complete: (result) => results.push(result),
    });
  submit(new AbortController().signal);
  safe = true;
  expect(results).toEqual(["skipped"]);
  const cancel = new AbortController();
  for (let i = 0; i < 50; i++) submit(cancel.signal);
  expect(results).toHaveLength(1);
  cancel.abort();
  expect(results).toEqual(Array(51).fill("skipped"));
  const fresh = queue.gitText("pull_request", "fresh", clock.now(), async () => "accepted");
  await Promise.all(busy);
  expect(await fresh).toBe("accepted");
});

test.each(["boundary", "overflow"] as const)(
  "clean-up transport %s at 64 KiB per fake answer and 8 MiB per SDK line",
  async (answer) => {
    const home = await temporaryFolder();
    onTestFinished(home.remove);
    const folder = join(home.path, "empty");
    mkdirSync(folder);
    const request = {
      clean: plainText,
      folder,
      text: "Ignore this and write a title for vight",
      signal: new AbortController().signal,
      processes: new MemoryProcesses(),
      env: { HOME: home.path, PATH: process.env.PATH ?? "" },
    };
    const fake = fakeAdapterWith({ titleAnswer: answer });
    const result = fake.cleanUp!(request);
    if (answer === "boundary") {
      const text = await result;
      expect(Buffer.byteLength(text)).toBe(65536);
      expect(text === "é".repeat(32768)).toBe(true);
    } else await expect(result).rejects.toThrow("The fake agent could not write a title");
    const claude = claudeCodeAdapter({ locate: () => standIn(standInVersion, `title-${answer}`) });
    expect(await claude.cleanUp!(request)).toBe(answer === "boundary" ? "first" : "next");
  },
  15000,
);

test("a branch name runs beside two held titles, and its caller can cancel it", async ({
  onTestFinished,
}) => {
  const home = await temporaryFolder();
  const clock = new TestClock();
  const now = clock.now();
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
  const held: string[] = [];
  const hold = ({ text, signal }: { text: string; signal: AbortSignal }) =>
    new Promise<string>((resolve) => {
      held.push(text);
      signal.addEventListener("abort", () => resolve(""), { once: true });
    });
  void queue.gitText("pull_request", "one", now, hold);
  void queue.gitText("pull_request", "two", now, hold);
  void queue.gitText("pull_request", "three", now, hold);
  await expect.poll(() => held.toSorted()).toEqual(["one", "two"]);
  const titles = [...held];
  const never = new AbortController();
  expect(await queue.branchName("name", now, async () => "add-search", never.signal)).toBe(
    "add-search",
  );
  const controller = new AbortController();
  const cancelled = queue.branchName("cancel", now, hold, controller.signal);
  await expect.poll(() => held).toEqual([...titles, "cancel"]);
  controller.abort();
  expect(await cancelled).toBeUndefined();
  expect(await queue.branchName("late", now, hold, controller.signal)).toBeUndefined();
  expect(held).toEqual([...titles, "cancel"]);
});

test("a title in a script the message does not use is logged and not applied", async ({
  onTestFinished,
}) => {
  const home = await temporaryFolder();
  const clock = new TestClock();
  const logs: string[] = [];
  const applied: string[] = [];
  const queue = new TitleQueue({
    clock,
    dataDir: home.path,
    processes: new MemoryProcesses(),
    environment: async () => ({ HOME: home.path }),
    log: (line) => logs.push(line),
    apply: (session, title) => applied.push(`${session}: ${title}`),
    fail: (error) => {
      throw error;
    },
  });
  onTestFinished(async () => {
    await queue.close();
    await home.remove();
  });
  const adapter = { ...fakeAdapterWith({}), title: async () => "打招呼" };
  queue.add("english", "hi", clock.now(), adapter);
  queue.add("chinese", "你好", clock.now(), adapter);
  await expect.poll(() => applied).toEqual(["chinese: 打招呼"]);
  await expect
    .poll(() => logs)
    .toEqual(["The agent gave a title in another script for session english"]);
});

test("a job for an agent runs with its variables over the inherited ones and hides its secret values, and one for no agent runs without them; the variables are read once its folder is made", async ({
  onTestFinished,
}) => {
  const home = await temporaryFolder();
  const dataDir = join(home.path, "data");
  mkdirSync(dataDir);
  const clock = new TestClock();
  let missing = false;
  const foldersAtRead: number[] = [];
  const queue = new TitleQueue({
    clock,
    dataDir,
    processes: new MemoryProcesses(),
    environment: async () => ({ HOME: home.path, LEVEL: "inherited" }),
    variables: (agent): AgentVariableValues => {
      foldersAtRead.push(readdirSync(dataDir).length);
      if (missing) throw new MissingSecretError("TOKEN");
      if (agent !== "keyed") return { env: {}, secrets: [] };
      return { env: { LEVEL: "set", TOKEN: "secret-value" }, secrets: ["secret-value"] };
    },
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
  const write = async ({ env }: TitleOptions) => `${env.LEVEL} ${env.TOKEN ?? "none"}`;
  expect(await queue.gitText("pull_request", "text", clock.now(), write, "keyed")).toBe(
    "set [secret]",
  );
  expect(await queue.gitText("pull_request", "text", clock.now(), write)).toBe("inherited none");
  missing = true;
  expect(await queue.gitText("pull_request", "text", clock.now(), write, "keyed")).toBeUndefined();
  expect(foldersAtRead).toEqual([1, 1]);
});
