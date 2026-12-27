import { maxBackgroundEntries } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import type { BackgroundWork } from "./adapter.ts";
import { plainText } from "./clean-text.ts";
import { CodexBackground } from "./codex-background.ts";
import type { Fields } from "./codex-rpc.ts";
import { TestClock } from "./test-sessions.ts";

type Answer = (method: string, params: Fields) => unknown;

function setup(answer?: Answer) {
  const clock = new TestClock();
  const protection: boolean[] = [];
  const lists: (readonly BackgroundWork[])[] = [];
  const asked: [string, Fields][] = [];
  const open = new Map<string, { thread: string; process: string }>();
  const background = new CodexBackground({
    clean: plainText,
    protectFiles: (running: boolean) => protection.push(running),
    clock,
    report: (works) => lists.push(works),
    async request(method, params) {
      asked.push([method.replace("thread/backgroundTerminals/", ""), params]);
      if (answer) return answer(method, params);
      const data = [...open]
        .filter(([, { thread }]) => thread === params.threadId)
        .map(([itemId, { process }]) => ({ itemId, processId: process, command: `run ${itemId}` }));
      return { data: data.reverse(), nextCursor: null };
    },
  });
  const item = (phase: string, id: string, fields: Fields, threadId = "main") =>
    background.notification(`item/${phase}`, {
      threadId,
      turnId: "turn",
      item: { type: "commandExecution", id, ...fields },
    });
  return {
    background,
    clock,
    asked,
    lists,
    protection,
    last: () => lists.at(-1),
    start: (id: string, thread = "main") => {
      open.set(id, { thread, process: `p-${id}` });
      item("started", id, { processId: `p-${id}` }, thread);
    },
    end: (id: string, status = "completed") => {
      const { thread, process } = open.get(id)!;
      open.delete(id);
      item("completed", id, { status, processId: process }, thread);
    },
  };
}

test("only what outlives its turn is listed, the oldest first, with when it began and how it ended", async () => {
  const { background, clock, start, end, last, lists, asked } = setup();
  const since = clock.now();
  start("quick");
  start("dev");
  clock.advance(5);
  start("tests");
  end("quick");
  expect(lists).toEqual([]);
  await background.turnEnded();
  expect(last()).toEqual([
    { key: "background/1", kind: "command", text: "run dev", since },
    { key: "background/2", kind: "command", text: "run tests", since: since + 5 },
  ]);
  await background.turnEnded();
  expect(asked).toEqual([["list", { threadId: "main" }]]);
  clock.advance(5);
  end("tests", "failed");
  end("dev");
  expect(last()?.map((work) => work.end)).toEqual([
    { at: since + 10, how: "done" },
    { at: since + 10, how: "failed" },
  ]);
});

test("a full list keeps running commands before children and drops ended commands first", async () => {
  const { background, start, end, last, clock } = setup();
  start("dev");
  start("short");
  await background.turnEnded();
  end("short");
  clock.advance(5);
  const children = Array.from({ length: maxBackgroundEntries }, (_, index): BackgroundWork => ({
    key: String(index),
    kind: "subagent",
    text: "Review",
    since: clock.now(),
    canStop: false,
  }));
  background.setChildren(children);
  expect(last()).toHaveLength(maxBackgroundEntries);
  expect(last()?.[0]).toMatchObject({ key: "background/1", text: "run dev" });
  expect(
    last()
      ?.slice(1)
      .every((work) => work.kind === "subagent"),
  ).toBe(true);
  end("dev");
  expect(last()).toEqual(children);
});

test("the first command stays first when it finishes after eight others", async () => {
  const { background, start, end, last } = setup();
  start("long");
  for (let i = 0; i < 8; i++) start(String(i));
  await background.turnEnded();
  for (let i = 0; i < 8; i++) end(String(i));
  end("long");
  expect(last()).toHaveLength(8);
  expect(last()?.[0]).toMatchObject({ text: "run long", end: { how: "done" } });
  expect(last()?.[1]?.text).toBe("run 1");
});

test("without the experimental list nothing is known, and a turn without commands asks nothing", async () => {
  const { background, start, lists, asked } = setup(() => {
    throw new Error("Method not found");
  });
  await background.turnEnded();
  expect(asked).toEqual([]);
  start("dev");
  await background.turnEnded();
  expect(lists).toEqual([]);
  expect(await background.stopAll(3000)).toBe(false);
});

test("unlisted commands protect files until the last command ends or Codex closes", async () => {
  const { background, start, end, protection, lists } = setup(() => {
    throw new Error("Method not found");
  });
  start("dev");
  start("test", "child");
  await background.turnEnded();
  expect(protection).toEqual([true]);
  expect(lists).toEqual([]);
  end("dev");
  expect(protection).toEqual([true]);
  background.notification("thread/closed", { threadId: "child" });
  expect(protection).toEqual([true, false]);
  start("watch");
  await background.turnEnded();
  end("watch");
  expect(protection).toEqual([true, false, true, false]);
  start("build");
  await background.turnEnded();
  background.close();
  expect(protection.slice(-2)).toEqual([true, false]);
});

test("a command that ends before the list arrives does not come back", async () => {
  const { background, start, end, lists } = setup();
  start("dev");
  const listed = background.turnEnded();
  end("dev");
  await listed;
  expect(lists).toEqual([]);
});

test("one is stopped by its process, and the others go on", async () => {
  const { background, start, end, last, asked } = setup();
  start("dev");
  start("tests", "child");
  await background.turnEnded();
  const stopped = background.stop("background/2");
  expect(asked.at(-1)).toEqual(["terminate", { threadId: "child", processId: "p-tests" }]);
  end("tests", "failed");
  expect(await stopped).toEqual({ outcome: "stopped" });
  expect(last()?.map(({ end }) => end?.how)).toEqual([undefined, "stopped"]);
  expect(await background.stop("background/2")).toMatchObject({ outcome: "failed" });
});

test("one that Codex does not stop is said to go on, and its later end is its own", async () => {
  const { background, clock, start, end, last } = setup();
  start("dev");
  await background.turnEnded();
  const stopped = background.stop("background/1");
  clock.advance(10_000);
  expect(await stopped).toEqual({ outcome: "failed", text: "Codex could not stop it" });
  end("dev", "failed");
  expect(last()).toMatchObject([{ end: { how: "failed" } }]);
});

test("a stop of all clears every thread, and says when something is left", async () => {
  const { background, clock, start, end, asked } = setup();
  start("dev");
  start("tests", "child");
  await background.turnEnded();
  start("unlisted");
  const all = background.stopAll(3000);
  expect(asked.slice(-2)).toEqual([
    ["clean", { threadId: "main" }],
    ["clean", { threadId: "child" }],
  ]);
  end("dev", "failed");
  end("tests", "failed");
  let settled = false;
  void all.then(() => (settled = true));
  await new Promise(setImmediate);
  expect(settled).toBe(false);
  end("unlisted", "failed");
  expect(await all).toBe(true);
  start("deaf");
  await background.turnEnded();
  const left = background.stopAll(3000);
  clock.advance(3000);
  expect(await left).toBe(false);
});

test("what a closed thread ran has ended with it", async () => {
  const { background, start, last } = setup();
  start("dev");
  start("tests", "child");
  await background.turnEnded();
  background.notification("thread/closed", { threadId: "child" });
  expect(last()?.map(({ end }) => end?.how)).toEqual([undefined, "stopped"]);
});
