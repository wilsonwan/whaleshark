import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorCode, type EventData, type EventName } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { computerReader } from "../computer-use.ts";
import type { Transfers } from "../connection.ts";
import { systemSessionClock } from "../timeline.ts";
import { endProcessesWith, processesWith } from "../test-processes.ts";
import { TestClock } from "../test-sessions.ts";
import { idleExitMs, TerminalHost } from "./host.ts";
import { HostConnection } from "./host-connection.ts";
import { hostLaunch } from "./launch.ts";
import { changeIntervalMs, Terminals } from "./terminals.ts";
import { writeTestShell } from "./test-shell.ts";
import { terminalsLogName, terminalsSocketName, type HostTerminal } from "./host-protocol.ts";
import { HostClient, isAlive, startHost, until } from "./test-terminals.ts";

vi.setConfig({ testTimeout: 60_000 });

let root: string;
let terminals: Terminals | undefined;
let log: string[];

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ws-")));
  mkdirSync(join(root, "data"), { mode: 0o700 });
  mkdirSync(join(root, "home"), { mode: 0o700 });
  log = [];
});

afterEach(async () => {
  terminals?.stop();
  terminals = undefined;
  await endProcessesWith(root);
  rmSync(root, { recursive: true, force: true });
});

function start(shell = writeTestShell(join(root, "bin")), clock = systemSessionClock): Terminals {
  const dataDir = join(root, "data");
  terminals = new Terminals({
    dataDir,
    log: (line) => log.push(line),
    clock,
    checkCreate: () => {},
    folder: async () => root,
    environment: async () => ({ HOME: join(root, "home"), PATH: "/usr/bin:/bin" }),
    shell: () => shell,
    launch: () =>
      hostLaunch({
        serviceManager: false,
        env: { PATH: "/usr/bin:/bin", HOME: join(root, "home") },
        dataDir,
        nodePath: process.execPath,
      }),
  });
  return terminals;
}

