import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { ConnectFailure } from "../server-state";
import {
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
import { sshArguments } from "./command";
import { entry, fakeSpawn, temporaryFolder } from "./test-support";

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
  const start = () =>
    open({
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
    });
  const run = async () => {
    const carrier = start();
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
