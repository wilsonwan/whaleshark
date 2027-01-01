import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { Server as HttpServer } from "node:http";
import { production } from "./production.ts";
import { checkServer } from "./check.ts";
import { PassThrough } from "node:stream";
import { createServer } from "node:net";
import { join } from "node:path";
import { ClientConnection, encodeFrame } from "@whaleshark/protocol";
import { afterAll, beforeAll, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { exitCode } from "./exit.ts";
import * as lock from "./lock.ts";
import * as logging from "./log.ts";
import { maxSocketPathBytes } from "./paths.ts";
import { record } from "./record/index.ts";
import { start, serve, signalsFor, aboutThisServer } from "./server.ts";
import {
  connectLocalServer,
  endpointPath,
} from "../../../packages/local-server/src/local-server.ts";
import { standIn } from "../../../packages/local-server/src/test-system.ts";
import * as socket from "./socket.ts";
import * as storage from "./storage.ts";
import { measureRetention } from "./test-session-server.ts";
import {
  connectClient,
  connectProtocolClient,
  removeIsolatedEnvironment,
  killStartedServers,
  startListening,
  startServer,
  temporaryFolder,
  withTimeout,
  type ServerProcess,
} from "./test-support.ts";

vi.setConfig({ testTimeout: 20_000 });

afterAll(removeIsolatedEnvironment);

let root: string;
let removeRoot: () => Promise<void>;

beforeAll(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
});

afterAll(async () => {
  killStartedServers();
  chmodSync(root, 0o700);
  await removeRoot();
});

const mode = (path: string) => statSync(path).mode & 0o777;

async function exitOf(server: ServerProcess, ms = 10_000) {
  return withTimeout(server.exited, ms, "the server to exit");
}

async function stop(server: ServerProcess) {
  server.child.kill("SIGTERM");
  expect((await exitOf(server)).code).toBe(0);
}

function connectionRefused(path: string): Promise<string | undefined> {
  return connectClient(path).then(
    (socket) => {
      socket.destroy();
      return undefined;
    },
    (error: unknown) => (error as NodeJS.ErrnoException).code,
  );
}

async function race(dataDir: string, count: number) {
  const servers = Array.from({ length: count }, () => startServer(["run", "--data-dir", dataDir]));
  const outcomes = await Promise.all(
    servers.map((server) =>
      Promise.race([
        server.waitForLog(/^Listening on /m, 15_000).then(() => "serves" as const),
        server.exited.then(({ code }) => code),
      ]).catch(() => server.exited.then(({ code }) => code)),
    ),
  );
  expect(outcomes.filter((outcome) => outcome === "serves")).toHaveLength(1);
  expect(outcomes.filter((outcome) => outcome === 3)).toHaveLength(count - 1);
  const winner = servers[outcomes.indexOf("serves")];
  for (const server of servers) {
    if (server !== winner) expect(server.stderr()).toContain(realpathSync(dataDir));
  }
  return winner;
}

describe("a running server", () => {
  const dataDir = () => join(root, "missing", "data");
  const socketPath = () => join(dataDir(), "server.sock");
  let server: ServerProcess;

  beforeAll(async () => {
    server = await startListening(dataDir(), { measureMemory: true });
  });

  afterAll(async () => {
    await stop(server);
  });

  test("creates the data folder and a user-only socket, and accepts a connection", async () => {
    expect(mode(join(root, "missing"))).toBe(0o700);
    expect(mode(dataDir())).toBe(0o700);
    expect(lstatSync(socketPath()).isSocket()).toBe(true);
    expect(mode(socketPath())).toBe(0o600);
    expect(server.stderr()).toContain(`Listening on ${socketPath()}`);
    expect(server.stderr()).toMatch(new RegExp(`pid ${server.child.pid}\\b`));
    const client = await connectClient(socketPath());
    client.destroy();
  });

  test("the server does not retain a large amount of data it skips after the hello", async () => {
    const connection = await connectProtocolClient(socketPath());
    const { socket } = connection;
    const frame = encodeFrame(0x7f, new Uint8Array(1024 * 1024 - 1).fill(7));
    const send = async (megabytes: number) => {
      for (let sent = 0; sent < megabytes; sent++) {
        if (!socket.write(frame)) await new Promise((resolve) => socket.once("drain", resolve));
      }
      await connection.client.call("ping");
    };
    try {
      await send(64);
      const growth = await measureRetention(server);
      await send(256);
      expect(await growth()).toBeLessThan(64 * 1024 * 1024);
    } finally {
      connection.close();
    }
  }, 30_000);
});

