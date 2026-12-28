import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { connect, type Socket } from "node:net";
import {
  chmodSync,
  renameSync,
  unlinkSync,
  statSync,
  symlinkSync,
  readdirSync,
  readFileSync,
  existsSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { ConnectFailure } from "../server-state";
import {
  BannerReader,
  killRunningSsh,
  maxBytesBeforeStatus,
  maxStatusLineBytes,
  maxStderrBytes,
  sshCarrier,
  statusDeadlineMs,
  type SshCarrierDeps,
} from "./carrier";
import { AskpassServer, type Prompt } from "./askpass-server";
import { sshArguments } from "./command";
import { platformFor } from "../platform";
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
  test("starts ssh through the launcher, with the same arguments", async () => {
    const { run, spawned } = setup({ launcher: async () => ["become", "--now"] });
    await run();
    const expected = sshArguments(entry, "/run/ws/0123456789ab.ctl", { home: "/home/u" });
    expect(spawned[0]?.command).toBe("become");
    expect(spawned[0]?.args).toEqual(["--now", "ssh", ...(expected as { args: string[] }).args]);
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
});

describe("the status line", () => {
  test("passes everything in the chunk after the status line, and nothing of the line", async () => {
    const { run, record } = setup();
    const { child } = await run();
    const bytes = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
    const frame = Buffer.concat([Buffer.from([0x02, 0, 0, 1, 0]), bytes]);
    child.out(
      Buffer.concat([Buffer.from(`junk${okLine}`), frame.subarray(0, 100)]),
      frame.subarray(100),
    );
    expect(received(record)).toEqual(frame);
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

  test("fails with more than 64 KiB before the line, naming the machine", async () => {
    const { run, record, log } = setup();
    const { child } = await run();
    child.out(Buffer.alloc(maxBytesBeforeStatus + 1, 0x61), okLine);
    expect(record.connected).toBe(0);
    const message = `${entry.name} printed more than 64 KiB before the server answered. Check its login scripts.`;
    expect(record.failures).toEqual([{ message, outcome: { state: "unavailable", message } }]);
    expect(log).toEqual([`SSH ${entry.id}: too-much-output (exit none)`]);
    expect(child.signals).toEqual(["SIGTERM"]);
    const exact = setup();
    (await exact.run()).child.out(Buffer.alloc(65536, 0x61), okLine);
    expect(exact.record.connected).toBe(1);
    const endless = setup();
    const stream = await endless.run();
    for (let sent = 0; sent <= 65536 + 64; sent += 64) stream.child.out(Buffer.alloc(64, 0x61));
    expect(endless.record.failures).toEqual([
      { message, outcome: { state: "unavailable", message } },
    ]);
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
    const partial = setup();
    const { child } = await partial.run();
    child.out(lineOf(128).trimEnd());
    expect(partial.record.failures).toEqual([]);
    child.out("x");
    expect(partial.record.failures[0]?.outcome).toEqual({
      state: "unavailable",
      message: unknownStatus,
    });
  });

  const failureOf = async (text: string) => {
    const { run, record, log } = setup();
    const { child } = await run();
    child.out(text);
    return { outcome: record.failures[0]?.outcome, record, child, log };
  };

  test.each([
    ["EACCES", "WHALESHARK-ATTACH 1 unusable EACCES\n", " (EACCES)"],
    ["32 letters", `WHALESHARK-ATTACH 1 unusable ${"A".repeat(32)}\n`, ` (${"A".repeat(32)})`],
    ["a code over 32 bytes", `WHALESHARK-ATTACH 1 unusable ${"A".repeat(33)}\n`],
    ["a code with other characters", "WHALESHARK-ATTACH 1 unusable eacces\n"],
    ["a code with a space", "WHALESHARK-ATTACH 1 unusable E ACCES\n"],
    ["a code with a symbol", "WHALESHARK-ATTACH 1 unusable E$X\n"],
  ])("unusable with %s shows only a valid code", async (_name, line, suffix = "") => {
    expect((await failureOf(line)).outcome).toEqual({
      state: "unavailable",
      message: `The server on ${entry.name} cannot open its socket${suffix}`,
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
    const answered = setup();
    const live = await answered.run();
    await vi.advanceTimersByTimeAsync(20_000);
    live.child.out(okLine);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(answered.record.failures).toEqual([]);
    expect(live.child.signals).toEqual([]);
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
    const exchange = setup({ hint });
    const { child: peer } = await exchange.run();
    peer.err("Kex failed: no matching algorithm\n");
    peer.end(255);
    await settle();
    expect(hint).toHaveBeenCalledOnce();
    expect(exchange.record.failures[0]?.outcome).toEqual({
      state: "unavailable",
      message: "Kex failed: no matching algorithm",
    });
    hint.mockRejectedValueOnce(new Error("no"));
    const rejected = setup({ hint });
    const third = await rejected.run();
    third.child.err("Connection refused\n");
    third.child.end(255);
    await settle();
    expect(rejected.record.failures[0]?.outcome).toEqual({
      state: "unavailable",
      message: "Connection refused",
    });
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
    child.err("Connection to box closed by remote host.\n");
    child.end(255);
    expect(record.order).toEqual(["connected", "data", "closed"]);
    expect(record.failures).toEqual([]);
  });
});

describe("closing", () => {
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

    test("is removed by killRunningSsh, though the ssh never reports its end", async () => {
      const ended = await onSocket().run();
      writeFileSync(socket, "");
      ended.child.end(null, "SIGKILL");
      expect(existsSync(socket)).toBe(false);
      const { run } = onSocket();
      const { child } = await run();
      child.endsOn = [];
      writeFileSync(socket, "");
      killRunningSsh();
      expect(existsSync(socket)).toBe(false);
      child.end(null, "SIGKILL");
    });
  });

  test("a close while waiting for the status line reports no failure and no deadline", async () => {
    const { run, record } = setup();
    const { carrier, child } = await run();
    carrier.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(record.failures).toEqual([]);
    expect(child.signals).toEqual(["SIGTERM"]);
    let release!: (hint: string) => void;
    const pending = setup({ hint: () => new Promise((resolve) => (release = resolve)) });
    const waiting = await pending.run();
    waiting.child.err("Connection refused\n");
    waiting.child.end(255);
    await settle();
    waiting.carrier.close();
    release("late");
    await settle();
    expect(pending.record.failures).toEqual([]);
    const connected = setup();
    const live = await connected.run();
    live.child.out(okLine);
    live.carrier.close();
    live.child.out("late");
    await settle();
    expect(connected.record.order).toEqual(["connected"]);
    expect(connected.record.closed).toBe(0);
  });
});

describe("one ssh at a time for a machine", () => {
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

describe("the sign-in to a computer without a server", () => {
  const missing = "WHALESHARK-ATTACH 1 not-installed\n";
  function signingIn(overrides: Partial<SshCarrierDeps> = {}) {
    const prompts = { begin: () => ({ askpass, end: () => {} }) };
    return setup({ prompts: prompts as never, ...overrides });
  }
  const askpass = { program: "/ask", socket: "/ask.sock", token: "t" };
  const mayAsk = (t: ReturnType<typeof signingIn>) =>
    t.spawned.map(({ options }) => options.env?.SSH_ASKPASS === askpass.program);
  const isClient = (args: string[]) => args.includes("ControlMaster=no");
  const setUp = (t: ReturnType<typeof signingIn>) =>
    t.open.setup(async (_deps, live) => ({ live }));

  test("serves the install and the connection after it, and ends with that connection", async () => {
    const t = signingIn();
    const { child: signedIn } = await t.run("person");
    signedIn.out(missing);
    expect(t.record.failures[0]?.outcome).toMatchObject({ state: "not-installed" });
    expect(signedIn.signals).toEqual([]);
    expect(await setUp(t)).toEqual({ live: true });

    const { carrier, child: attached } = await t.run("person");
    expect(mayAsk(t)).toEqual([true, false]);
    expect(isClient(t.spawned[0]!.args)).toBe(false);
    expect(isClient(t.spawned[1]!.args)).toBe(true);
    attached.out(okLine);
    expect(t.record.connected).toBe(1);
    expect(signedIn.signals).toEqual([]);
    carrier.close();
    await settle();
    expect(signedIn.signals).toEqual(["SIGTERM"]);

    await t.run("person");
    expect(mayAsk(t)).toEqual([true, false, true]);
    expect(isClient(t.spawned[2]!.args)).toBe(false);
  });

  test("stays while the server is still missing", async () => {
    const t = signingIn();
    const { child: signedIn } = await t.run("person");
    signedIn.out(missing);
    const { child: look } = await t.run();
    look.out(missing);
    await settle();
    expect(look.signals).toEqual(["SIGTERM"]);
    expect(signedIn.signals).toEqual([]);
    expect(await setUp(t)).toEqual({ live: true });
  });

  test("is asked again once its ssh has ended", async () => {
    const t = signingIn();
    const { child: signedIn } = await t.run("person");
    signedIn.out(missing);
    signedIn.end(255);
    await settle();
    expect(await setUp(t)).toEqual({ live: false });
    await t.run("person");
    expect(isClient(t.spawned[1]!.args)).toBe(false);
    expect(mayAsk(t)).toEqual([true, true]);
  });

  test("ends when it is to be forgotten, before the next ssh starts", async () => {
    const t = signingIn();
    const { child: signedIn } = await t.run("person");
    signedIn.out(missing);
    signedIn.endsOn = ["SIGKILL"];
    t.open.forgetSignIn();
    t.start("person");
    await settle();
    expect(t.spawned).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(signedIn.signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(t.spawned).toHaveLength(2);
    expect(isClient(t.spawned[1]!.args)).toBe(false);
  });

  test("ends with the app", async () => {
    const { run } = signingIn();
    const { child: signedIn } = await run("person");
    signedIn.out(missing);
    killRunningSsh();
    expect(signedIn.exitCode ?? signedIn.signalCode).not.toBeNull();
  });

  test.each<[string, "person" | "background", Partial<SshCarrierDeps>]>([
    ["a look by the app itself", "background", {}],
    [
      "Windows, where ssh cannot share",
      "person",
      {
        platform: platformFor("win32"),
        openssh: async () => ({ ok: true, program: "ssh.exe" }),
      },
    ],
  ])("is not kept for %s", async (_name, kind, overrides) => {
    const t = signingIn(overrides);
    const { child } = await t.run(kind);
    child.out(missing);
    await settle();
    expect(child.signals).toHaveLength(1);
    expect(await setUp(t)).toEqual({ live: false });
  });
});

test("a background sign-in banner stops the ssh immediately", async () => {
  const t = setup();
  const { child } = await t.run();
  child.err(url + "\n");
  expect(child.signals).toEqual(["SIGTERM"]);
  expect(t.record.failures[0].outcome).toEqual({
    state: "needs-person",
    reason: "auth",
    message: "Tailscale asks you to sign in.",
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

  test("a listener that is closed while it opens makes no files", async () => {
    const other = join(folder, "other");
    const closing = new AskpassServer();
    const listening = closing.listen(other, process.execPath, helper);
    closing.close();
    expect(await listening).toBe(false);
    expect(readdirSync(other)).toEqual([]);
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

  test.each(["disconnect", "unexpected byte"])(
    "losing an unanswered helper cancels its attempt on %s",
    async (reason) => {
      const t = await start();
      const { socket } = await send(t.line("Question?"));
      await received();
      if (reason === "disconnect") socket.destroy();
      else socket.write("!");
      await once(t.child, "exit");
      expect(t.record.failures[0].outcome).toMatchObject({ message: "Cancelled" });
      expect(visible).toBeNull();
    },
  );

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
