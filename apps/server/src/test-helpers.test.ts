import { spawn, spawnSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { maxItemBytes, encodeMessage, preamble, protocolMajor } from "@whaleshark/protocol";
import { maxItemBytes as limitMaxItemBytes } from "@whaleshark/protocol/timeline-limits";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { AgentProcess, killGraceMs, startAgentProcess } from "./agent-process.ts";
import { fakeAdapterWith } from "./fake-agent.ts";
import { finishWork } from "./server.ts";
import { isAlive } from "./terminals/test-terminals.ts";
import {
  payloadBytes,
  recordReply,
  replyProgress,
  startCountingPayload,
  wrotePayload,
} from "./test-load.ts";
import { isRunning } from "./test-session-server.ts";
import { MemoryProcesses, scaledClock, TestClock } from "./test-sessions.ts";
import { acpStandIn, codexStandIn, openCodeStandIn, piStandIn, standIn } from "./test-setups.ts";
import {
  connectProtocolClient,
  concatBytes,
  isolatedEnvironment,
  isStopping,
  killStartedServers,
  removeIsolatedEnvironment,
  startProcess,
  temporaryFolder,
} from "./test-support.ts";

const folders: string[] = [];

async function waitForProcessEnd(pid: number) {
  const running = process.platform === "linux" ? isAlive : isRunning;
  await vi.waitUntil(() => !running(pid), { timeout: 2000, interval: 20 });
}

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

test("folder removal waits for the last server write and closes inherited pipes", async () => {
  const folder = await temporaryFolder();
  const server = startProcess(
    [
      "-e",
      `
      const { spawn } = require("node:child_process");
      const { writeFileSync } = require("node:fs");
      process.on("SIGTERM", () => {
        writeFileSync("last", "finished");
        process.exit(0);
      });
      spawn(process.execPath, ["-e", "console.error('ready', process.pid); setInterval(() => {}, 60000)"], {
        stdio: ["ignore", "inherit", "inherit"],
      });
    `,
    ],
    { cwd: folder.path },
  );
  await server.waitForLog(/ready \d+\n/);
  const pid = Number(/ready (\d+)\n/.exec(server.stderr())?.[1]);
  let closed = false;
  server.child.once("close", () => {
    closed = true;
  });
  const listeners = server.child.listenerCount("close");
  killStartedServers();
  try {
    expect(server.child.listenerCount("close")).toBeGreaterThan(listeners);
    const removal = folder.remove();
    await server.exited;
    await waitForProcessEnd(pid);
    await removal;
    expect(closed).toBe(true);
    expect(server.child.stdout?.closed).toBe(true);
    expect(server.child.stderr?.closed).toBe(true);
    expect(server.child.exitCode).toBe(0);
    expect(existsSync(folder.path)).toBe(false);
  } finally {
    if (!closed) {
      try {
        process.kill(pid, "SIGKILL");
      } catch (error) {
        expect(error).toMatchObject({ code: "ESRCH" });
      }
    }
  }
});

test("a server that exits on its own drains both streams before reporting completion", async () => {
  const server = startProcess(["-e", "console.error('finished')"]);
  let tracked = false;
  server.child.once("exit", () => {
    killStartedServers();
    tracked = isStopping(server.child);
  });
  await server.exited;
  expect(tracked).toBe(true);
  expect(isStopping(server.child)).toBe(false);
  expect(server.stderr()).toBe("finished\n");
});

test("a server that closes in time leaves no timer or pending shutdown", async () => {
  const server = startProcess(["-e", "console.error('ready'); setInterval(() => {}, 60000)"]);
  await server.waitForLog(/ready/);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const closed = once(server.child, "close");
    killStartedServers();
    expect(isStopping(server.child)).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    await closed;
    expect(server.child.signalCode).toBe("SIGTERM");
    expect(isStopping(server.child)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("a server ignoring SIGTERM cannot block folder removal", async () => {
  const folder = await temporaryFolder();
  const server = startProcess([
    "-e",
    "process.on('SIGTERM', () => {}); console.error('ready'); setInterval(() => {}, 60000)",
  ]);
  const { child } = server;
  onTestFinished(async () => {
    vi.useRealTimers();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
  });
  await server.waitForLog(/ready/);
  const pid = child.pid!;
  const kill = vi.spyOn(process, "kill");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    killStartedServers();
    const removal = folder.remove();
    vi.advanceTimersByTime(3999);
    expect(kill).not.toHaveBeenCalledWith(-pid, "SIGKILL");
    expect(isRunning(pid)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(kill).toHaveBeenCalledWith(-pid, "SIGKILL");
    await removal;
    expect(child.signalCode).toBe("SIGKILL");
    expect(existsSync(folder.path)).toBe(false);
  } finally {
    vi.useRealTimers();
    kill.mockRestore();
  }
});

test("interrupting the runner ends both active and stopping servers", async () => {
  const supportUrl = new URL("./test-support.ts", import.meta.url).href;
  const runner = startProcess(
    [
      "--input-type=module",
      "-e",
      `
    import { startProcess, killStartedServers } from ${JSON.stringify(supportUrl)};
    const start = async () => {
      const server = startProcess(["-e", "process.on('SIGTERM', () => {}); console.error('ready'); setInterval(() => {}, 60000)"]);
      await server.waitForLog(/ready/);
      return server.child.pid;
    };
    const stopping = await start();
    killStartedServers();
    const active = await start();
    console.error(stopping, active);
  `,
    ],
    { env: { TMPDIR: tmpdir() } },
  );
  await runner.waitForLog(/^\d+ \d+\n/m);
  const pids = /^(\d+) (\d+)\n/m.exec(runner.stderr())!.slice(1).map(Number);
  runner.child.kill("SIGINT");
  await runner.exited;
  await Promise.all(
    pids.map(async (pid) => {
      try {
        await waitForProcessEnd(pid);
      } catch (error) {
        process.kill(pid, "SIGKILL");
        throw error;
      }
    }),
  );
});

describe("compile cache in isolatedEnvironment", () => {
  test("passes a temporary compile cache folder to child processes and removes it", async () => {
    const previous = process.env.WHALESHARK_COMPILE_CACHE;
    delete process.env.WHALESHARK_COMPILE_CACHE;
    try {
      const env = isolatedEnvironment();
      const cacheDir = env.NODE_COMPILE_CACHE;
      expect(cacheDir).toBeDefined();
      expect(existsSync(cacheDir as string)).toBe(true);
      expect(resolve(cacheDir as string).startsWith(resolve(homedir()))).toBe(false);
      expect(env.PATH?.split(delimiter)[0]).toBe(join(dirname(cacheDir as string), "bin"));

      const child = startProcess([
        "-e",
        "process.stdout.write(process.env.NODE_COMPILE_CACHE ?? '')",
      ]);
      const exit = await child.exited;
      expect(exit.code).toBe(0);
      expect(child.stdout()).toBe(cacheDir);

      removeIsolatedEnvironment();
      expect(existsSync(cacheDir as string)).toBe(false);
    } finally {
      if (previous !== undefined) process.env.WHALESHARK_COMPILE_CACHE = previous;
    }
  });

  test("shares WHALESHARK_COMPILE_CACHE across isolated environments without deleting it per file", () => {
    const shared = tempFolder("ws-shared-cache-");
    const previous = process.env.WHALESHARK_COMPILE_CACHE;
    process.env.WHALESHARK_COMPILE_CACHE = shared;
    try {
      const first = isolatedEnvironment();
      const firstHome = first.HOME as string;
      expect(first.NODE_COMPILE_CACHE).toBe(shared);
      removeIsolatedEnvironment();
      expect(existsSync(firstHome)).toBe(false);
      expect(existsSync(shared)).toBe(true);

      const second = isolatedEnvironment();
      expect(second.NODE_COMPILE_CACHE).toBe(shared);
      removeIsolatedEnvironment();
      expect(existsSync(shared)).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.WHALESHARK_COMPILE_CACHE;
      else process.env.WHALESHARK_COMPILE_CACHE = previous;
    }
  });

  test("removes a read-only compile cache without throwing", () => {
    const previous = process.env.WHALESHARK_COMPILE_CACHE;
    delete process.env.WHALESHARK_COMPILE_CACHE;
    try {
      const env = isolatedEnvironment();
      const cacheDir = env.NODE_COMPILE_CACHE as string;
      const nested = join(cacheDir, "entry");
      mkdirSync(nested);
      const file = join(nested, "cache.bin");
      writeFileSync(file, "compiled");
      chmodSync(file, 0o444);
      chmodSync(nested, 0o555);
      chmodSync(cacheDir, 0o555);

      expect(() => removeIsolatedEnvironment()).not.toThrow();
      expect(existsSync(cacheDir)).toBe(false);
    } finally {
      if (previous !== undefined) process.env.WHALESHARK_COMPILE_CACHE = previous;
    }
  });

  test("removes its temporary folder when terminated by SIGTERM without explicit cleanup", async () => {
    const supportUrl = new URL("./test-support.ts", import.meta.url).href;
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
          import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
          import { dirname, join } from "node:path";
          import { isolatedEnvironment } from ${JSON.stringify(supportUrl)};
          delete process.env.WHALESHARK_COMPILE_CACHE;
          const env = isolatedEnvironment();
          const cache = env.NODE_COMPILE_CACHE;
          const nested = join(cache, "sub");
          mkdirSync(nested);
          writeFileSync(join(nested, "data"), "x");
          chmodSync(join(nested, "data"), 0o444);
          chmodSync(nested, 0o555);
          process.stdout.write(JSON.stringify({ root: dirname(env.HOME), cache }) + "\\n");
          setInterval(() => {}, 60000);
        `,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let paths: { root: string; cache: string } | undefined;
    try {
      const line = await new Promise<string>((resolveLine, rejectLine) => {
        let buffer = "";
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
          buffer += chunk;
          const end = buffer.indexOf("\n");
          if (end !== -1) resolveLine(buffer.slice(0, end));
        });
        child.once("exit", () => rejectLine(new Error("Child exited before printing paths")));
      });
      paths = JSON.parse(line) as { root: string; cache: string };
      expect(existsSync(paths.root)).toBe(true);
      const exited = new Promise<void>((resolveExit) => child.once("exit", () => resolveExit()));
      child.kill("SIGTERM");
      await exited;
      expect(existsSync(paths.cache)).toBe(false);
      expect(existsSync(paths.root)).toBe(false);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      if (paths && existsSync(paths.root)) {
        chmodSync(paths.cache, 0o755);
        chmodSync(join(paths.cache, "sub"), 0o755);
        rmSync(paths.root, { recursive: true, force: true });
      }
    }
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

  test("acp stand-in falls through when forget arguments include --version", () => {
    const home = tempFolder("ws-acp-forget-");
    const sessions = join(home, ".acp-stand-in");
    mkdirSync(sessions, { recursive: true });
    const sessionFile = join(sessions, "stand-in-session-1");
    writeFileSync(sessionFile, "0");

    for (const extra of [
      ["forget", "stand-in-session-1", "--version"],
      ["forget-stand-in-title", "stand-in-session-1", "--version"],
      ["forget", "--version"],
    ]) {
      const { fast, full } = runStandIn(acpStandIn({ version: "1.2.3" }), extra, {
        env: { HOME: home },
      });
      expect(fast.status).toBe(0);
      expect(fast.stdout).toBe("1.2.3\n");
      expect(fast.status).toBe(full.status);
      expect(fast.stdout).toBe(full.stdout);
      expect(fast.stderr).toBe(full.stderr);
      expect(existsSync(sessionFile)).toBe(true);
    }

    const { fast, full } = (() => {
      const program = acpStandIn({ version: "1.2.3" });
      const baseEnv = { ...isolatedEnvironment(), HOME: home };
      const fastRun = spawnSync(
        program.command,
        [...program.args, "forget", "stand-in-session-1"],
        { env: baseEnv, encoding: "utf8" },
      );
      expect(existsSync(sessionFile)).toBe(false);
      writeFileSync(sessionFile, "0");
      const fullRun = spawnSync(
        program.command,
        [...program.args, "forget", "stand-in-session-1"],
        { env: { ...baseEnv, WHALESHARK_NO_FAST_PATH: "1" }, encoding: "utf8" },
      );
      expect(existsSync(sessionFile)).toBe(false);
      return { fast: fastRun, full: fullRun };
    })();
    expect(fast.status).toBe(full.status);
    expect(fast.stdout).toBe(full.stdout);
    expect(fast.stderr).toBe(full.stderr);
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
  async function runTurn(paced: boolean, script: string) {
    const folder = tempFolder("ws-fake-pace-");
    const probe = join(folder, "record-sleeps.cjs");
    const calls = join(folder, "sleeps");
    writeFileSync(calls, "");
    writeFileSync(
      probe,
      `
      const timers = require("node:timers/promises");
      timers.setTimeout = async ms => require("node:fs").appendFileSync("sleeps", ms + "\\n");
      require("node:module").syncBuiltinESMExports();
    `,
    );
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
      env: { ...isolatedEnvironment(), NODE_OPTIONS: "--require=" + probe },
      processes: new MemoryProcesses(),
    });
    try {
      await session.startTurn(script, []);
      await done;
      const normalized = events.map((event) =>
        "key" in event && typeof event.key === "string"
          ? { ...event, key: event.key.replace(/^\d+-/u, "pid-") }
          : event,
      );
      return { events: normalized, sleeps: readFileSync(calls, "utf8") };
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
    expect(unpaced.sleeps).toBe("");
    expect(paced.sleeps).toContain("50\n");
  });

  async function runFakeProgram(lines: readonly Record<string, unknown>[]) {
    const program = fileURLToPath(new URL("./fake-agent-program.ts", import.meta.url));
    const child = spawn(
      process.execPath,
      ["--disable-sigusr1", program, "s1", "full-access", "trusted", "", ""],
      {
        env: { ...isolatedEnvironment(), WHALESHARK_FAKE_PACED: "1" },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    try {
      const events: Record<string, unknown>[] = [];
      let buffer = "";
      const finished = new Promise<void>((resolveDone, rejectDone) => {
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
          buffer += chunk;
          for (let nl = buffer.indexOf("\n"); nl !== -1; nl = buffer.indexOf("\n")) {
            const line = buffer.slice(0, nl);
            buffer = buffer.slice(nl + 1);
            if (!line) continue;
            const parsed = JSON.parse(line) as Record<string, unknown>;
            events.push(parsed);
            if (parsed.type === "turn-ended") resolveDone();
          }
        });
        child.once("exit", (code) => rejectDone(new Error(`Fake agent exited early (${code})`)));
      });
      child.stdin.write(lines.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
      await finished;
      return events;
    } finally {
      child.stdin.end();
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  }

  test("fake agent preserves steers and interrupts arriving with a tools- turn", async () => {
    const relayEvents = await runFakeProgram([
      { type: "tools", url: "http://127.0.0.1:1", token: "t", servers: [] },
      { type: "turn", text: "tools-relay" },
      { type: "steer", key: "s1", text: "keep going" },
    ]);
    expect(relayEvents).toContainEqual({ type: "message-taken", key: "s1" });
    expect(
      relayEvents.some(
        (event) =>
          event.type === "item-added" &&
          (event.content as { text?: string } | undefined)?.text === "Steered: keep going",
      ),
    ).toBe(true);
    expect(relayEvents.at(-1)).toMatchObject({ type: "turn-ended", outcome: "done" });

    const unknownEvents = await runFakeProgram([
      { type: "turn", text: "tools-unknown" },
      { type: "steer", key: "s2", text: "keep going" },
    ]);
    expect(unknownEvents).toContainEqual({ type: "message-taken", key: "s2" });
    expect(unknownEvents.at(-1)).toMatchObject({ type: "turn-ended", outcome: "done" });

    const interruptedEvents = await runFakeProgram([
      { type: "tools", url: "http://127.0.0.1:1", token: "t", servers: [] },
      { type: "turn", text: "tools-relay" },
      { type: "interrupt" },
    ]);
    expect(interruptedEvents.at(-1)).toMatchObject({ type: "turn-ended", outcome: "interrupted" });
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
    await agent.close();
    expect(await exitSignal).toBe("SIGKILL");
    expect(logs.some((line) => line.includes("so it gets SIGKILL"))).toBe(true);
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
      const agent = new AgentProcess(
        child as unknown as import("node:child_process").ChildProcess,
        {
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
        },
      );
      child.emit("exit", 0, null);
      child.emit("close", 0, null);

      vi.useFakeTimers();
      try {
        const closing = agent.close();
        await vi.advanceTimersByTimeAsync(150);
        expect(groupChecks).toBeGreaterThan(0);
        expect(signals).toEqual(["SIGTERM"]);
        alive = false;
        await vi.runAllTimersAsync();
        await closing;
      } finally {
        vi.useRealTimers();
      }
      expect(groupChecks).toBeLessThan(100);
      expect(signals).toEqual(["SIGTERM"]);
    } finally {
      spy.mockRestore();
    }
  });
});

test("a ping records the combined payload before later writes", () => {
  const home = tempFolder("ws-progress-");
  startCountingPayload(home);
  expect(payloadBytes(home)).toBe(0);
  wrotePayload(16384, home);
  wrotePayload(65536, home);
  recordReply(home, payloadBytes(home));
  wrotePayload(16384, home);
  expect(replyProgress(home)).toBe(81920);
  expect(payloadBytes(home)).toBe(98304);
});

test.each(["exit", "signal"])(
  "a connection lost to server %s includes the last stderr",
  async (how) => {
    const dir = tempFolder("ws-crash-");
    const path = join(dir, "server.sock");
    const hello = concatBytes(
      preamble,
      encodeMessage({
        type: "hello",
        protocol: protocolMajor,
        features: [],
        app: { name: "test", version: "1.0.0" },
      }),
    );
    const server = startProcess([
      "-e",
      `
    require("node:net").createServer(socket=>{
      socket.once("data",()=>{
        socket.write(Buffer.from(${JSON.stringify(hello.toString("base64"))},"base64"));
        socket.once("data",()=>{
          require("node:fs").writeSync(2,"last diagnostic\\n");
          ${how === "exit" ? "process.exit(23)" : "process.kill(process.pid,'SIGKILL')"}
        });
      });
    }).listen(${JSON.stringify(path)},()=>console.error("ready"));
  `,
      "--",
      "run",
      "--data-dir",
      dir,
    ]);
    await server.waitForLog(/ready/);
    const client = await connectProtocolClient(path);
    const signal = AbortSignal.abort();
    await expect(client.client.call("ping", undefined, { signal })).rejects.toBe(signal.reason);
    const reason = new Error("cancelled by caller");
    await expect(
      client.client.call("ping", undefined, { signal: AbortSignal.abort(reason) }),
    ).rejects.toBe(reason);
    expect(reason.message).toBe("cancelled by caller");
    await expect(client.client.call("ping")).rejects.toThrow(
      how === "exit"
        ? /exit code 23[\s\S]*last diagnostic/
        : /signal SIGKILL[\s\S]*last diagnostic/,
    );
  },
);
