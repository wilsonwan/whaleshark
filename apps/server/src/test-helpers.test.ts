import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { maxItemBytes } from "@whaleshark/protocol";
import { maxItemBytes as limitMaxItemBytes } from "@whaleshark/protocol/timeline-limits";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { AgentProcess, killGraceMs, startAgentProcess } from "./agent-process.ts";
import { fakeAdapterWith } from "./fake-agent.ts";
import { finishWork } from "./server.ts";
import { MemoryProcesses, scaledClock, TestClock } from "./test-sessions.ts";
import { acpStandIn, codexStandIn, openCodeStandIn, piStandIn, standIn } from "./test-setups.ts";
import {
  isolatedEnvironment,
  killStartedServers,
  removeIsolatedEnvironment,
  startProcess,
} from "./test-support.ts";

const folders: string[] = [];

function tempFolder(prefix: string): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  folders.push(path);
  return path;
}

afterEach(() => {
  killStartedServers();
  removeIsolatedEnvironment();
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

describe("compile cache in isolatedEnvironment", () => {
  test("passes a temporary compile cache folder to child processes and removes it", async () => {
    const env = isolatedEnvironment();
    const cacheDir = env.NODE_COMPILE_CACHE;
    expect(cacheDir).toBeDefined();
    expect(existsSync(cacheDir as string)).toBe(true);
    expect(resolve(cacheDir as string).startsWith(resolve(homedir()))).toBe(false);

    const child = startProcess([
      "-e",
      "process.stdout.write(process.env.NODE_COMPILE_CACHE ?? '')",
    ]);
    const exit = await child.exited;
    expect(exit.code).toBe(0);
    expect(child.stdout()).toBe(cacheDir);

    removeIsolatedEnvironment();
    expect(existsSync(cacheDir as string)).toBe(false);
  });
});

describe("stand-in fast paths match the full program", () => {
  test("timeline-limits exports the same maxItemBytes as @whaleshark/protocol", () => {
    expect(limitMaxItemBytes).toBe(maxItemBytes);
  });

  function runStandIn(
    program: { command: string; args: readonly string[] },
    extraArgs: readonly string[],
    options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
  ) {
    const baseEnv = { ...isolatedEnvironment(), ...options.env };
    const fast = spawnSync(program.command, [...program.args, ...extraArgs], {
      cwd: options.cwd,
      env: baseEnv,
      encoding: "utf8",
    });
    const full = spawnSync(program.command, [...program.args, ...extraArgs], {
      cwd: options.cwd,
      env: { ...baseEnv, WHALESHARK_NO_FAST_PATH: "1" },
      encoding: "utf8",
    });
    return { fast, full };
  }

  test("claude-code stand-in answers --version and auth status identically", () => {
    const cases: [ReturnType<typeof standIn>, string[]][] = [
      [standIn("2.1.345"), ["--version"]],
      [standIn("unreadable"), ["--version"]],
      [standIn("2.1.345", "title-normal"), ["--version"]],
      [standIn("2.1.345"), ["auth", "status", "--json"]],
      [standIn("2.1.345", "signed-out"), ["auth", "status", "--json"]],
      [standIn("2.1.345", "unreadable"), ["auth", "status", "--json"]],
      [standIn("2.1.345"), ["--unknown-extra", "--version"]],
    ];
    for (const [program, extra] of cases) {
      const { fast, full } = runStandIn(program, extra);
      expect(fast.status).toBe(full.status);
      expect(fast.stdout).toBe(full.stdout);
      expect(fast.stderr).toBe(full.stderr);
    }
  });

  test("codex stand-in answers --version and login status identically", () => {
    const cases: [ReturnType<typeof codexStandIn>, string[]][] = [
      [codexStandIn("0.177.1"), ["--version"]],
      [codexStandIn("unreadable"), ["--version"]],
      [codexStandIn("0.177.1"), ["login", "status"]],
      [codexStandIn("0.177.1", "signed-out"), ["login", "status"]],
    ];
    for (const [program, extra] of cases) {
      const { fast, full } = runStandIn(program, extra);
      expect(fast.status).toBe(full.status);
      expect(fast.stdout).toBe(full.stdout);
      expect(fast.stderr).toBe(full.stderr);
    }
  });

  test("acp stand-in answers --version and login --status identically", () => {
    const cases: [ReturnType<typeof acpStandIn>, string[]][] = [
      [acpStandIn({ version: "1.2.3" }), ["--version"]],
      [acpStandIn({ version: "unreadable" }), ["--version"]],
      [acpStandIn({ version: "1.2.3" }), ["--acp", "--version"]],
      [acpStandIn({ signInExit: 0 }), ["login", "--status"]],
      [acpStandIn({ signInExit: 1 }), ["login", "--status"]],
      [acpStandIn({ signInExit: 2 }), ["login", "--status"]],
    ];
    for (const [program, extra] of cases) {
      const { fast, full } = runStandIn(program, extra);
      expect(fast.status).toBe(full.status);
      expect(fast.stdout).toBe(full.stdout);
      expect(fast.stderr).toBe(full.stderr);
    }
  });

  test("opencode stand-in answers --version identically", () => {
    for (const version of ["2.5.1", "unreadable"]) {
      const { fast, full } = runStandIn(openCodeStandIn("normal", version), ["--version"]);
      expect(fast.status).toBe(full.status);
      expect(fast.stdout).toBe(full.stdout);
      expect(fast.stderr).toBe(full.stderr);
    }
  });

  test("pi stand-in answers --version and auth check identically", () => {
    const home = tempFolder("ws-pi-home-");
    const other = tempFolder("ws-pi-other-");
    const cases: [ReturnType<typeof piStandIn>, string[], string][] = [
      [piStandIn("1.10.0"), ["--version"], home],
      [piStandIn("1.10.0", 0), ["auth", "check", "--provider", "example"], home],
      [piStandIn("1.10.0", 2), ["auth", "check", "--provider", "example"], home],
      [piStandIn("1.10.0", 0), ["auth", "check", "--provider", "example"], other],
    ];
    for (const [program, extra, cwd] of cases) {
      const { fast, full } = runStandIn(program, extra, { cwd, env: { HOME: home } });
      expect(fast.status).toBe(full.status);
      expect(fast.stdout).toBe(full.stdout);
      expect(fast.stderr).toBe(full.stderr);
    }
  });
});

describe("fake agent pacing", () => {
  async function runTurn(
    paced: boolean,
    script: string,
  ): Promise<{ events: unknown[]; ms: number }> {
    const folder = tempFolder("ws-fake-pace-");
    const events: AdapterEvent[] = [];
    let ended: () => void;
    const done = new Promise<void>((resolve) => {
      ended = resolve;
    });
    const session = await fakeAdapterWith({ paced }).open({
      sessionId: "pace-session",
      folder,
      mode: "full-access",
      model: null,
      thinkingLevel: null,
      trusted: true,
      reference: undefined,
      report: (event) => {
        events.push(event);
        if (event.type === "turn-ended") ended();
      },
      drop: () => {},
      rawLog: () => {},
      log: () => {},
      env: isolatedEnvironment() as Record<string, string>,
      processes: new MemoryProcesses(),
    });
    try {
      const start = performance.now();
      await session.startTurn(script, []);
      await done;
      const ms = performance.now() - start;
      const normalized = events.map((event) =>
        "key" in event && typeof event.key === "string"
          ? { ...event, key: event.key.replace(/^\d+-/u, "pid-") }
          : event,
      );
      return { events: normalized, ms };
    } finally {
      await session.close();
    }
  }

  test("unpaced and paced turns produce the exact same chunks in the same order", async () => {
    const [unpaced, paced] = await Promise.all([
      runTurn(false, "default"),
      runTurn(true, "default"),
    ]);
    expect(unpaced.events).toEqual(paced.events);
    expect(unpaced.ms).toBeLessThan(paced.ms);
  });
});

describe("scaledClock and default real-time clock seams", () => {
  test("scaledClock fires limits in order and advances now consistently", async () => {
    expect(() => scaledClock(0)).toThrow(RangeError);
    expect(() => scaledClock(-1)).toThrow(RangeError);
    expect(() => scaledClock(Number.NaN)).toThrow(RangeError);

    const clock = scaledClock(50);
    const start = clock.now();
    const order: number[] = [];
    await new Promise<void>((resolve) => {
      for (const limit of [2000, 3500, 5000, 10_000]) {
        clock.setTimeout(() => {
          order.push(limit);
          if (order.length === 4) resolve();
        }, limit);
      }
    });
    expect(order).toEqual([2000, 3500, 5000, 10_000]);
    expect(clock.now() - start).toBeGreaterThanOrEqual(8_000);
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

  test("AgentProcess defaults to real time and honours a scaled clock for kill grace", async () => {
    vi.useFakeTimers();
    try {
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout,
        stderr,
        pid: undefined,
      });
      new AgentProcess(child as unknown as import("node:child_process").ChildProcess, {
        command: process.execPath,
        args: [],
        env: {},
        folder: tempFolder("ws-agent-default-"),
        sessionId: "s",
        log: () => {},
        rawLog: () => {},
        processes: new MemoryProcesses(),
        onOutput: () => {},
        onExit: () => {},
      });
      child.emit("exit", 0, null);
      await vi.advanceTimersByTimeAsync(killGraceMs - 1);
      expect(stdout.destroyed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(stdout.destroyed).toBe(true);
    } finally {
      vi.useRealTimers();
    }

    const folder = tempFolder("ws-agent-scaled-");
    const logs: string[] = [];
    let ready!: () => void;
    const isReady = new Promise<void>((resolve) => {
      ready = resolve;
    });
    let exited!: (signal: string | null) => void;
    const exitSignal = new Promise<string | null>((resolve) => {
      exited = resolve;
    });
    const agent = await startAgentProcess({
      command: process.execPath,
      args: [
        "-e",
        "process.on('SIGTERM', () => {}); process.stdout.write('ready\\n'); setInterval(() => {}, 60000);",
      ],
      env: isolatedEnvironment() as Record<string, string>,
      folder,
      sessionId: "s",
      log: (line) => logs.push(line),
      rawLog: () => {},
      processes: new MemoryProcesses(),
      clock: scaledClock(20),
      onOutput: (text) => {
        if (text.includes("ready")) ready();
      },
      onExit: (exit) => exited(exit.signal),
    });
    await isReady;
    const start = performance.now();
    await agent.close();
    const elapsed = performance.now() - start;
    expect(await exitSignal).toBe("SIGKILL");
    expect(elapsed).toBeLessThan(1000);
    expect(logs.some((line) => line.includes("so it gets SIGKILL"))).toBe(true);
  });

  test("server bundle entry path resolves on all platforms", () => {
    expect(fileURLToPath(new URL("./test-entry.ts", import.meta.url))).toContain("test-entry.ts");
  });
});