describe("the terminals module, for the agent's tools", () => {
  test("an agent creates a terminal, types into it, waits on its output and reads it", async () => {
    const module = start();
    const changes: EventData<"terminals.changed">[] = [];
    module.watch(<N extends EventName>(name: N, data: EventData<N>) => {
      if (name === "terminals.changed") changes.push(data as EventData<"terminals.changed">);
    });

    const terminal = await module.create({ project: "p1" }, { cols: 80, rows: 24 }, "agent");
    expect(terminal).toMatchObject({ startedBy: "agent", agentInputAt: null, folder: root });
    const prompt = await module.waitFor(
      terminal.id,
      { kind: "text", text: "ws$ ", after: 0 },
      10_000,
    );
    expect(prompt.kind).toBe("text");

    const typedAt = Date.now();
    await module.input(terminal.id, "lines 3\r", "agent");
    const printed = await module.waitFor(
      terminal.id,
      { kind: "text", text: "line 3\nws$ ", after: prompt.offset },
      10_000,
    );
    expect(printed.kind).toBe("text");
    const read = await module.read(terminal.id, 3);
    expect(read).toMatchObject({
      lines: ["line 2", "line 3", "ws$"],
      cursor: { col: 4 },
      alternate: false,
    });
    expect(read.offset).toBeGreaterThanOrEqual(printed.offset);

    const changed = await until(
      () => changes.find((change) => change.terminal.agentInputAt !== null),
      "the agent's input to be told",
      changeIntervalMs * 5,
    );
    expect(changed.terminal.agentInputAt).toBeGreaterThanOrEqual(typedAt);

    expect((await module.waitFor(terminal.id, { kind: "quiet", quietMs: 100 }, 10_000)).kind).toBe(
      "quiet",
    );
    expect(
      (await module.waitFor(terminal.id, { kind: "output", after: printed.offset }, 100)).kind,
    ).toBe("timed_out");

    for (const lines of [0, 1001]) {
      await expect(module.read(terminal.id, lines)).rejects.toMatchObject({
        code: errorCode.invalidParams,
      });
    }

    const exit = module.waitFor(terminal.id, { kind: "exit" }, 10_000);
    await module.input(terminal.id, "exit 4\r", "user");
    expect((await exit).kind).toBe("exited");
    expect(log).toContain(`Terminal ${terminal.id} of project "p1" exited with code 4`);
    await expect(module.waitFor("missing", { kind: "exit" }, 100)).rejects.toMatchObject({
      code: errorCode.notFound,
    });
  });

  test("only running terminals are lost when an adopted host dies", async () => {
    const first = start();
    const finished = await first.create({ project: "p1" }, { cols: 80, rows: 24 }, "user");
    await first.input(finished.id, "exit 4\r", "user");
    expect((await first.waitFor(finished.id, { kind: "exit" }, 10_000)).kind).toBe("exited");
    first.stop();
    const module = start(join(root, "bin", "test-shell"));
    const terminal = await module.create({ session: "s1" }, { cols: 80, rows: 24 }, "user");
    const before = await module.read(finished.id, 3);
    const lost = module.waitFor(terminal.id, { kind: "exit" }, 10_000);
    const hostPid = Number(/Started the terminal host, pid (\d+)/.exec(log.join("\n"))?.[1]);
    process.kill(hostPid, "SIGKILL");
    expect((await lost).kind).toBe("lost");
    expect(module.list()).toMatchObject([
      { id: finished.id, state: "exited", exit: { code: 4 } },
      { id: terminal.id, state: "lost" },
    ]);
    expect(log).toContain(`The terminal host, pid ${hostPid}, ended; 1 terminals lost`);
    await expect(module.read(terminal.id, 1)).rejects.toMatchObject({
      code: errorCode.terminalExited,
      message: "The terminal was lost with its host, so it has no screen.",
    });

    const next = await module.create({ session: "s1" }, { cols: 80, rows: 24 }, "user");
    expect(next.name).toBe("Terminal 2");
    expect(await module.read(finished.id, 3)).toEqual(before);
    await module.close(finished.id);
    await module.close(terminal.id);
    expect(module.list().map(({ id }) => id)).toEqual([next.id]);
  });
});

describe("the terminals module, at its edges", () => {
  test("a shell that prints and exits at once is listed as exited, with what it printed", async () => {
    const shell = join(root, "quick-shell");
    writeFileSync(shell, "#!/bin/sh\nprintf 'bye'\nexit 5\n", { mode: 0o755 });
    const module = start(shell);
    const terminal = await module.create({ project: "p1" }, { cols: 80, rows: 24 }, "user");
    expect((await module.waitFor(terminal.id, { kind: "exit" }, 10_000)).kind).toBe("exited");
    expect(module.list()).toMatchObject([
      { id: terminal.id, state: "exited", exit: { code: 5, signal: null } },
    ]);
    const read = await module.read(terminal.id, 1);
    expect(read.lines).toEqual(["bye"]);
    expect(module.list()[0]!.offset).toBe(read.offset);
  });

  test("a connection's attaches wait for its unsent output to fall below 1 MiB, one snapshot at a time", async () => {
    const module = start();
    const terminal = await module.create({ project: "p1" }, { cols: 400, rows: 200 }, "user");
    await module.waitFor(terminal.id, { kind: "text", text: "ws$ ", after: 0 }, 10_000);
    await module.input(terminal.id, "colours 300\r", "user");
    await module.waitFor(terminal.id, { kind: "text", text: "coloured", after: 0 }, 30_000);
    let held = 0;
    const heldAtStart: number[] = [];
    const started = new Set<number>();
    const transfers: Transfers = {
      open: () => true,
      close: () => {},
      write: (transfer, data) => {
        if (!started.has(transfer)) {
          started.add(transfer);
          heldAtStart.push(held);
        }
        held += data.length;
      },
      unsentBytes: () => {
        const now = held;
        held = Math.max(0, held - 256 * 1024);
        return now;
      },
    };
    const attaches = [];
    for (let transfer = 1; transfer <= 4; transfer++) {
      const replied: (() => void)[] = [];
      const call = {
        transfers,
        sendEvent: () => {},
        afterReply: (callback: () => void) => replied.push(callback),
      };
      attaches.push(
        module.attach(terminal.id, transfer, call).then((result) => {
          for (const callback of replied) callback();
          return result;
        }),
      );
    }
    const results = await Promise.all(attaches);
    expect(Math.min(...results.map(({ snapshotBytes }) => snapshotBytes))).toBeGreaterThan(
      1024 * 1024,
    );
    expect(heldAtStart).toHaveLength(4);
    expect(Math.max(...heldAtStart)).toBeLessThan(1024 * 1024);
  });
});

