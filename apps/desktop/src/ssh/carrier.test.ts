import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { connect, type Socket } from "node:net";
import {
  chmodSync,
  renameSync,
  unlinkSync,
  statSync,
  symlinkSync,
  readFileSync,
  existsSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { ConnectFailure } from "../server-state";
import {
  BannerReader,
  killAfterMs,
  killRunningSsh,
  maxBytesBeforeStatus,
  maxStatusLineBytes,
  maxStderrBytes,
  parseStatus,
  sshCarrier,
  statusDeadlineMs,
  StatusReader,
  type SshCarrierDeps,
} from "./carrier";
import { AskpassServer, type Prompt } from "./askpass-server";
import { sshArguments } from "./command";
import { entry, fakeSpawn, helper, temporaryFolder } from "./test-support";

const okLine = "WHALESHARK-ATTACH 1 ok\n";
const unknownStatus = `${entry.name} answered with a status this app does not know. Update this app.`;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const settle = () => vi.advanceTimersByTimeAsync(0);

function setup(overrides: Partial<SshCarrierDeps> = {}) {
  const { spawn, spawned } = fakeSpawn();
  const log: string[] = [];
  const open = sshCarrier({
    entry: () => entry,
    openssh: async () => ({ ok: true }),
    control: (id) => ({ ok: true, path: `/run/ws/${id}.ctl` }),
    hint: async () => undefined,
    spawn,
    env: { PATH: "/bin", SSH_ASKPASS: "/x", DISPLAY: ":0", SSH_AUTH_SOCK: "/agent" },
    home: "/home/u",
    log: (line) => log.push(line),
    ...overrides,
  });
  const record = {
    connected: 0,
    drained: 0,
    failures: [] as ConnectFailure[],
    data: [] as Buffer[],
    closed: 0,
    order: [] as string[],
  };
  const start = (kind: "person" | "background" = "background") =>
    open(
      {
        drained: () => record.drained++,
        connected: () => {
          record.connected++;
          record.order.push("connected");
        },
        failed: (failure) => {
          record.failures.push(failure);
          record.order.push("failed");
        },
        data: (bytes) => {
          record.data.push(Buffer.from(bytes));
          record.order.push("data");
        },
        closed: () => {
          record.closed++;
          record.order.push("closed");
        },
      },
      kind,
    );
  const run = async (kind: "person" | "background" = "background") => {
    const carrier = start(kind);
    await settle();
    const child = spawned.at(-1)!.child;
    return { carrier, child };
  };
  const runWithoutSsh = async () => {
    start();
    await settle();
  };
  return { open, start, run, runWithoutSsh, spawned, record, log };
}

const received = (record: ReturnType<typeof setup>["record"]) => Buffer.concat(record.data);

describe("starting ssh", () => {
  test("runs ssh with the arguments of the entry, in its own process group, with no way to ask", async () => {
    const { run, spawned } = setup();
    await run();
    const call = spawned[0]!;
    const expected = sshArguments(entry, "/run/ws/0123456789ab.ctl", { home: "/home/u" });
    expect(call.command).toBe("ssh");
    expect(call.args).toEqual((expected as { args: string[] }).args);
    expect(call.options).toMatchObject({ detached: true, stdio: ["pipe", "pipe", "pipe"] });
    const env = (call.options as { env: NodeJS.ProcessEnv }).env;
    expect(env.SSH_ASKPASS_REQUIRE).toBe("never");
    expect(env).not.toHaveProperty("SSH_ASKPASS");
    expect(env).not.toHaveProperty("DISPLAY");
    expect(env.SSH_AUTH_SOCK).toBe("/agent");
  });

  test("passes test-only arguments first", async () => {
    const { run, spawned } = setup({ extraArgs: ["-F", "/tmp/c"] });
    await run();
    expect(spawned[0]?.args.slice(0, 2)).toEqual(["-F", "/tmp/c"]);
  });

  test("starts ssh through the launcher, with the same arguments", async () => {
    const { run, spawned } = setup({ launcher: async () => ["become", "--now"] });
    await run();
    const expected = sshArguments(entry, "/run/ws/0123456789ab.ctl", { home: "/home/u" });
    expect(spawned[0]?.command).toBe("become");
    expect(spawned[0]?.args).toEqual(["--now", "ssh", ...(expected as { args: string[] }).args]);
  });

  test("reads the entry at the time it starts, so an edit reaches the next attempt", async () => {
    let current = entry;
    const { run, spawned } = setup({ entry: () => current });
    current = { ...entry, host: "other.example.test" };
    await run();
    expect(spawned[0]?.args).toContain("other.example.test");
  });

  test("starts no ssh when the OpenSSH check failed, and says why", async () => {
    const {
      runWithoutSsh: run,
      spawned,
      record,
      log,
    } = setup({
      openssh: async () => ({
        ok: false,
        message: "The ssh program was not found. Install OpenSSH 8.4 or newer.",
      }),
    });
    await run();
    expect(spawned).toEqual([]);
    expect(record.failures).toEqual([
      {
        message: "The ssh program was not found. Install OpenSSH 8.4 or newer.",
        outcome: {
          state: "unavailable",
          message: "The ssh program was not found. Install OpenSSH 8.4 or newer.",
        },
      },
    ]);
    expect(log).toEqual([`SSH ${entry.id}: openssh (exit none)`]);
  });

  test("starts no ssh when the private folder or control path cannot be used", async () => {
    const {
      runWithoutSsh: run,
      spawned,
      record,
    } = setup({
      control: () => ({
        ok: false,
        message: "The control socket path /x is longer than 100 bytes.",
      }),
    });
    await run();
    expect(spawned).toEqual([]);
    expect(record.failures[0]?.outcome).toEqual({
      state: "unavailable",
      message: "The control socket path /x is longer than 100 bytes.",
    });
  });

  test("starts no ssh for an entry that is not valid", async () => {
    const {
      runWithoutSsh: run,
      spawned,
      record,
    } = setup({
      entry: () => ({ ...entry, host: "-oProxyCommand=x" }),
    });
    await run();
    expect(spawned).toEqual([]);
    expect(record.failures[0]?.outcome).toMatchObject({ state: "unavailable" });
  });

  test("fails when ssh cannot be started", async () => {
    const throwing = setup({
      spawn: (() => {
        throw Object.assign(new Error("spawn"), { code: "EAGAIN" });
      }) as never,
    });
    await throwing.runWithoutSsh();
    expect(throwing.record.failures[0]?.outcome).toEqual({
      state: "unavailable",
      message: "The ssh program could not be started (EAGAIN)",
    });
    const missing = setup();
    const { child } = await missing.run();
    child.emit("error", Object.assign(new Error("x"), { code: "ENOENT" }));
    expect(missing.record.failures[0]?.outcome).toEqual({
      state: "unavailable",
      message: "The ssh program was not found. Install OpenSSH 8.4 or newer.",
    });
  });

  test("a start closed before ssh was started starts none", async () => {
    let release!: () => void;
    const { start, spawned, record } = setup({
      openssh: () => new Promise((resolve) => (release = () => resolve({ ok: true }))),
    });
    const carrier = start();
    await settle();
    carrier.close();
    release();
    await settle();
    expect(spawned).toEqual([]);
    expect(record.failures).toEqual([]);
  });
});

describe("the status line", () => {
  test("discards what comes before it, then connects and passes the bytes after it on unchanged", async () => {
    const { run, record } = setup();
    const { child } = await run();
    child.out("Welcome to the box\nLast login: never\n");
    expect(record.order).toEqual([]);
    child.out(okLine, "\u0002\u0000\u0001abc");
    child.out(Buffer.from([0, 255, 2, 10, 13, 0x57]));
    expect(record.order).toEqual(["connected", "data", "data"]);
    expect(received(record)).toEqual(Buffer.from([2, 0, 1, 97, 98, 99, 0, 255, 2, 10, 13, 0x57]));
  });

  test("passes everything in the chunk after the status line, and nothing of the line", async () => {
    const { run, record } = setup();
    const { child } = await run();
    child.out(Buffer.concat([Buffer.from(`junk${okLine}`), Buffer.from([1, 2, 3])]));
    expect(received(record)).toEqual(Buffer.from([1, 2, 3]));
    expect(record.connected).toBe(1);
  });

  test("finds a status line that arrives in pieces, and one that follows text with no line break", async () => {
    const { run, record } = setup();
    const { child } = await run();
    for (const piece of ["login banner no newline WHAL", "ESHARK-ATTA", "CH 1 ", "ok", "\n", "x"]) {
      child.out(piece);
    }
    expect(record.connected).toBe(1);
    expect(received(record).toString()).toBe("x");
  });

  test("reads at most 64 KiB before the line: exactly that much is fine", async () => {
    expect(maxBytesBeforeStatus).toBe(65536);
    const { run, record } = setup();
    const { child } = await run();
    for (let sent = 0; sent < maxBytesBeforeStatus; sent += 4096)
      child.out(Buffer.alloc(4096, 0x61));
    child.out(okLine);
    expect(record.connected).toBe(1);
    expect(record.failures).toEqual([]);
  });

  test("fails with more than 64 KiB before the line, naming the machine", async () => {
    const { run, record, log } = setup();
    const { child } = await run();
    child.out(Buffer.alloc(maxBytesBeforeStatus + 1, 0x61), okLine);
    expect(record.connected).toBe(0);
    const message = `The machine printed more than 64 KiB before the server answered. Check the login scripts on ${entry.name}.`;
    expect(record.failures).toEqual([{ message, outcome: { state: "unavailable", message } }]);
    expect(log).toEqual([`SSH ${entry.id}: too-much-output (exit none)`]);
    expect(child.signals).toEqual(["SIGTERM"]);
  });

  test("fails with more than 64 KiB that holds no line at all, in small pieces", async () => {
    const { run, record } = setup();
    const { child } = await run();
    for (let sent = 0; sent <= maxBytesBeforeStatus + 64; sent += 64)
      child.out(Buffer.alloc(64, 0x61));
    expect(record.failures).toHaveLength(1);
    expect(JSON.stringify(record.failures[0]?.outcome)).toContain("64 KiB");
  });

  test("a status line of 128 bytes is read, and one of 129 fails", async () => {
    expect(maxStatusLineBytes).toBe(128);
    const lineOf = (bytes: number) =>
      `WHALESHARK-ATTACH 1 unusable ${"A".repeat(bytes - "WHALESHARK-ATTACH 1 unusable ".length)}\n`;
    const fits = setup();
    (await fits.run()).child.out(lineOf(128));
    expect(fits.record.failures[0]?.outcome).toEqual({
      state: "unavailable",
      message: `The server on ${entry.name} cannot open its socket`,
    });
    const tooLong = setup();
    (await tooLong.run()).child.out(lineOf(129));
    expect(tooLong.record.failures[0]?.outcome).toEqual({
      state: "unavailable",
      message: unknownStatus,
    });
  });

  test("a status line with no end in 129 bytes fails without waiting for its line break", async () => {
    const { run, record } = setup();
    const { child } = await run();
    child.out(`WHALESHARK-ATTACH 1 ${"x".repeat(108)}`);
    expect(record.failures).toEqual([]);
    child.out("x");
    expect(record.failures[0]?.outcome).toEqual({ state: "unavailable", message: unknownStatus });
  });

  const failureOf = async (text: string) => {
    const { run, record, log } = setup();
    const { child } = await run();
    child.out(text);
    return { outcome: record.failures[0]?.outcome, record, child, log };
  };

  test("not-installed", async () => {
    const result = await failureOf("WHALESHARK-ATTACH 1 not-installed\n");
    expect(result.outcome).toEqual({ state: "not-installed", reason: "missing" });
    expect(result.log).toEqual([`SSH ${entry.id}: not-installed (exit none)`]);
  });

  test("not-running", async () => {
    expect((await failureOf("WHALESHARK-ATTACH 1 not-running\n")).outcome).toEqual({
      state: "not-running",
    });
  });

  test("unusable with a good code, keeps the code", async () => {
    expect((await failureOf("WHALESHARK-ATTACH 1 unusable EACCES\n")).outcome).toEqual({
      state: "unavailable",
      message: `The server on ${entry.name} cannot open its socket (EACCES)`,
    });
    expect(
      (await failureOf(`WHALESHARK-ATTACH 1 unusable ${"A".repeat(32)}\n`)).outcome,
    ).toMatchObject({
      message: `The server on ${entry.name} cannot open its socket (${"A".repeat(32)})`,
    });
  });

  test.each([
    ["a code over 32 bytes", `WHALESHARK-ATTACH 1 unusable ${"A".repeat(33)}\n`],
    ["a code with other characters", "WHALESHARK-ATTACH 1 unusable eacces\n"],
    ["a code with a space", "WHALESHARK-ATTACH 1 unusable E ACCES\n"],
    ["a code with a symbol", "WHALESHARK-ATTACH 1 unusable E$X\n"],
  ])("unusable with %s drops the code", async (_name, line) => {
    expect((await failureOf(line)).outcome).toEqual({
      state: "unavailable",
      message: `The server on ${entry.name} cannot open its socket`,
    });
  });

  test.each([
    "WHALESHARK-ATTACH 1 frobnicate\n",
    "WHALESHARK-ATTACH 2 ok\n",
    "WHALESHARK-ATTACH ok\n",
    "WHALESHARK-ATTACH 1 ok extra\n",
    "WHALESHARK-ATTACH 1 unusable\n",
    "WHALESHARK-ATTACH 1 unusable \n",
    "WHALESHARK-ATTACH 1 OK\n",
    "WHALESHARK-ATTACH 1\n",
    "WHALESHARK-ATTACH 1 ok\r\n",
  ])("%j is a status this app does not know", async (line) => {
    expect((await failureOf(line)).outcome).toEqual({
      state: "unavailable",
      message: unknownStatus,
    });
  });

  test("ends the ssh after a status that is not ok, with SIGKILL 2 seconds later if it stays", async () => {
    const { child } = await failureOf("WHALESHARK-ATTACH 1 not-running\n");
    expect(child.signals).toEqual(["SIGTERM"]);
    const stubborn = setup();
    const run = await stubborn.run();
    run.child.endsOn = [];
    run.child.out("WHALESHARK-ATTACH 1 not-installed\n");
    expect(run.child.signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(killAfterMs - 1);
    expect(run.child.signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(run.child.signals).toEqual(["SIGTERM", "SIGKILL"]);
  });

  test("an exit with the usage code and no status line is an old server", async () => {
    const { run, record, log } = setup();
    const { child } = await run();
    child.err("Unknown command: attach\n");
    child.end(2);
    await settle();
    expect(record.failures).toEqual([
      { message: "", outcome: { state: "not-installed", reason: "old" } },
    ]);
    expect(log).toEqual([`SSH ${entry.id}: old-server (exit 2)`]);
  });

  test("no line within 30 seconds ends the process and fails", async () => {
    expect(statusDeadlineMs).toBe(30_000);
    const { run, record, log } = setup();
    const { child } = await run();
    child.out("still starting\n");
    await vi.advanceTimersByTimeAsync(statusDeadlineMs - 1);
    expect(record.failures).toEqual([]);
    expect(child.signals).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(record.failures[0]?.outcome).toEqual({
      state: "unavailable",
      message: `${entry.name} did not answer within 30 seconds`,
    });
    expect(child.signals).toEqual(["SIGTERM"]);
    expect(log).toEqual([`SSH ${entry.id}: no-answer (exit none)`]);
  });

  test("the 30 seconds count from the start of ssh, and stop at the status line", async () => {
    const { run, record } = setup();
    const { child } = await run();
    await vi.advanceTimersByTimeAsync(20_000);
    child.out(okLine);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(record.failures).toEqual([]);
    expect(child.signals).toEqual([]);
  });
});

describe("what ssh printed on standard error", () => {
  const ended = async (stderr: string, code: number | null) => {
    const { run, record, log } = setup();
    const { child } = await run();
    child.err(stderr);
    child.end(code);
    await settle();
    return { failure: record.failures[0], log, record };
  };

  test("classifies the end of an ssh with no line, and logs the classification and the exit code only", async () => {
    const secret = "alice@box: Permission denied (publickey,password). token=hunter2";
    const { failure, log } = await ended(secret, 255);
    expect(failure?.outcome).toMatchObject({
      state: "needs-person",
      reason: "auth",
      message: secret,
    });
    expect(log).toEqual([`SSH ${entry.id}: auth (exit 255)`]);
    expect(JSON.stringify(log)).not.toContain("hunter2");
  });

  test("a signal is logged as the exit", async () => {
    const { run, log } = setup();
    const { child } = await run();
    child.end(null, "SIGKILL");
    await settle();
    expect(log).toEqual([`SSH ${entry.id}: other (exit SIGKILL)`]);
  });

  test("keeps only the last 16 KiB: an early line is lost, a late one is read", async () => {
    expect(maxStderrBytes).toBe(16 * 1024);
    const filler = `${"x".repeat(99)}\n`.repeat(200);
    expect(filler.length).toBeGreaterThan(maxStderrBytes);
    expect(filler.length).toBeLessThan(maxStderrBytes * 2);
    const early = await ended(`Permission denied\n${filler}`, 255);
    expect(early.failure?.outcome).toMatchObject({ state: "unavailable" });
    const late = await ended(`${filler}${filler}Permission denied\n`, 255);
    expect(late.failure?.outcome).toMatchObject({ state: "needs-person", reason: "auth" });
  });

  test("gives a refused connection the tailnet hint, and no other failure", async () => {
    const hint = vi.fn(async () => "Tailscale is off on this computer. Turn it on and try again.");
    const refused = setup({ hint });
    const { child } = await refused.run();
    child.err("ssh: connect to host box port 22: Connection refused\n");
    child.end(255);
    await settle();
    expect(refused.record.failures[0]?.outcome).toEqual({
      state: "unavailable",
      message: "Connection refused\nTailscale is off on this computer. Turn it on and try again.",
    });
    expect(hint).toHaveBeenCalledWith(entry);
    const denied = setup({ hint });
    const second = await denied.run();
    second.child.err("Permission denied\n");
    second.child.end(255);
    await settle();
    expect(hint).toHaveBeenCalledOnce();
  });

  test("gives a failure that is not about reaching the host no hint", async () => {
    const hint = vi.fn(async () => "hint");
    const { run, record } = setup({ hint });
    const { child } = await run();
    child.err("Kex failed: no matching algorithm\n");
    child.end(255);
    await settle();
    expect(hint).not.toHaveBeenCalled();
    expect(record.failures[0]?.outcome).toEqual({
      state: "unavailable",
      message: "Kex failed: no matching algorithm",
    });
  });

  test("a hint that fails leaves the message as it is", async () => {
    const { run, record } = setup({ hint: async () => Promise.reject(new Error("no")) });
    const { child } = await run();
    child.err("Connection refused\n");
    child.end(255);
    await settle();
    expect(record.failures[0]?.outcome).toEqual({
      state: "unavailable",
      message: "Connection refused",
    });
  });

  test("a close during the hint is not reported", async () => {
    let release!: (hint: string) => void;
    const { run, record } = setup({ hint: () => new Promise((resolve) => (release = resolve)) });
    const { carrier, child } = await run();
    child.err("Connection refused\n");
    child.end(255);
    await settle();
    carrier.close();
    release("late");
    await settle();
    expect(record.failures).toEqual([]);
  });
});

describe("the byte pipe", () => {
  test("writes go to the standard input of ssh, and only after the status line", async () => {
    const { run } = setup();
    const { carrier, child } = await run();
    carrier.write(new Uint8Array([9]));
    expect(child.written).toEqual([]);
    child.out(okLine);
    carrier.write(new Uint8Array([1, 2]));
    carrier.write(new Uint8Array([3]));
    expect(child.written).toEqual([Buffer.from([1, 2]), Buffer.from([3])]);
    child.stdin.destroyed = true;
    carrier.write(new Uint8Array([4]));
    expect(child.written).toHaveLength(2);
  });

  test("a write to an ssh that has gone is not an error", async () => {
    const { run } = setup();
    const { child } = await run();
    child.out(okLine);
    expect(() => child.stdin.emit("error", new Error("EPIPE"))).not.toThrow();
  });

  test("the end of ssh after the line is the end of the connection, after the last bytes", async () => {
    const { run, record } = setup();
    const { child } = await run();
    child.out(okLine, "tail");
    child.end(0);
    expect(record.order).toEqual(["connected", "data", "closed"]);
    expect(record.failures).toEqual([]);
  });

  test("passes frames with every byte value through unchanged", async () => {
    const { run, record } = setup();
    const { child } = await run();
    const bytes = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
    const dataFrame = Buffer.concat([Buffer.from([0x02, 0, 0, 1, 0]), bytes]);
    child.out(okLine);
    child.out(dataFrame.subarray(0, 100), dataFrame.subarray(100));
    expect(received(record)).toEqual(dataFrame);
  });
});

describe("closing", () => {
  test("sends SIGTERM, then SIGKILL 2 seconds later for an ssh that is still running", async () => {
    expect(killAfterMs).toBe(2000);
    const { run } = setup();
    const { carrier, child } = await run();
    child.endsOn = [];
    carrier.close();
    expect(child.signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(1999);
    expect(child.signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(child.signals).toEqual(["SIGTERM", "SIGKILL"]);
  });

  test("never sends SIGKILL to an ssh that has ended", async () => {
    const { run } = setup();
    const { carrier, child } = await run();
    carrier.close();
    expect(child.exitCode === null && child.signalCode === "SIGTERM").toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(child.signals).toEqual(["SIGTERM"]);
  });

  test("killRunningSsh kills every ssh still running, and none that has ended", async () => {
    const live = setup();
    const ended = setup();
    const { child: stays } = await live.run();
    const { child: gone } = await ended.run();
    gone.end(255);
    killRunningSsh();
    expect(stays.signals).toEqual(["SIGKILL"]);
    expect(gone.signals).toEqual([]);
  });

  describe("the control socket", () => {
    let root: string;
    let remove: () => Promise<void>;
    let socket: string;
    beforeEach(async () => {
      ({ path: root, remove } = await temporaryFolder());
      socket = join(root, "box.ctl");
    });
    afterEach(() => remove());
    const onSocket = (overrides: Partial<SshCarrierDeps> = {}) =>
      setup({ control: () => ({ ok: true, path: socket }), ...overrides });

    test("one left behind is gone when ssh starts", async () => {
      writeFileSync(socket, "");
      const { spawn } = fakeSpawn();
      const present: boolean[] = [];
      const { run } = onSocket({
        spawn: ((...args: Parameters<typeof spawn>) => {
          present.push(existsSync(socket));
          return spawn(...args);
        }) as typeof spawn,
      });
      await run().catch(() => {});
      expect(present).toEqual([false]);
    });

    test("is removed when its ssh has ended, before the next one starts", async () => {
      const { run, start, spawned } = onSocket();
      const { child } = await run();
      writeFileSync(socket, "");
      child.end(null, "SIGKILL");
      expect(existsSync(socket)).toBe(false);
      start();
      await settle();
      expect(spawned).toHaveLength(2);
    });

    test("is removed by killRunningSsh, though the ssh never reports its end", async () => {
      const { run } = onSocket();
      const { child } = await run();
      child.endsOn = [];
      writeFileSync(socket, "");
      killRunningSsh();
      expect(existsSync(socket)).toBe(false);
      child.end(null, "SIGKILL");
    });
  });

  test("sends nothing to an ssh that already ended", async () => {
    const { run } = setup();
    const { carrier, child } = await run();
    child.end(255);
    carrier.close();
    expect(child.signals).toEqual([]);
  });

  test("reports nothing after the close", async () => {
    const { run, record } = setup();
    const { carrier, child } = await run();
    child.out(okLine);
    carrier.close();
    child.out("late");
    await settle();
    expect(record.order).toEqual(["connected"]);
    expect(record.closed).toBe(0);
  });

  test("a close while waiting for the status line reports no failure and no deadline", async () => {
    const { run, record } = setup();
    const { carrier, child } = await run();
    carrier.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(record.failures).toEqual([]);
    expect(child.signals).toEqual(["SIGTERM"]);
  });

  test("closing twice sends one signal", async () => {
    const { run } = setup();
    const { carrier, child } = await run();
    child.endsOn = [];
    carrier.close();
    carrier.close();
    expect(child.signals).toEqual(["SIGTERM"]);
  });
});

describe("one ssh at a time for a machine", () => {
  test("a new ssh waits for the one before it to exit", async () => {
    const { start, spawned } = setup();
    const first = start();
    await settle();
    const firstChild = spawned[0]!.child;
    firstChild.endsOn = [];
    first.close();
    start();
    await settle();
    expect(spawned).toHaveLength(1);
    firstChild.end(null, "SIGTERM");
    await settle();
    expect(spawned).toHaveLength(2);
  });

  test("a run that never started an ssh does not hold up the next", async () => {
    const { start, spawned } = setup({ openssh: async () => ({ ok: true }) });
    const first = start();
    first.close();
    await settle();
    start();
    await settle();
    expect(spawned).toHaveLength(1);
  });

  test("a failed run that left its ssh running holds up the next until it exits", async () => {
    const { run, start, spawned } = setup();
    const { child } = await run();
    child.endsOn = [];
    child.out("WHALESHARK-ATTACH 1 not-running\n");
    start();
    await settle();
    expect(spawned).toHaveLength(1);
    child.end(9);
    await settle();
    expect(spawned).toHaveLength(2);
  });

  test("a run closed before its ssh started does not let the next overtake an earlier one", async () => {
    const { start, spawned } = setup();
    const first = start();
    await settle();
    spawned[0]!.child.endsOn = [];
    first.close();
    start().close();
    start();
    await settle();
    expect(spawned).toHaveLength(1);
    spawned[0]!.child.end(null, "SIGKILL");
    await settle();
    expect(spawned).toHaveLength(2);
  });

  test("a close while waiting for the previous ssh starts none", async () => {
    const { start, spawned } = setup();
    const first = start();
    await settle();
    spawned[0]!.child.endsOn = [];
    first.close();
    const second = start();
    await settle();
    second.close();
    spawned[0]!.child.end(null, "SIGTERM");
    await settle();
    expect(spawned).toHaveLength(1);
  });
});

describe("reading the status line", () => {
  test("parses every reason", () => {
    expect(parseStatus("WHALESHARK-ATTACH 1 ok")).toEqual({ kind: "ok" });
    expect(parseStatus("WHALESHARK-ATTACH 1 unusable EPERM")).toEqual({
      kind: "unusable",
      code: "EPERM",
    });
    expect(parseStatus("x")).toEqual({ kind: "unknown" });
  });

  test("the reader keeps a partial marker between chunks and discards the rest", () => {
    const reader = new StatusReader();
    expect(reader.push(Buffer.from("junk WHALESHARK-AT"))).toEqual({ kind: "more" });
    expect(reader.push(Buffer.from("TACH 1 ok\nrest"))).toMatchObject({
      kind: "line",
      text: "WHALESHARK-ATTACH 1 ok",
      rest: Buffer.from("rest"),
    });
  });
});

describe("a failed ssh is the failure of that attempt only", () => {
  test("reports one failure however the process ends afterwards", async () => {
    const { run, record } = setup();
    const { child } = await run();
    child.out("WHALESHARK-ATTACH 1 not-running\n");
    child.end(9);
    await settle();
    expect(record.failures).toHaveLength(1);
    expect(record.closed).toBe(0);
  });

  test("an ssh that ends with a status line already seen as ok after output is not a failure", async () => {
    const { run, record } = setup();
    const { child } = await run();
    child.out(okLine);
    child.err("Connection to box closed by remote host.\n");
    child.end(255);
    expect(record.failures).toEqual([]);
    expect(record.closed).toBe(1);
  });
});

test("reports the bytes waiting on the pipe and when it drains", async () => {
  const { run, record } = setup();
  const { carrier, child } = await run();
  child.out(okLine);
  Object.assign(child.stdin, { writableLength: 1_234 });
  expect(carrier.unsentBytes()).toBe(1_234);
  child.stdin.emit("drain");
  expect(record.drained).toBe(1);
  carrier.close();
});

const url = "https://login.tailscale.com/a/example";
test("a sign-in address is a complete word on a bounded line", () => {
  const reader = new BannerReader();
  for (const invalid of [
    "http://login.tailscale.com/a",
    "https://example@login.tailscale.com/a",
    "https://login.tailscale.com:443/a",
    "https://login.tailscale.com.evil/a",
    "https://login.tailscale.com@evil/a",
    url + "\\x",
    url + "\x01",
    url.padEnd(513, "x"),
    "x".repeat(1025 - url.length - 1) + " " + url,
  ])
    expect([...reader.push(Buffer.from(invalid + "\n"))]).toEqual([]);
  expect([...reader.push(Buffer.from("Go to https://login."))]).toEqual([]);
  expect([...reader.push(Buffer.from("tailscale.com/a/example\r\n"))]).toEqual([url]);
  const largest = url.padEnd(512, "x");
  expect([...reader.push(Buffer.from(" ".repeat(512) + largest + "\n"))]).toEqual([largest]);
});

test("a background sign-in banner stops the ssh immediately", async () => {
  const t = setup();
  const { child } = await t.run();
  child.err(url + "\n");
  expect(child.signals).toEqual(["SIGTERM"]);
  expect(t.record.failures[0].outcome).toEqual({
    state: "needs-person",
    reason: "auth",
    message: "Tailscale asks you to sign in. Press Connect.",
  });
  expect(t.log.join("")).not.toContain(url);
});

test("a missing askpass server only prevents a person attempt", async () => {
  const t = setup();
  t.start("person");
  await settle();
  expect(t.spawned).toHaveLength(0);
  expect(t.record.failures[0].outcome).toMatchObject({ state: "needs-person", reason: "auth" });
  const { carrier } = await t.run();
  expect(t.spawned).toHaveLength(1);
  carrier.close();
});

describe("the private askpass listener", () => {
  let folder: string;
  let remove: () => Promise<void>;
  let prompts: AskpassServer;
  let visible: Prompt | null;
  let path: string;
  const changes = new EventEmitter();
  const page = {
    show: (prompt: Prompt | null) => {
      visible = prompt;
      changes.emit("show");
    },
    open: vi.fn(),
  };
  const sockets: Socket[] = [];
  beforeEach(async () => {
    ({ path: folder, remove } = await temporaryFolder());
    path = join(folder, "askpass.sock");
    prompts = new AskpassServer();
    visible = null;
    page.open.mockClear();
    expect(await prompts.listen(folder, process.execPath, helper)).toBe(true);
    prompts.attach(page);
  });
  afterEach(async () => {
    prompts.close();
    for (const socket of sockets.splice(0)) socket.destroy();
    await remove();
  });

  async function start(machine = entry) {
    const t = setup({
      prompts,
      entry: () => machine,
      control: () => ({ ok: true, path: join(folder, machine.id + ".ctl") }),
    });
    const { child, carrier } = await t.run("person");
    const token = t.spawned[0].options.env!.WHALESHARK_ASKPASS_TOKEN!;
    const line = (prompt: string, kind?: string) => JSON.stringify({ token, prompt, kind }) + "\n";
    return { ...t, child, carrier, line, token };
  }

  async function send(line: string) {
    const socket = connect(path);
    sockets.push(socket);
    let reply = "";
    socket.on("data", (data) => (reply += String(data)));
    const closed = once(socket, "close").then(() => reply);
    await once(socket, "connect");
    if (line) socket.write(line);
    return { socket, closed };
  }
  const received = async () => {
    while (!visible) await once(changes, "show");
    return visible;
  };

  test("the listener and launcher are private and a second app cannot replace either", async () => {
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const program = join(folder, "askpass");
    expect(statSync(program).mode & 0o777).toBe(0o700);
    const other = new AskpassServer();
    expect(await other.listen(folder, process.execPath, helper)).toBe(false);
    expect(readFileSync(program, "utf8")).toBe(
      `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '${process.execPath}' '${helper}' "$@"\n`,
    );
    expect(await (await send("wrong\n")).closed).toBe("");
    for (const name of ["a'b", "a\nb", "a\rb", "a b"]) {
      const executable = join(folder, name);
      const script = executable + ".ts";
      symlinkSync(process.execPath, executable);
      symlinkSync(helper, script);
      expect(await other.listen(join(folder, "new"), executable, helper)).toBe(name === "a b");
      other.close();
      expect(await other.listen(join(folder, "new"), process.execPath, script)).toBe(
        name === "a b",
      );
      other.close();
    }
    expect(await other.listen(join(folder, "new"), "relative", helper)).toBe(false);
    expect(await other.listen(folder.padEnd(78, "x"), process.execPath, helper)).toBe(false);
    expect(await other.listen(join(folder, "new"), process.execPath, join(folder, "missing"))).toBe(
      false,
    );
    other.close();
  });

  test("a second process cannot claim the path during startup and a crash releases the claim", async () => {
    prompts.close();
    const { dev, ino } = statSync(folder, { bigint: true });
    const child = spawn(
      process.execPath,
      [
        "-e",
        'require("node:net").createServer().listen("\\0" + process.argv[1], () => process.send("ready"))',
        `whaleshark-askpass/${dev}/${ino}`,
      ],
      { env: { HOME: folder }, stdio: ["ignore", "ignore", "pipe", "ipc"] },
    );
    const exited = once(child, "exit");
    try {
      await once(child, "message");
      expect(await prompts.listen(folder, process.execPath, helper)).toBe(false);
      expect(existsSync(path)).toBe(false);
    } finally {
      child.kill("SIGKILL");
      await exited;
    }
    expect(await prompts.listen(folder, process.execPath, helper)).toBe(true);
    expect(await (await send("wrong\n")).closed).toBe("");
  });

  test("only an abandoned socket can be replaced", async () => {
    prompts.close();
    const child = spawn(
      process.execPath,
      [
        "-e",
        'require("node:net").createServer().listen(process.argv[1], () => process.exit(0))',
        path,
      ],
      { env: { HOME: folder } },
    );
    expect((await once(child, "exit"))[0]).toBe(0);
    expect(statSync(path).isSocket()).toBe(true);
    chmodSync(folder, 0o300);
    try {
      expect(await prompts.listen(folder, process.execPath, helper)).toBe(false);
    } finally {
      chmodSync(folder, 0o700);
    }
    const pending = prompts.listen(folder, process.execPath, helper);
    const backup = join(folder, "original");
    renameSync(path, backup);
    writeFileSync(path, "replacement");
    expect(await pending).toBe(false);
    expect(readFileSync(path, "utf8")).toBe("replacement");
    unlinkSync(path);
    renameSync(backup, path);
    const results = await Promise.all(
      [prompts, new AskpassServer()].map(async (listener) => {
        const listening = await listener.listen(folder, process.execPath, helper);
        return { listener, listening };
      }),
    );
    try {
      expect(results.filter((r) => r.listening)).toHaveLength(1);
      expect(await (await send("wrong\n")).closed).toBe("");
    } finally {
      for (const { listener } of results) listener.close();
    }
    writeFileSync(path, "keep");
    expect(await prompts.listen(folder, process.execPath, helper)).toBe(false);
    expect(readFileSync(path, "utf8")).toBe("keep");
  });

  test("neither page can act while a replaced page's attempt is cancelling", () => {
    const cancel = vi.fn();
    const attempt = prompts.begin(entry, vi.fn(), cancel)!;
    attempt.banner(url);
    const id = visible!.id;
    const next = { ...page };
    prompts.attach(next);
    expect(cancel).toHaveBeenCalledExactlyOnceWith("Cancelled");
    prompts.respond(page, "open", entry.id, id);
    prompts.respond(next, "open", entry.id, id);
    expect(page.open).not.toHaveBeenCalled();
    attempt.end();
  });

  test.each(["person", "background"] as const)(
    "a %s attempt still has a deadline when pipes stay open after exit",
    async (kind) => {
      const t = setup({ prompts });
      const { child } = await t.run(kind);
      await vi.advanceTimersByTimeAsync(12_000);
      if (kind === "person") {
        const token = t.spawned[0].options.env!.WHALESHARK_ASKPASS_TOKEN;
        await send(JSON.stringify({ token, prompt: "Password:" }) + "\n");
        await received();
        await vi.advanceTimersByTimeAsync(5000);
      }
      child.exitCode = 255;
      child.emit("exit", 255);
      expect(visible).toBeNull();
      await vi.advanceTimersByTimeAsync(17_999);
      expect(t.record.failures).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(t.record.failures[0]?.outcome).toEqual({
        state: "unavailable",
        message: "Build box did not answer within 30 seconds",
      });
      child.emit("close", 255);
      expect(t.record.failures).toHaveLength(1);
    },
  );

  test("a question is shown as plain text with its line breaks", async () => {
    const t = await start();
    await send(t.line("<b>Code</b>\t\n\x1b[31m?"));
    expect((await received()).text).toBe("<b>Code</b>?\n?[31m?");
    t.carrier.close();
  });

  test("refuses missing, malformed, unknown and expired requests with no reply", async () => {
    const t = await start();
    const good = t.line("password:");
    for (const line of [
      "null\n",
      "{\n",
      "{}\n",
      '{"prompt":"password:"}\n',
      good.replace(t.token, "0".repeat(64)),
      t.line("x", "unknown"),
      t.line("é".repeat(2048) + "!"),
      good + good,
      good.slice(0, -1).padEnd(8192, " ") + "\n",
      "x".repeat(8192),
    ])
      expect(await (await send(line)).closed).toBe("");
    t.child.out(okLine);
    expect(await (await send(good)).closed).toBe("");
    expect(visible).toBeNull();
    t.carrier.close();
  });

  test("32 senders may wait five seconds, with no place for a 33rd", async () => {
    const stalled = await Promise.all(Array.from({ length: 32 }, () => send("{")));
    expect(await (await send("")).closed).toBe("");
    await vi.advanceTimersByTimeAsync(4999);
    expect(stalled.every((s) => !s.socket.destroyed)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(await Promise.all(stalled.map((s) => s.closed))).toEqual(Array(32).fill(""));
  });

  test("accepts 8192 bytes including the newline and resumes only the unspent status time", async () => {
    const t = await start();
    await vi.advanceTimersByTimeAsync(12_000);
    const text = "é".repeat(2048);
    const line = t.line(text);
    const { closed } = await send(
      line.slice(0, -1) + " ".repeat(8192 - Buffer.byteLength(line)) + "\n",
    );
    const prompt = await received();
    expect(prompt.text).toBe(text);
    await vi.advanceTimersByTimeAsync(599_999);
    expect(t.record.failures).toEqual([]);
    prompts.respond(page, "answer", entry.id, prompt.id, "é".repeat(511));
    expect(await closed).toBe(JSON.stringify({ answer: "é".repeat(511) }) + "\n");
    await vi.advanceTimersByTimeAsync(17_999);
    expect(t.record.failures).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.record.failures[0].outcome).toMatchObject({
      state: "unavailable",
      message: "Build box did not answer within 30 seconds",
    });
  });

  test("a touch notification may disappear while another machine waits, and only that machine may answer next", async () => {
    const a = await start();
    const b = await start({ ...entry, id: "abcdef123456" });
    const first = await send(a.line("Confirm presence", "none"));
    const touch = await received();
    expect(touch.kind).toBe("information");
    prompts.respond(page, "answer", entry.id, touch.id, "");
    expect(visible).toBe(touch);
    const second = await send(b.line("Password:"));
    await (
      await send("bad\n")
    ).closed;
    expect(visible).toBe(touch);
    first.socket.destroy();
    await first.closed;
    await (
      await send("bad\n")
    ).closed;
    const next = await received();
    expect(next.machine).toBe("abcdef123456");
    for (const action of ["answer", "cancel", "open"] as const) {
      prompts.respond(page, action, entry.id, next.id, "wrong");
      prompts.respond({ ...page }, action, next.machine, next.id, "wrong");
      prompts.respond(page, action, next.machine, touch.id, "wrong");
    }
    expect(visible).toBe(next);
    prompts.respond(page, "answer", next.machine, next.id, "one");
    prompts.respond(page, "answer", next.machine, next.id, "two");
    expect(await second.closed).toBe('{"answer":"one"}\n');
    expect(visible).toBeNull();
    expect(a.record.failures).toEqual([]);
    a.carrier.close();
    b.carrier.close();
  });

  test("a further question withdraws a touch notification and a process exit revokes the whole attempt", async () => {
    const t = await start();
    const first = await send(t.line("Touch the key", "none"));
    expect((await received()).kind).toBe("information");
    const second = await send(t.line("Code?"));
    expect(await first.closed).toBe('{"cancel":true}\n');
    const next = await received();
    expect(next.kind).toBe("question");
    t.child.emit("exit", 255);
    expect(visible).toBeNull();
    prompts.respond(page, "answer", entry.id, next.id, "old");
    expect(await second.closed).toBe('{"cancel":true}\n');
    expect(await (await send(t.line("Password:"))).closed).toBe("");
    t.child.emit("close", 255);
  });

  test("queue time counts toward each question's ten minutes", async () => {
    const a = await start();
    const b = await start({ ...entry, id: "abcdef123456" });
    const one = await send(a.line("One?"));
    await received();
    await vi.advanceTimersByTimeAsync(10_000);
    const two = await send(b.line("Two?"));
    await (
      await send("bad\n")
    ).closed;
    await vi.advanceTimersByTimeAsync(590_000);
    expect(await one.closed).toBe('{"cancel":true}\n');
    expect(a.record.failures[0].outcome).toMatchObject({ message: "The question timed out" });
    expect(visible?.text).toBe("Two?");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await two.closed).toBe('{"cancel":true}\n');
    expect(b.record.failures[0].outcome).toMatchObject({ message: "The question timed out" });
    expect(visible).toBeNull();
  });

  test.each(["password", "information"])(
    "the helper reaches its ten minutes just before the listener for %s",
    async (kind) => {
      const t = await start();
      const clock = `import {mock} from "node:test";
      mock.timers.enable({apis:["setTimeout"]});
      process.on("message",ms=>{mock.timers.tick(ms); process.send("advanced")});`;
      const child = spawn(
        process.execPath,
        [
          "--import",
          "data:text/javascript," + encodeURIComponent(clock),
          helper,
          kind === "password" ? "Password:" : "Touch the key",
        ],
        {
          env: {
            HOME: folder,
            WHALESHARK_ASKPASS_TOKEN: t.token,
            WHALESHARK_ASKPASS_SOCKET: path,
            SSH_ASKPASS_PROMPT: kind === "information" ? "none" : undefined,
          },
          stdio: ["ignore", "pipe", "pipe", "ipc"],
        },
      );
      const exited = once(child, "close");
      try {
        expect((await received()).kind).toBe(kind);
        child.send(599_999);
        await once(child, "message");
        await vi.advanceTimersByTimeAsync(599_999);
        expect(visible?.kind).toBe(kind);
        child.send(1);
        expect((await exited)[0]).toBe(1);
        await (
          await send("bad\n")
        ).closed;
        expect(visible).toBeNull();
        expect(t.record.failures[0]?.outcome).toEqual({
          state: "needs-person",
          reason: "auth",
          message: "The question timed out",
        });
      } finally {
        child.kill();
        t.carrier.close();
      }
    },
  );

  test("unexpected helper data after a question is not an expiry", async () => {
    const t = await start();
    const { socket } = await send(t.line("Password:"));
    await received();
    socket.write("!");
    await once(t.child, "exit");
    expect(t.record.failures[0].outcome).toMatchObject({ message: "Cancelled" });
  });

  test("losing an unanswered helper cancels its attempt", async () => {
    const t = await start();
    const { socket } = await send(t.line("Question?"));
    await received();
    socket.destroy();
    await once(t.child, "exit");
    expect(t.record.failures[0].outcome).toMatchObject({ message: "Cancelled" });
    expect(visible).toBeNull();
  });

  test.each(["is:", "is"])(
    "recognises a complete host-key fingerprint after “%s”",
    async (prefix) => {
      const t = await start();
      const fingerprint = "SHA256:" + "A".repeat(43);
      const text = [
        "The authenticity of host '[127.0.0.1]:1234 ([127.0.0.1]:1234)' can't be established.",
        `ED25519 key fingerprint ${prefix} ${fingerprint}${prefix === "is" ? "." : ""}`,
        "This key is not known by any other names.",
        "Are you sure you want to continue connecting (yes/no/[fingerprint])? ",
      ].join("\n");
      const { closed } = await send(t.line(text));
      const shown = await received();
      expect(shown).toMatchObject({ kind: "host-key", keyType: "ED25519", fingerprint, text });
      prompts.respond(page, "answer", entry.id, shown.id, "yes");
      expect(await closed).toBe('{"answer":"yes"}\n');
      t.carrier.close();
    },
  );

  test.each(["short", "ambiguous", "missing ending", "tab in place of punctuation"])(
    "refuses a %s host key question even with a confirmation hint",
    async (bad) => {
      const t = await start();
      const fingerprint = "SHA256:" + "A".repeat(bad === "short" ? 42 : 43);
      const text =
        `The authenticity of host 'jump' can't be established.\nED25519 key fingerprint is ${fingerprint}.\n` +
        (bad === "ambiguous" ? fingerprint + "\n" : "") +
        (bad === "missing ending"
          ? ""
          : "Are you sure you want to continue connecting (yes/no/[fingerprint])" +
            (bad.startsWith("tab") ? "\t" : "? "));
      const request = await send(t.line(text, "confirm"));
      await (
        await send("bad\n")
      ).closed;
      expect(visible).toBeNull();
      expect(await request.closed).toBe("");
      expect(t.record.failures[0].outcome).toMatchObject({ state: "needs-person" });
    },
  );

  test("a code question replaces the browser dialog and revokes its Open action", async () => {
    const t = await start();
    t.child.err(url + "\n");
    const banner = await received();
    const code = await send(t.line("One-time code?"));
    await (
      await send("bad\n")
    ).closed;
    const next = await received();
    prompts.respond(page, "open", entry.id, banner.id);
    expect(page.open).not.toHaveBeenCalled();
    expect(next.kind).toBe("question");
    prompts.respond(page, "answer", entry.id, next.id, "123");
    expect(await code.closed).toBe('{"answer":"123"}\n');
    expect(visible).toBeNull();
    t.child.out(okLine);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(t.record.connected).toBe(1);
    expect(t.record.failures).toEqual([]);
    t.carrier.close();
  });

  test("a different browser address replaces the first without extending its deadline", async () => {
    const t = await start();
    t.child.err(url + "\n");
    const first = await received();
    await vi.advanceTimersByTimeAsync(299_999);
    const later = url + "2";
    t.child.err(url + "\n" + later + "\n");
    const second = await received();
    expect(second.text).toBe(later);
    prompts.respond(page, "open", entry.id, first.id);
    prompts.respond(page, "open", entry.id, second.id);
    expect(page.open).toHaveBeenCalledExactlyOnceWith(later);
    await vi.advanceTimersByTimeAsync(1);
    expect(visible).toBeNull();
    expect(t.record.failures[0].outcome).toMatchObject({ message: "Sign-in timed out" });
  });

  test.each(["timeout", "status", "cancel"])("browser sign-in ends on %s", async (how) => {
    const t = await start();
    t.child.err("Visit https://login.");
    t.child.err("tailscale.com/a/example\n");
    const shown = await received();
    expect(shown).toMatchObject({ kind: "tailscale", address: url });
    prompts.respond(page, "answer", entry.id, shown.id, "yes");
    prompts.respond(page, "open", "wrong", shown.id);
    expect(page.open).not.toHaveBeenCalled();
    prompts.respond(page, "open", entry.id, shown.id);
    expect(page.open).toHaveBeenCalledExactlyOnceWith(url);
    await vi.advanceTimersByTimeAsync(299_999);
    t.child.err(url + "\n");
    expect(visible).toBe(shown);
    if (how === "status") t.child.out(okLine);
    if (how === "cancel") prompts.respond(page, "cancel", entry.id, shown.id);
    await vi.advanceTimersByTimeAsync(1);
    expect(visible).toBeNull();
    prompts.respond(page, "open", entry.id, shown.id);
    expect(page.open).toHaveBeenCalledOnce();
    if (how === "status") expect(t.record.connected).toBe(1);
    else
      expect(t.record.failures[0].outcome).toMatchObject({
        reason: "auth",
        message: how === "timeout" ? "Sign-in timed out" : "Cancelled",
      });
    expect(t.log.join("")).not.toContain(url);
    t.carrier.close();
  });
});
