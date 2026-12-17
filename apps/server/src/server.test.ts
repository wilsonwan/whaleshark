import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { encodeFrame, encodeMessage, preamble } from "@whaleshark/protocol";
import { afterAll, beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { maxSocketPathBytes } from "./paths.ts";
import {
  clientHello,
  concatBytes,
  connectClient,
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
  return new Promise((resolve) => {
    const socket = connect(path);
    socket.once("connect", () => {
      socket.destroy();
      resolve(undefined);
    });
    socket.once("error", (error: NodeJS.ErrnoException) => resolve(error.code));
  });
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
    server = await startListening(dataDir());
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

  test("a large amount of data after the hello does not grow the server's memory", async () => {
    const rss = () => {
      const match = /^VmRSS:\s+(\d+) kB/m.exec(
        readFileSync(`/proc/${server.child.pid}/status`, "utf8"),
      );
      return Number(match?.[1]) * 1024;
    };
    const client = await connectClient(socketPath());
    client.write(concatBytes(preamble, encodeMessage(clientHello())));
    const frame = encodeFrame(0x7f, new Uint8Array(1024 * 1024 - 1).fill(7));
    const send = async (megabytes: number) => {
      for (let sent = 0; sent < megabytes; sent++) {
        if (!client.write(frame)) await new Promise((resolve) => client.once("drain", resolve));
      }
    };
    // The first data warms up the heap. After that, 256 MiB more must not grow it by more than a
    // quarter of that: a server that kept the data it skips would grow by all of it. When this was
    // written the growth was -5 to 15 MiB alone and up to 37 MiB in a full run, on a busy machine.
    const sent = 256;
    await send(64);
    const warm = rss();
    await send(sent);
    await new Promise<void>((resolve) => client.end(resolve));
    expect(rss() - warm).toBeLessThan((sent / 4) * 1024 * 1024);
  }, 30_000);
});

describe("data folder", () => {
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
  test("SIGINT and SIGHUP with clients connected stop cleanly in under 5 seconds", async () => {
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
        const startedAt = Date.now();
        server.child.kill(signal);
        const { code } = await exitOf(server, 5000);
        expect(Date.now() - startedAt).toBeLessThan(5000);
        expect(code).toBe(0);
        await withTimeout(closed, 5000, "the clients to see their connections close");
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
    rmSync(join(root, "folder-gone"), { recursive: true });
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