describe("data folder", () => {
  test("Windows startup refuses an unsafe folder before the lock or storage", async () => {
    const path = "C:\\" + "long folder\\".repeat(12) + "data";
    expect(Buffer.byteLength(path)).toBeGreaterThan(maxSocketPathBytes);
    const sid = "S-1-5-21-11-22-33-1001";
    const windows = {
      read: vi.fn(async (_path: string) =>
        JSON.stringify({
          kind: "folder",
          sid,
          owner: "S-1-5-21-11-22-33-1002",
          protected: true,
          rules: [{ sid, allow: true, fullControl: true, flags: 3 }],
        }),
      ),
      create: vi.fn(),
      realpath: () => path,
    };
    const getuid = vi.fn();
    const setup = {
      migrations: [],
      handlers: vi.fn(),
      hostName: { read: vi.fn(), checkIntervalMs: 1000 },
    };
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const nativeUid = process.getuid && vi.spyOn(process, "getuid");
    const time = vi.spyOn(record, "time");
    const useFolder = vi.spyOn(record, "useFolder");
    const acquire = vi.spyOn(lock, "acquireLock");
    const open = vi.spyOn(storage, "openStorage");
    const listen = vi.spyOn(socket, "listen");
    const { system, listeners, records } = standIn();
    const result = start(
      path,
      setup,
      () => undefined,
      { platform: "win32", getuid, windows },
      system,
    );
    await expect(result).rejects.toMatchObject({
      name: "ExitError",
      exitCode: exitCode.unusable,
      message: expect.stringMatching(/belongs to another account/),
    });
    expect(time.mock.calls.map(([, attrs]) => attrs["whaleshark.step"])).toEqual(["data_folder"]);
    expect(windows.read).toHaveBeenCalledExactlyOnceWith(path);
    expect(getuid).not.toHaveBeenCalled();
    if (nativeUid) expect(nativeUid).not.toHaveBeenCalled();
    expect(acquire).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);
    expect(records.size).toBe(0);
    expect(useFolder).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();
  });

  test("a list of unfinished clones that cannot be read is logged, left alone and does not stop the server", async () => {
    const dataDir = join(root, "locked-clones");
    mkdirSync(dataDir, { mode: 0o700 });
    const clones = join(dataDir, "clones.json");
    writeFileSync(clones, "[]", { mode: 0o000 });
    const server = await startListening(dataDir);
    expect(server.stderr()).toMatch(/^Could not clean up after unfinished clones: .*EACCES/m);
    await stop(server);
    chmodSync(clones, 0o600);
    expect(readFileSync(clones, "utf8")).toBe("[]");
  });

  test("a relative path to a symbolic link is used by its real path, a folder open to others becomes 0700, and a second server on it exits with code 3 and leaves the socket working", async () => {
    const target = join(root, "target");
    mkdirSync(target);
    chmodSync(target, 0o755);
    symlinkSync(target, join(root, "link"));
    const server = startServer(["run", "--data-dir", "link"], { cwd: root });
    await server.waitForLog(/^Listening on /m);
    expect(server.stderr()).toContain(`Listening on ${join(realpathSync(target), "server.sock")}`);
    expect(lstatSync(join(root, "link")).isSymbolicLink()).toBe(true);
    expect(mode(target)).toBe(0o700);
    expect(server.stderr()).toMatch(/from mode 0755 to 0700/);
    const socketPath = join(realpathSync(target), "server.sock");
    const { ino } = lstatSync(socketPath);
    const second = startServer(["run", "--data-dir", target]);
    expect((await exitOf(second)).code).toBe(3);
    expect(second.stderr()).toContain(realpathSync(target));
    expect(lstatSync(socketPath).ino).toBe(ino);
    (await connectClient(socketPath)).destroy();
    await stop(server);
  });

  test("a path that names a regular file, a folder that cannot be written and a socket path over 107 bytes each give code 4 with the reason", async () => {
    const file = join(root, "file");
    writeFileSync(file, "keep", { mode: 0o644 });
    const readOnly = join(root, "read-only");
    mkdirSync(readOnly, { mode: 0o500 });
    chmodSync(readOnly, 0o500);
    let long = root;
    while (Buffer.byteLength(join(long, "server.sock")) <= maxSocketPathBytes) {
      long = join(long, "long-folder-name");
    }
    const refused = (dataDir: string) => {
      const server = startServer(["run", "--data-dir", dataDir]);
      return exitOf(server).then(({ code }) => ({ code, log: server.stderr() }));
    };
    const [fileRun, readOnlyRun, longRun] = await Promise.all([
      refused(file),
      refused(readOnly),
      refused(long),
    ]);
    chmodSync(readOnly, 0o700);

    expect(fileRun.code).toBe(4);
    expect(fileRun.log).toContain(file);
    expect(readFileSync(file, "utf8")).toBe("keep");
    expect(mode(file)).toBe(0o644);

    if (process.getuid?.() !== 0) {
      expect(readOnlyRun.code).toBe(4);
      expect(readOnlyRun.log).toMatch(/permission denied \(EACCES\)/);
    }

    expect(longRun.code).toBe(4);
    expect(longRun.log).toMatch(/limit of 107 bytes/);
    expect(longRun.log).toContain(join(realpathSync(long), "server.sock"));
  });
});

