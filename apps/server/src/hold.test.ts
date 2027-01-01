import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { listenWindows } from "../../../packages/local-server/src/local-server.ts";
import { standIn } from "../../../packages/local-server/src/test-system.ts";
import { checkServer } from "./check.ts";
import { connectWaiting } from "./attach.ts";
import { exitCode } from "./exit.ts";
import { systemSessionClock } from "./timeline.ts";
import { agentWorks, hold, watchDesktop } from "./hold.ts";
import { entryPath } from "./paths.ts";
import {
  fakeServer,
  isolatedEnvironment,
  listenFakeServer,
  temporaryFolder,
} from "./test-support.ts";

let root: string;
let remove: () => Promise<void>;
beforeEach(async () => {
  ({ path: root, remove } = await temporaryFolder());
});
afterEach(() => remove());

const times = { checkMs: 5, idleMs: 40 };

function watched(promise: Promise<void>) {
  const state = { done: false };
  void promise.then(() => (state.done = true));
  return state;
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("holds while the input is open, though no agent works", async () => {
  const input = new PassThrough();
  const works = vi.fn(async () => false);
  const held = hold(root, input, works, times);
  const state = watched(held);
  await pause(120);
  expect(state.done).toBe(false);
  expect(works).not.toHaveBeenCalled();
  input.end();
  await held;
});

test("goes on after the input ends until no agent works", async () => {
  const input = new PassThrough();
  let working = true;
  const held = hold(root, input, async () => working, times);
  const state = watched(held);
  input.end();
  await pause(120);
  expect(state.done).toBe(false);
  working = false;
  await held;
  expect(() => readFileSync(join(root, "hold"))).toThrow();
});

test("a newer hold ends the older one and keeps its own claim", async () => {
  const [first, second] = [new PassThrough(), new PassThrough()];
  const older = hold(root, first, async () => true, times);
  const newer = hold(root, second, async () => true, times);
  const state = watched(newer);
  await older;
  await pause(30);
  expect(state.done).toBe(false);
  writeFileSync(join(root, "hold"), "another");
  await newer;
  expect(readFileSync(join(root, "hold"), "utf8")).toBe("another");
});

test("a server that does not answer holds nothing", async () => {
  expect(await agentWorks(join(root, "missing"))).toBe(false);
});

test("an agent works while it rests with something in the background, and until that ends", async () => {
  const path = join(root, "server.sock");
  const command = { id: "b", kind: "command", text: "pnpm test", since: 1, canStop: true };
  const data = {
    project: "p",
    agent: "fake",
    title: "",
    state: "done",
    created: 1,
    lastActivity: 1,
  };
  let background: object[] = [command];
  const server = await listenFakeServer(path, 1, "1.0.0", () => ({
    epoch: "e",
    seq: 1,
    reset: true,
    entities: [{ kind: "session", id: "s", seq: 1, data: { ...data, background } }],
  }));
  expect(await agentWorks(root)).toBe(true);
  background = [{ ...command, end: { at: 2, how: "done" } }];
  expect(await agentWorks(root)).toBe(false);
  await new Promise((resolve) => server.close(resolve));
});

test("the command ends after a wrong option", async () => {
  const child = spawn(process.execPath, [entryPath, "hold", "--other"], {
    env: isolatedEnvironment(),
    stdio: "ignore",
  });
  expect(await new Promise((resolve) => child.once("close", resolve))).toBe(exitCode.usage);
});

test("a waiting connection reaches a socket that opens later", async () => {
  mkdirSync(root, { recursive: true });
  const path = join(root, "server.sock");
  const server = createServer((socket) => socket.destroy());
  setTimeout(() => server.listen(path), 100);
  const connection = await connectWaiting(root, 5_000);
  expect(connection.kind).toBe("ok");
  if (connection.kind === "ok") connection.socket.destroy();
  server.close();
  expect((await connectWaiting(join(root, "missing"), 0)).kind).toBe("not-running");
});

test("Windows hold and status authenticate before the ordinary hello and calls", async () => {
  const folder = "C:\\private";
  const { system } = standIn();
  const listener = await listenWindows(
    folder,
    system,
    fakeServer(1, "1.0.0", (method) =>
      method === "ping"
        ? {}
        : {
            epoch: "e",
            seq: 1,
            reset: true,
            entities: [
              {
                kind: "session",
                id: "s",
                seq: 1,
                data: {
                  project: "p",
                  agent: "fake",
                  title: "",
                  state: "working",
                  created: 1,
                  lastActivity: 1,
                },
              },
            ],
          },
    ),
  );
  try {
    expect(await checkServer(folder, 2000, system)).toMatchObject({ kind: "answers" });
    expect(await agentWorks(folder, system)).toBe(true);
  } finally {
    listener.close();
  }
});

test.each(["end", "close", "error"] as const)(
  "desktop input %s waits for jobs and another desktop to finish",
  (event) => {
    vi.useFakeTimers();
    const input = new PassThrough();
    const stop = vi.fn();
    let working = true;
    let reopened = false;
    const needed = vi.fn(() => working || reopened);
    const cancel = watchDesktop(input, needed, stop, systemSessionClock);
    try {
      vi.advanceTimersByTime(120_000);
      expect(needed).not.toHaveBeenCalled();
      input.emit(event);
      vi.advanceTimersByTime(120_000);
      expect(needed).toHaveBeenCalledTimes(24);
      expect(stop).not.toHaveBeenCalled();
      working = false;
      vi.advanceTimersByTime(55_000);
      reopened = true;
      vi.advanceTimersByTime(65_000);
      reopened = false;
      vi.advanceTimersByTime(59_999);
      expect(stop).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(stop).toHaveBeenCalledOnce();
    } finally {
      cancel();
      input.destroy();
      vi.useRealTimers();
    }
  },
);
