import { EventEmitter } from "node:events";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { maxItemBytes } from "@whaleshark/protocol";
import { maxItemBytes as limitMaxItemBytes } from "@whaleshark/protocol/timeline-limits";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { AgentProcess, killGraceMs } from "./agent-process.ts";
import { finishWork } from "./server.ts";
import { MemoryProcesses, TestClock } from "./test-sessions.ts";

const folders: string[] = [];

function tempFolder(prefix: string): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  folders.push(path);
  return path;
}

afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("timeline-limits exports the same maxItemBytes as @whaleshark/protocol", () => {
  expect(limitMaxItemBytes).toBe(maxItemBytes);
});

test("finishWork uses real time by default and honours an injected clock", async () => {
  const clock = new TestClock();
  const stopped = vi.fn();
  const pending = finishWork([() => new Promise<void>(() => {})], clock).then(stopped);
  clock.advance(3499);
  await Promise.resolve();
  expect(stopped).not.toHaveBeenCalled();
  clock.advance(1);
  await pending;
  expect(stopped).toHaveBeenCalledOnce();

  vi.useFakeTimers();
  try {
    const defaultStopped = vi.fn();
    const defaultPending = finishWork([() => new Promise<void>(() => {})]).then(defaultStopped);
    await vi.advanceTimersByTimeAsync(3499);
    expect(defaultStopped).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(defaultStopped).toHaveBeenCalledOnce();
    await defaultPending;
  } finally {
    vi.useRealTimers();
  }
});

test("AgentProcess sends SIGKILL at the kill grace deadline and not before", async () => {
  const realKill = process.kill.bind(process);

  async function checkGrace(useInjectedClock: boolean): Promise<void> {
    const fakePid = useInjectedClock ? 888_888 : 888_889;
    let alive = true;
    const signals: (NodeJS.Signals | number | undefined)[] = [];
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      pid: fakePid,
    });
    const spy = vi.spyOn(process, "kill").mockImplementation(((
      pid: number,
      signal?: NodeJS.Signals | number,
    ) => {
      if (pid !== -fakePid) return realKill(pid, signal);
      if (signal === 0) {
        if (alive) return true;
        throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
      }
      signals.push(signal);
      if (signal === "SIGKILL") {
        alive = false;
        child.emit("exit", null, "SIGKILL");
        child.emit("close", null, "SIGKILL");
      }
      return true;
    }) as typeof process.kill);

    const clock = useInjectedClock ? new TestClock() : undefined;
    if (!useInjectedClock) vi.useFakeTimers();
    try {
      const agent = new AgentProcess(
        child as unknown as import("node:child_process").ChildProcess,
        {
          command: process.execPath,
          args: [],
          env: {},
          folder: tempFolder("ws-agent-grace-"),
          sessionId: "s",
          log: () => {},
          rawLog: () => {},
          processes: new MemoryProcesses(),
          clock,
          onOutput: () => {},
          onExit: () => {},
        },
      );
      const closing = agent.close();
      expect(signals).toEqual(["SIGTERM"]);
      if (clock) {
        clock.advance(killGraceMs - 1);
        await Promise.resolve();
      } else {
        await vi.advanceTimersByTimeAsync(killGraceMs - 1);
      }
      expect(signals).toEqual(["SIGTERM"]);
      if (clock) {
        clock.advance(1);
      } else {
        await vi.advanceTimersByTimeAsync(1);
      }
      await closing;
      expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
    } finally {
      spy.mockRestore();
      if (!useInjectedClock) vi.useRealTimers();
    }
  }

  await checkGrace(true);
  await checkGrace(false);
});

test("AgentProcess close yields to timers when the child closed before its process group", async () => {
  const fakePid = 999_999;
  const realKill = process.kill.bind(process);
  let alive = true;
  let groupChecks = 0;
  const signals: (NodeJS.Signals | number | undefined)[] = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    pid: fakePid,
  });
  const spy = vi.spyOn(process, "kill").mockImplementation(((
    pid: number,
    signal?: NodeJS.Signals | number,
  ) => {
    if (pid !== -fakePid) return realKill(pid, signal);
    if (signal === 0) {
      groupChecks++;
      if (alive) return true;
      throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
    }
    signals.push(signal);
    if (signal === "SIGKILL") alive = false;
    return true;
  }) as typeof process.kill);

  try {
    const agent = new AgentProcess(child as unknown as import("node:child_process").ChildProcess, {
      command: process.execPath,
      args: [],
      env: {},
      folder: tempFolder("ws-agent-yield-"),
      sessionId: "s",
      log: () => {},
      rawLog: () => {},
      processes: new MemoryProcesses(),
      onOutput: () => {},
      onExit: () => {},
    });
    child.emit("exit", 0, null);
    child.emit("close", 0, null);

    const start = performance.now();
    let timerDelay = Number.POSITIVE_INFINITY;
    const probe = setTimeout(() => {
      timerDelay = performance.now() - start;
    }, 25);
    const release = setTimeout(() => {
      alive = false;
    }, 150);
    try {
      await agent.close();
    } finally {
      clearTimeout(probe);
      clearTimeout(release);
    }
    expect(timerDelay).toBeLessThan(1000);
    expect(groupChecks).toBeLessThan(100);
    expect(signals).toEqual(["SIGTERM"]);
  } finally {
    spy.mockRestore();
  }
});