describe("lock", () => {
  test("of five servers started at once, exactly one serves, on a fresh folder beside a server on another folder, and after a SIGKILL left a socket that refuses connections", async () => {
    const other = await startListening(join(root, "other"));
    const killedDir = join(root, "killed");
    const killedSocket = join(killedDir, "server.sock");
    const killed = await startListening(killedDir);
    killed.child.kill("SIGKILL");
    await exitOf(killed);
    expect(lstatSync(killedSocket).isSocket()).toBe(true);
    expect(await connectionRefused(killedSocket)).toBe("ECONNREFUSED");

    const winners = await Promise.all([race(join(root, "fresh"), 5), race(killedDir, 5)]);
    for (const path of ["fresh", "killed", "other"]) {
      (await connectClient(join(root, path, "server.sock"))).destroy();
    }
    for (const winner of [...winners, other]) await stop(winner!);
  }, 30_000);
});

describe("live socket", () => {
  test("a socket that answers is left alone even when the lock is free, and the server exits with 3", async () => {
    const dataDir = join(root, "live");
    mkdirSync(dataDir, { mode: 0o700 });
    const socketPath = join(dataDir, "server.sock");
    const other = createServer((connection) => connection.destroy());
    await new Promise<void>((resolve) => other.listen(socketPath, resolve));
    try {
      const { ino } = lstatSync(socketPath);
      const server = startServer(["run", "--data-dir", dataDir]);
      expect((await exitOf(server)).code).toBe(3);
      expect(server.stderr()).toContain(
        `Another server is already running for the data folder ${realpathSync(dataDir)}`,
      );
      expect(server.stderr()).not.toMatch(/Replaced/);
      expect(lstatSync(socketPath).ino).toBe(ino);
      (await connectClient(socketPath)).destroy();
    } finally {
      await new Promise((resolve) => other.close(resolve));
    }
  });
});