class TestTransfers implements Transfers {
  readonly written = new Map<number, number>();
  #open = new Map<number, () => void>();
  #closed = false;

  open(transfer: number, ended: () => void): boolean {
    if (this.#closed || this.#open.has(transfer)) return false;
    this.#open.set(transfer, ended);
    return true;
  }

  close(transfer: number): void {
    this.#open.delete(transfer);
  }

  write(transfer: number, data: Uint8Array): void {
    if (this.#closed || !this.#open.has(transfer)) return;
    this.written.set(transfer, (this.written.get(transfer) ?? 0) + data.length);
  }

  unsentBytes(): number {
    return 0;
  }

  isOpen(transfer: number): boolean {
    return this.#open.has(transfer);
  }

  end(): void {
    this.#closed = true;
    const ended = [...this.#open.values()];
    this.#open.clear();
    for (const callback of ended) callback();
  }
}

async function attachOn(module: Terminals, transfers: Transfers, id: string, transfer: number) {
  const replied: (() => void)[] = [];
  const result = await module.attach(id, transfer, {
    transfers,
    sendEvent: () => {},
    afterReply: (callback) => replied.push(callback),
  });
  for (const callback of replied) callback();
  return result;
}

describe("attaching and detaching", () => {
  test("an attach ended before it finishes leaves alone a newer attach, and transfers are limited per connection and server", async () => {
    const module = start();
    const terminal = await module.create({ project: "p1" }, { cols: 80, rows: 24 }, "user");
    await module.waitFor(terminal.id, { kind: "text", text: "ws$ ", after: 0 }, 10_000);
    const port = new TestTransfers();

    const first = attachOn(module, port, terminal.id, 5).catch((error: unknown) => error);
    module.detach(port, 5);
    const second = await attachOn(module, port, terminal.id, 5);
    expect(await first).toMatchObject({
      code: errorCode.notFound,
      message: "The transfer was ended before its attach finished, so it has no snapshot.",
    });
    expect(port.isOpen(5)).toBe(true);
    expect(port.written.get(5)).toBe(second.snapshotBytes);
    await module.input(terminal.id, "after\r", "user");
    await until(
      () => (port.written.get(5) ?? 0) > second.snapshotBytes,
      "output on the newer attach",
    );

    port.end();
    const ports = Array.from({ length: 16 }, () => new TestTransfers());
    for (const each of ports) {
      for (let transfer = 1; transfer <= 16; transfer++) {
        await attachOn(module, each, terminal.id, transfer);
      }
    }
    await expect(attachOn(module, ports[0]!, terminal.id, 17)).rejects.toMatchObject({
      code: errorCode.tooManyAttachments,
      message: "This connection already has 16 terminal transfers, its most.",
    });
    const last = new TestTransfers();
    await expect(attachOn(module, last, terminal.id, 1)).rejects.toMatchObject({
      code: errorCode.tooManyAttachments,
      message: "The server already has 256 terminal transfers, its most.",
    });
    ports[0]!.end();
    await attachOn(module, last, terminal.id, 1);
  });

  test("an attach to a terminal closed before it finishes answers not_found", async () => {
    const module = start();
    const terminal = await module.create({ project: "p1" }, { cols: 80, rows: 24 }, "user");
    const port = new TestTransfers();
    const attach = attachOn(module, port, terminal.id, 1).catch((error: unknown) => error);
    await module.close(terminal.id);
    expect(await attach).toMatchObject({
      code: errorCode.notFound,
      message: "No terminal has this id.",
    });
    expect(port.isOpen(1)).toBe(false);
  });
});

class SocketProxy {
  held = "";
  #holding = false;
  #sockets = new Set<Socket>();
  #server = createServer((client) => {
    const host = connect(this.#upstream);
    for (const socket of [client, host]) {
      this.#sockets.add(socket);
      socket.on("error", () => {});
      socket.once("close", () => {
        this.#sockets.delete(socket);
        client.destroy();
        host.destroy();
      });
    }
    client.on("data", (chunk: Buffer) => host.write(chunk));
    host.on("data", (chunk: Buffer) => {
      if (this.#holding) this.held += chunk.toString("latin1");
      else client.write(chunk);
    });
  });

  #upstream: string;

  constructor(upstream: string) {
    this.#upstream = upstream;
  }

  listen(path: string): Promise<void> {
    return new Promise((resolve) => this.#server.listen(path, resolve));
  }

  hold(): void {
    this.#holding = true;
  }

  drop(): void {
    this.#holding = false;
    for (const socket of this.#sockets) socket.destroy();
  }

  close(): void {
    this.drop();
    this.#server.close();
  }
}

function hostLog(dataDir: string): string {
  return readFileSync(join(dataDir, terminalsLogName), "latin1");
}

describe("a host the server lost its connection to", () => {
  test("a finished command keeps its screen and exit code after idle shutdown", async () => {
    const clock = new TestClock();
    const dataDir = join(root, "host");
    mkdirSync(dataDir, { mode: 0o700 });
    const proxy = new SocketProxy(join(dataDir, terminalsSocketName));
    const host = new TerminalHost({ dataDir, clock, log: () => {}, exit: () => proxy.drop() });
    await host.listen();
    try {
      await proxy.listen(join(root, "data", terminalsSocketName));
      const module = start("/bin/sh");
      const target = { session: "s1" };
      const { id } = await module.create(
        target,
        { cols: 80, rows: 24 },
        "user",
        undefined,
        undefined,
        {
          name: "Build",
          line: "printf build-marker; exit 5",
        },
      );
      expect((await module.waitFor(id, { kind: "exit" }, 10_000)).kind).toBe("exited");
      const port = new TestTransfers();
      const first = await attachOn(module, port, id, 1);
      module.detach(port, 1);
      clock.advance(idleExitMs + 1);
      await until(() => log.some((line) => line.includes("terminals lost")), "idle shutdown");

      expect(module.list()).toMatchObject([
        { id, state: "exited", exit: { code: 5, signal: null } },
      ]);
      const write = vi.spyOn(port, "write");
      const again = await attachOn(module, port, id, 2);
      expect(again).toEqual(first);
      expect(Buffer.concat(write.mock.calls.map(([, data]) => data)).toString()).toContain(
        "build-marker",
      );
      expect((await module.read(id, 1)).lines).toEqual(["build-marker"]);
      expect((await module.text(target, id)).lines).toContain("build-marker");
      await module.close(id);
      expect(module.list()).toEqual([]);
      expect(port.isOpen(2)).toBe(false);
    } finally {
      host.end("after the test");
      proxy.close();
    }
  });

  test("is reached again by the next create, with its earlier terminal", async () => {
    const module = start();
    await module.settled();
    const shell = join(root, "bin", "test-shell");
    const env = { HOME: join(root, "home"), PATH: "/usr/bin:/bin" };
    const host = startHost(join(root, "data"), env);
    const earlier = await HostClient.connect(join(root, "data", terminalsSocketName));
    const { terminal } = await earlier.result<{ terminal: HostTerminal }>({
      op: "create",
      target: { project: "p1" },
      name: "Terminal 1",
      folder: root,
      shell,
      env,
      startedBy: "user",
      cols: 80,
      rows: 24,
    });
    await earlier.waitForText(terminal.number, "ws$ ");
    earlier.close();
    await until(
      () => hostLog(join(root, "data")).includes("The server disconnected"),
      "the host to see the earlier connection close",
    );

    const next = await module.create({ project: "p1" }, { cols: 80, rows: 24 }, "user");
    expect(module.list().map(({ id }) => id)).toEqual([terminal.id, next.id]);
    expect(next.name).toBe("Terminal 2");
    expect(log).toContain(`Adopted the terminal host, pid ${host.pid}, with 1 terminals`);
    expect(log.some((line) => line.startsWith("Started the terminal host"))).toBe(false);
    await module.input(terminal.id, "still here\r", "user");
    await module.waitFor(terminal.id, { kind: "text", text: "got still here", after: 0 }, 10_000);
  });

  test("gives back the terminals lost with the connection", async () => {
    const hostData = join(root, "host");
    mkdirSync(hostData, { mode: 0o700 });
    const host = startHost(hostData, { HOME: join(root, "home"), PATH: "/usr/bin:/bin" });
    await until(() => existsSync(join(hostData, terminalsSocketName)), "the host's socket");
    const proxy = new SocketProxy(join(hostData, terminalsSocketName));
    await proxy.listen(join(root, "data", terminalsSocketName));
    try {
      const module = start();
      await module.settled();
      const terminal = await module.create({ project: "p1" }, { cols: 80, rows: 24 }, "user");
      await module.waitFor(terminal.id, { kind: "text", text: "ws$ ", after: 0 }, 10_000);
      const port = new TestTransfers();
      await attachOn(module, port, terminal.id, 1);

      proxy.hold();
      void module.input(terminal.id, "lines 50\r", "user").catch(() => {});
      await until(() => proxy.held.includes("line 50"), "output the server does not see");
      proxy.drop();
      await until(() => module.list()[0]?.state === "lost", "the terminal to be lost");
      await until(
        () => hostLog(hostData).includes("The server disconnected"),
        "the host to see the connection close",
      );
      expect(port.isOpen(1)).toBe(true);

      await module.create({ project: "p1" }, { cols: 80, rows: 24 }, "user");
      expect(log).toContain(`Adopted the terminal host, pid ${host.pid}, with 1 terminals`);
      expect(log).toContain(`Terminal ${terminal.id} of project "p1" was found again`);
      expect(module.list().find(({ id }) => id === terminal.id)?.state).toBe("running");
      expect(port.isOpen(1)).toBe(false);
      const quiet = await module.waitFor(terminal.id, { kind: "quiet", quietMs: 200 }, 10_000);
      expect(quiet.offset).toBe(module.list().find(({ id }) => id === terminal.id)?.offset);
      await module.input(terminal.id, "again\r", "user");
      await module.waitFor(
        terminal.id,
        { kind: "text", text: "got again", after: quiet.offset },
        10_000,
      );
    } finally {
      proxy.close();
    }
  });
});

describe("what a starting server finds on the host's socket", () => {
  test("a host of another protocol is stopped with its terminals, and a create starts a new one", async () => {
    const dataDir = join(root, "data");
    const env = { HOME: join(root, "home"), PATH: "/usr/bin:/bin" };
    const host = startHost(dataDir, env, 2);
    const old = await HostClient.connect(join(dataDir, terminalsSocketName), 2);
    const { terminal } = await old.result<{ terminal: HostTerminal }>({
      op: "create",
      target: { project: "p1" },
      name: "Terminal 1",
      folder: root,
      shell: writeTestShell(join(root, "bin")),
      env,
      startedBy: "user",
      cols: 80,
      rows: 24,
    });
    await old.waitForText(terminal.number, "ws$ ");
    const pid = Number(/pid (\d+)/.exec(old.text(terminal.number))?.[1]);
    old.close();

    const module = start();
    await module.settled();
    expect(log).toContain(
      `Stopped the terminal host, pid ${host.pid}, of version 2; 1 terminals ended`,
    );
    await until(() => !isAlive(host.pid!) && !isAlive(pid), "the old host and its shell to end");
    expect(module.list()).toEqual([]);
    await module.create({ project: "p1" }, { cols: 80, rows: 24 }, "user");
    expect(log.some((line) => /^Started the terminal host, pid \d+/.test(line))).toBe(true);
  });

  test("a leftover socket with no host is removed, and a create starts a host", async () => {
    const socket = join(root, "data", terminalsSocketName);
    const owner = spawn(
      process.execPath,
      [
        "-e",
        "require('node:net').createServer().listen(process.argv[1], () => process.kill(process.pid, 'SIGKILL'))",
        socket,
      ],
      { stdio: "ignore" },
    );
    await new Promise((resolve) => owner.once("exit", resolve));
    expect(existsSync(socket)).toBe(true);

    const module = start();
    await module.settled();
    expect(log).toContain("Removed the terminal host's socket, which no host answered on");
    const terminal = await module.create({ project: "p1" }, { cols: 80, rows: 24 }, "user");
    await module.waitFor(terminal.id, { kind: "text", text: "ws$ ", after: 0 }, 10_000);
  });
});

describe("the limits of the terminal host", () => {
  test("a host that does not answer on startup is ended", async ({ onTestFinished }) => {
    const clock = new TestClock();
    const probe = vi.spyOn(HostConnection, "probe");
    onTestFinished(() => {
      probe.mockRestore();
    });
    probe
      .mockResolvedValueOnce({ kind: "absent" })
      .mockResolvedValueOnce({ kind: "absent" })
      .mockImplementation(
        async (_path, _events, timer, _log, ms) =>
          new Promise((resolve) => {
            timer.setTimeout(() => resolve({ kind: "silent" }), ms!);
          }),
      );
    const shell = writeTestShell(join(root, "bin"));
    const dataDir = join(root, "data");
    terminals = new Terminals({
      dataDir,
      log: (line) => log.push(line),
      clock,
      folder: async () => root,
      environment: async () => ({ HOME: join(root, "home") }),
      shell: () => shell,
      startLimitMs: 500,
      launch: () => ({
        kind: "detached",
        command: process.execPath,
        args: ["-e", "setInterval(() => {}, 60_000)", root],
      }),
    });
    const creation = terminals.create({ project: "p1" }, { cols: 80, rows: 24 }, "user");
    const result = creation.catch((error: unknown) => error);
    await until(() => clock.pending === 1, "the startup probe");
    clock.advance(499);
    expect(clock.pending).toBe(1);
    clock.advance(1);
    expect(clock.pending).toBe(0);
    expect(await result).toMatchObject({
      code: errorCode.terminalsUnavailable,
      message: "The terminal host did not start within 0.5 seconds.",
    });
    await until(() => processesWith(root).length === 0, "the host to be ended");
    expect(log).toContain(
      "The terminal host did not answer within 0.5 seconds of its start, so it was ended",
    );
  });
});

test("an adopted shell without a reported pid is identified by its terminal marker", async () => {
  const first = start();
  const terminal = await first.create({ session: "s1" }, { cols: 80, rows: 24 }, "user");
  await until(
    () => processesWith("WHALESHARK_TERMINAL=" + terminal.id + "\0").length > 0,
    "the shell to start",
  );
  first.stop();
  const probe = HostConnection.probe.bind(HostConnection);
  const spy = vi.spyOn(HostConnection, "probe").mockImplementation((path, events, ...args) =>
    probe(
      path,
      {
        ...events,
        hello(hello, connection) {
          for (const row of hello.terminals) delete row.shellPid;
          events.hello(hello, connection);
        },
      },
      ...args,
    ),
  );
  try {
    const next = start(join(root, "bin", "test-shell"));
    await next.settled();
    const sample = computerReader(root, () => next.sessionShells());
    expect((await sample()).sessions).toMatchObject([{ session: "s1" }]);
  } finally {
    spy.mockRestore();
  }
});

test("only the retry survives restart when a user terminal answers late", async () => {
  const clock = { ...systemSessionClock };
  const module = start(undefined, clock);
  const size = { cols: 80, rows: 24 };
  await module.create({ project: "p" }, size, "user");
  const target = { session: "s" };
  vi.spyOn(clock, "setTimeout").mockImplementationOnce((fn) => {
    queueMicrotask(fn);
    return undefined;
  });
  await expect(module.create(target, size, "user")).rejects.toMatchObject({
    code: errorCode.terminalsUnavailable,
  });
  const retry = await module.create(target, size, "user");
  await module.read(retry.id, 1);
  module.stop();
  const next = start(join(root, "bin", "test-shell"));
  await next.settled();
  expect(next.list(target)).toMatchObject([{ id: retry.id }]);
});

test("a saved command that answers late is announced and reused on retry", async () => {
  const clock = { ...systemSessionClock };
  const module = start(undefined, clock);
  const size = { cols: 80, rows: 24 };
  await module.create({ project: "p" }, size, "user");
  const command = { name: "Watch", line: "read answer" };
  const run = () => module.create({ session: "s" }, size, "user", undefined, undefined, command);
  const changes: EventData<"terminals.changed">[] = [];
  module.watch((name, data) => {
    if (name === "terminals.changed") changes.push(data as EventData<"terminals.changed">);
  });
  vi.spyOn(clock, "setTimeout").mockImplementationOnce((fn) => {
    queueMicrotask(fn);
    return undefined;
  });
  await expect(run()).rejects.toMatchObject({ code: errorCode.terminalsUnavailable });
  await expect(run()).rejects.toMatchObject({ code: errorCode.terminalsUnavailable });
  const change = await until(() => changes.find((c) => c.terminal.command), "the late command");
  expect((await run()).id).toBe(change.terminal.id);
  await expect(
    module.create({ session: "s" }, size, "user", undefined, undefined, command, () => {}),
  ).rejects.toMatchObject({ code: errorCode.conflict });
  expect(module.list({ session: "s" })).toHaveLength(1);
  module.stop();
  const next = start(join(root, "bin", "test-shell"));
  await next.settled();
  expect(next.list({ session: "s" })).toMatchObject([{ id: change.terminal.id, command }]);
});

test("a setup command that answers late is stopped with its children, and can run again", async () => {
  const clock = { ...systemSessionClock };
  const module = start("/bin/sh", clock);
  const size = { cols: 80, rows: 24 };
  await module.create({ project: "p" }, size, "user");
  const target = { session: "s" };
  const command = { name: "Setup", line: "sleep 600 & echo $! >> children; wait" };
  const run = () => module.create(target, size, "user", undefined, undefined, command, () => {});
  const seen: string[] = [];
  const removed: string[] = [];
  module.watch((name, data) => {
    if (name === "terminals.changed")
      seen.push((data as EventData<"terminals.changed">).terminal.id);
    if (name === "terminals.removed")
      removed.push((data as EventData<"terminals.removed">).terminal);
  });
  vi.spyOn(clock, "setTimeout").mockImplementationOnce((fn) => {
    queueMicrotask(fn);
    return undefined;
  });
  await expect(run()).rejects.toMatchObject({ code: errorCode.terminalsUnavailable });
  const late = await until(() => seen[0], "the late setup terminal");
  await until(() => removed.includes(late), "the late setup terminal to be removed");
  await until(
    () => processesWith(`WHALESHARK_TERMINAL=${late}\0`).length === 0,
    "the late setup processes to end",
  );
  expect(module.list(target)).toEqual([]);

  const retry = await run();
  expect(retry.id).not.toBe(late);
  expect(module.list(target)).toMatchObject([{ id: retry.id, state: "running", command }]);
});