describe("not a socket", () => {
  test("a regular file, a folder or a symbolic link at the socket path gives code 4 and is left alone", async () => {
    const cases: [string, (path: string) => void][] = [
      ["file", (path) => writeFileSync(path, "keep")],
      ["folder", (path) => mkdirSync(path)],
      ["link", (path) => symlinkSync("/nonexistent-target", path)],
    ];
    await Promise.all(
      cases.map(async ([name, make]) => {
        const dataDir = join(root, `not-a-socket-${name}`);
        mkdirSync(dataDir, { mode: 0o700 });
        const socketPath = join(dataDir, "server.sock");
        make(socketPath);
        const before = lstatSync(socketPath);
        const server = startServer(["run", "--data-dir", dataDir]);
        expect((await exitOf(server)).code).toBe(4);
        expect(server.stderr()).toContain(socketPath);
        const after = lstatSync(socketPath);
        expect(after.ino).toBe(before.ino);
        expect(after.mode).toBe(before.mode);
      }),
    );
  });
});

describe("stop", () => {
  test("SIGINT and SIGHUP with clients connected stop cleanly", async () => {
    await Promise.all(
      (["SIGINT", "SIGHUP"] as const).map(async (signal) => {
        const dataDir = join(root, `stop-${signal}`);
        const socketPath = join(dataDir, "server.sock");
        const server = await startListening(dataDir);
        const clients = await Promise.all(
          Array.from({ length: 20 }, () => connectClient(socketPath)),
        );
        const closed = Promise.all(
          clients.map((client) => new Promise<void>((resolve) => client.once("close", resolve))),
        );
        for (const client of clients) {
          client.on("error", () => {});
          client.resume();
        }
        server.child.kill(signal);
        const { code } = await exitOf(server, 5000);
        expect(code).toBe(0);
        await closed;
        expect(existsSync(socketPath)).toBe(false);
        expect(server.stderr()).toContain(`Stopping after ${signal}`);
      }),
    );
  }, 30_000);
});

describe("socket removed", () => {
  test("deleting the socket file or the data folder gives code 1 within 5 seconds", async () => {
    const [socketGone, folderGone] = await Promise.all(
      ["socket-gone", "folder-gone"].map((name) => startListening(join(root, name))),
    );
    unlinkSync(join(root, "socket-gone", "server.sock"));
    const movedAway = join(root, "folder-moved-away");
    renameSync(join(root, "folder-gone"), movedAway);
    rmSync(movedAway, { recursive: true });
    const [socketExit, folderExit] = await Promise.all([
      exitOf(socketGone!, 5000),
      exitOf(folderGone!, 5000),
    ]);
    expect(socketExit.code).toBe(1);
    expect(socketGone!.stderr()).toMatch(/removed or replaced/);
    expect(socketGone!.stderr()).toContain("Exiting with code 1");
    expect(folderExit.code).toBe(1);
  });
});

describe("Windows transport", () => {
  const folder = {
    path: "D:\\Private Folder",
    identity: { kind: "windows", sid: "S-1-5-21-1001" },
  } as const;
  const path = endpointPath(folder.path, "win32");

  test.each([true, false])(
    "desktop lifetime is opt-in and stops cleanly (held %s)",
    async (held) => {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const { system, records, listeners } = standIn();
      const input = new PassThrough();
      let busy = true;
      const exit = vi.fn();
      const finish = vi.fn(async () => {});
      const stop = vi.fn();
      const running = await serve(
        folder,
        system,
        async () => ({
          pool: { accept: vi.fn(), stop },
          desktopHeld: () => busy,
          finish,
        }),
        exit,
        held ? input : undefined,
      );
      try {
        input.destroy();
        await vi.advanceTimersByTimeAsync(90_000);
        expect(stop).not.toHaveBeenCalled();
        busy = false;
        await vi.advanceTimersByTimeAsync(55_000);
        busy = true;
        await vi.advanceTimersByTimeAsync(30_000);
        expect(exit).not.toHaveBeenCalled();
        busy = false;
        await vi.advanceTimersByTimeAsync(60_000);
        if (!held) {
          expect(stop).not.toHaveBeenCalled();
          expect(records.has(path)).toBe(true);
          running.stop("SIGINT");
          await vi.advanceTimersByTimeAsync(0);
        }
        expect(exit).toHaveBeenCalledExactlyOnceWith(0);
        expect(stop).toHaveBeenCalledBefore(finish);
        expect(finish).toHaveBeenCalledBefore(exit);
        expect(records.size).toBe(0);
        expect(listeners.size).toBe(0);
      } finally {
        running.stop("SIGINT");
      }
    },
  );

  test("only the winner opens storage, publishes after binding and holds the lock through shutdown", async () => {
    const { system, records, listeners } = standIn();
    const accept = vi.fn();
    const finish = vi.fn(async () => {
      expect(listeners.size).toBe(1);
    });
    const closed = vi.fn(() => {
      expect(listeners.size).toBe(1);
    });
    const open = vi.fn(async (_path: string, onClose: (work: () => void) => void) => {
      expect(listeners.size).toBe(1);
      onClose(closed);
      return { pool: { accept, stop: vi.fn() }, finish };
    });
    const rename = system.files.rename.bind(system.files);
    system.files.rename = (from, to) => {
      expect(listeners.size).toBe(2);
      expect(from.startsWith(path + ".")).toBe(true);
      expect(to).toBe(path);
      rename(from, to);
    };
    let exit!: (code: number) => void;
    const ended = new Promise<number>((resolve) => {
      exit = resolve;
    });
    const logs = vi.spyOn(logging, "log");
    onTestFinished(() => {
      logs.mockRestore();
    });
    const starts = await Promise.allSettled(
      Array.from({ length: 5 }, () => serve(folder, system, open, exit)),
    );
    const winners = starts.filter((result) => result.status === "fulfilled");
    expect(winners).toHaveLength(1);
    for (const result of starts) {
      if (result.status === "rejected")
        expect(result.reason).toMatchObject({ exitCode: exitCode.locked });
    }
    const winner = winners[0].value;
    const saved = system.files.read(path);
    const published = JSON.parse(saved.text);
    expect(logs).toHaveBeenCalledWith("Listening on " + path);
    expect(logs.mock.calls.flat().join("\n")).not.toContain(published.token);
    expect(logs.mock.calls.flat().join("\n")).not.toContain(published.pipe);
    await expect(serve(folder, system, open, exit)).rejects.toMatchObject({
      exitCode: exitCode.locked,
    });
    expect(system.files.read(path)).toEqual(saved);
    expect(open).toHaveBeenCalledTimes(1);
    const socket = await connectLocalServer(folder.path, system);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(accept).toHaveBeenCalledOnce();
    socket.destroy();
    winner.stop("SIGTERM");
    expect(await ended).toBe(0);
    expect(finish).toHaveBeenCalledBefore(closed);
    expect(records.size).toBe(0);
    expect(listeners.size).toBe(0);
  });

  test.each(["missing", "replaced", "identical copy", "replacement during stop"])(
    "preserves the discovery path when %s",
    async (how) => {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const { system, records, listeners } = standIn();
      const exit = vi.fn();
      const running = await serve(
        folder,
        system,
        async () => ({ pool: { accept: vi.fn(), stop: vi.fn() }, finish: async () => {} }),
        exit,
      );
      const original = system.files.read(path);
      records.delete(path);
      if (how !== "missing")
        system.files.write(path, how === "identical copy" ? original.text : "keep me");
      const replacement = records.get(path);
      if (how === "replacement during stop") running.stop("SIGINT");
      await vi.advanceTimersByTimeAsync(1000);
      expect(exit).toHaveBeenCalledExactlyOnceWith(how === "replacement during stop" ? 0 : 1);
      expect(records.get(path)).toEqual(replacement);
      expect(listeners.size).toBe(0);
    },
  );

  test.each(["storage", "bind", "publish"])(
    "failed %s releases the lock without disturbing an existing file",
    async (step) => {
      const { system, listeners, records } = standIn();
      system.files.write(path, "keep me");
      const listen = system.listen.bind(system);
      if (step === "bind")
        system.listen = (name, accept) => {
          if (name.includes("server-")) throw new Error(name);
          return listen(name, accept);
        };
      const close = vi.fn();
      const result = serve(folder, system, async (_path, onClose) => {
        onClose(close);
        if (step === "storage") throw new Error("storage failed");
        return { pool: { accept: vi.fn(), stop: vi.fn() }, finish: async () => {} };
      });
      if (step === "storage") await expect(result).rejects.toThrow("storage failed");
      else
        await expect(result).rejects.toMatchObject({
          exitCode: 4,
          message: expect.not.stringContaining("whaleshark-server-"),
        });
      expect(close).toHaveBeenCalledOnce();
      expect(listeners.size).toBe(0);
      expect(records.size).toBe(1);
      expect(system.files.read(path).text).toBe("keep me");
    },
  );
});

test.each(["linux", "darwin", "win32"] as const)("signals and recorded OS on %s", (platform) => {
  expect(signalsFor(platform)).toEqual(
    platform === "win32" ? ["SIGINT"] : ["SIGTERM", "SIGINT", "SIGHUP"],
  );
  expect(aboutThisServer(platform)["os.type"]).toBe(platform === "win32" ? "windows" : platform);
});

test("Windows runs the production handlers, answers ping and restarts after Ctrl+C", async () => {
  const path = "C:\\" + "long folder\\".repeat(12) + "data";
  const disk = join(root, "windows");
  mkdirSync(disk);
  const sid = "S-1-5-21-11-22-33-1001";
  const read = vi.fn(async () =>
    JSON.stringify({
      kind: "folder",
      sid,
      owner: sid,
      protected: true,
      rules: [{ sid, allow: true, fullControl: true, flags: 3 }],
    }),
  );
  const host = {
    platform: "win32" as const,
    getuid: vi.fn(),
    windows: { read, create: vi.fn(), realpath: () => path },
    diskPath: () => disk,
  };
  const { system, listeners, records } = standIn();
  const handlers = vi.fn(production.handlers);
  const setup = { ...production, handlers };
  const unix = vi.spyOn(socket, "clearStaleSocket");
  const bindUnix = vi.spyOn(socket, "listen");
  const open = vi.spyOn(storage, "openStorage");
  const http = vi.spyOn(HttpServer.prototype, "listen").mockImplementation(function (
    this: HttpServer,
    ...args: unknown[]
  ) {
    const ready = args.at(-1);
    if (typeof ready === "function") ready();
    return this;
  });
  vi.spyOn(HttpServer.prototype, "address").mockReturnValue({
    address: "127.0.0.1",
    port: 12345,
    family: "IPv4",
  });
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  const sentinels = [
    "clones.json",
    "agents/789",
    "usage-cache.db",
    "hub-withdrawals/stale",
    "record-receiver/receiver.json",
    "session-moves/stale",
    "cache/forge-logs/current",
    "pages/stale",
    "cache/forge-logs/old",
    "terminals.sock",
    "computer-links.json",
    "mcp/secrets/12345678-1234-1234-1234-123456789012/env-key",
    "hub/key",
  ];
  for (const name of sentinels) {
    mkdirSync(join(disk, name, ".."), { recursive: true });
    writeFileSync(join(disk, name), "keep");
  }
  mkdirSync(join(disk, "server.db"));
  await expect(start(path, setup, () => undefined, host, system)).rejects.toMatchObject({
    exitCode: 4,
  });
  expect(listeners.size).toBe(0);
  expect(records.size).toBe(0);
  rmSync(join(disk, "server.db"), { recursive: true });
  const stopped = vi.fn();
  await start(path, setup, () => "SIGINT", host, system, stopped);
  expect(stopped).toHaveBeenCalledWith(0);
  expect(listeners.size).toBe(0);
  expect(handlers).not.toHaveBeenCalled();
  const closeTools = vi.spyOn(HttpServer.prototype, "close");
  const failed = vi.fn((_parts: Parameters<typeof production.handlers>[0]): never => {
    throw new Error("could not load sessions");
  });
  await expect(
    start(path, { ...production, handlers: failed }, () => undefined, host, system),
  ).rejects.toThrow("could not load sessions");
  expect(failed.mock.calls[0]![0].db.isOpen).toBe(false);
  expect(closeTools).toHaveBeenCalledOnce();
  expect(listeners.size).toBe(0);
  expect(records.size).toBe(0);
  open.mockClear();
  for (let i = 0; i < 2; i++) {
    let done!: (code: number) => void;
    const ended = new Promise<number>((resolve) => {
      done = resolve;
    });
    const running = await start(path, setup, () => undefined, host, system, done);
    try {
      expect(handlers.mock.calls[i]![0].identity).toEqual({ kind: "windows", sid });
      expect(handlers.mock.calls[i]![0].uid).toBeUndefined();
      const ssh = handlers.mock.calls[i]![0].builtInSsh;
      expect(ssh?.attach).toBeTypeOf("function");
      expect(ssh?.member).toBeTypeOf("function");
      expect(ssh?.link).toBeTypeOf("function");
      expect(handlers.mock.results[i]!.value).toMatchObject({
        phoneConnected: expect.any(Function),
      });
      expect(http).toHaveBeenCalledWith(
        { host: "127.0.0.1", port: 0, exclusive: true },
        expect.any(Function),
      );
      expect((await checkServer(path, 2000, system)).kind).toBe("answers");
      const held = handlers.mock.results[i]!.value.desktopHeld!;
      expect(held()).toBe(false);
      const reopened = await connectLocalServer(path, system);
      const desktop = new ClientConnection({
        app: { name: "whaleshark-desktop", version: "1.0.0" },
        write: (bytes) => {
          reopened.write(bytes);
        },
        close: () => reopened.end(),
      });
      reopened.on("data", (chunk: Buffer) => desktop.receive(chunk));
      reopened.on("close", () => desktop.streamClosed());
      desktop.open();
      await desktop.ready;
      await desktop.call("ping");
      expect(held()).toBe(true);
      desktop.close();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(held()).toBe(false);
      await expect(start(path, setup, () => undefined, host, system)).rejects.toMatchObject({
        exitCode: 3,
      });
      expect(open).toHaveBeenCalledTimes(i + 1);
      expect(unix).not.toHaveBeenCalled();
      expect(bindUnix).not.toHaveBeenCalled();
      expect(statSync(join(disk, "pending-stops")).size).toBeGreaterThan(0);
      expect(statSync(join(disk, "pending-receipts")).size).toBeGreaterThan(0);
    } finally {
      running.stop("SIGINT");
      expect(await ended).toBe(0);
    }
    expect(handlers.mock.calls[i]![0].db.isOpen).toBe(false);
    expect(existsSync(join(disk, "record", "open.json"))).toBe(true);
    expect(listeners.size).toBe(0);
    expect(records.size).toBe(0);
    expect((await checkServer(path, 2000, system)).kind).toBe("no_answer");
    for (const name of sentinels) expect(readFileSync(join(disk, name), "utf8")).toBe("keep");
  }
  expect(read).toHaveBeenCalledTimes(7);
  expect(host.getuid).not.toHaveBeenCalled();
});
