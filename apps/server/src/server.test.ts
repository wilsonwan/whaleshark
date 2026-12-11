import { spawn } from "node:child_process";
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
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { maxSocketPathBytes } from "./paths.ts";
import {
  connectClient,
  isolatedEnvironment,
  removeIsolatedEnvironment,
  killStartedServers,
  startListening,
  startServer,
  temporaryFolder,
  withTimeout,
  type ServerProcess,
} from "./test-support.ts";

// Each test starts real server processes, which can be slow on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

afterAll(removeIsolatedEnvironment);

let root: string;
let removeRoot: () => Promise<void>;

beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
});

afterEach(async () => {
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

/** Starts several servers at once and checks that exactly one serves and the rest exit with 3. */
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

describe("start", () => {
  test("creates the data folder and a user-only socket, and accepts a connection", async () => {
    const dataDir = join(root, "missing", "data");
    const server = await startListening(dataDir);
    const socketPath = join(dataDir, "server.sock");
    expect(mode(join(root, "missing"))).toBe(0o700);
    expect(mode(dataDir)).toBe(0o700);
    expect(lstatSync(socketPath).isSocket()).toBe(true);
    expect(mode(socketPath)).toBe(0o600);
    expect(server.stderr()).toContain(`Listening on ${socketPath}`);
    expect(server.stderr()).toMatch(new RegExp(`pid ${server.child.pid}\\b`));
    const client = await connectClient(socketPath);
    client.destroy();
    await stop(server);
  });
});

describe("data folder", () => {
  test("a folder open to the group and others becomes 0700, and the change is logged", async () => {
    const dataDir = join(root, "data");
    mkdirSync(dataDir);
    chmodSync(dataDir, 0o755);
    const server = await startListening(dataDir);
    expect(mode(dataDir)).toBe(0o700);
    expect(server.stderr()).toMatch(/from mode 0755 to 0700/);
    await stop(server);
  });

  test("a path that names a regular file gives code 4 and the file is unchanged", async () => {
    const dataDir = join(root, "file");
    writeFileSync(dataDir, "keep", { mode: 0o644 });
    const server = startServer(["run", "--data-dir", dataDir]);
    expect((await exitOf(server)).code).toBe(4);
    expect(server.stderr()).toContain(dataDir);
    expect(readFileSync(dataDir, "utf8")).toBe("keep");
    expect(mode(dataDir)).toBe(0o644);
  });

  test.skipIf(process.getuid?.() === 0)(
    "a folder that cannot be written gives code 4 with the reason",
    async () => {
      const dataDir = join(root, "read-only");
      mkdirSync(dataDir, { mode: 0o500 });
      chmodSync(dataDir, 0o500);
      const server = startServer(["run", "--data-dir", dataDir]);
      expect((await exitOf(server)).code).toBe(4);
      expect(server.stderr()).toMatch(/permission denied \(EACCES\)/);
      chmodSync(dataDir, 0o700);
    },
  );

  test("a symbolic link to a folder is used by its real path and shares the lock", async () => {
    const target = join(root, "target");
    mkdirSync(target, { mode: 0o700 });
    const link = join(root, "link");
    symlinkSync(target, link);
    const server = await startListening(link);
    expect(server.stderr()).toContain(`Listening on ${join(realpathSync(target), "server.sock")}`);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    const second = startServer(["run", "--data-dir", target]);
    expect((await exitOf(second)).code).toBe(3);
    await stop(server);
  });

  test("a socket path over 107 bytes gives code 4 and names the limit", async () => {
    let dataDir = root;
    while (Buffer.byteLength(join(dataDir, "server.sock")) <= maxSocketPathBytes) {
      dataDir = join(dataDir, "long-folder-name");
    }
    const server = startServer(["run", "--data-dir", dataDir]);
    expect((await exitOf(server)).code).toBe(4);
    expect(server.stderr()).toMatch(/limit of 107 bytes/);
    expect(server.stderr()).toContain(join(realpathSync(dataDir), "server.sock"));
  });

  test("a relative path is resolved against the working folder", async () => {
    const server = startServer(["run", "--data-dir", "relative"], { cwd: root });
    await server.waitForLog(/^Listening on /m);
    expect(server.stderr()).toContain(
      `Listening on ${join(realpathSync(root), "relative", "server.sock")}`,
    );
    await stop(server);
  });
});

describe("lock", () => {
  test("a second server exits with code 3, names the folder and leaves the socket working", async () => {
    const dataDir = join(root, "data");
    const first = await startListening(dataDir);
    const socketPath = join(dataDir, "server.sock");
    const { ino } = lstatSync(socketPath);
    const second = startServer(["run", "--data-dir", dataDir]);
    expect((await exitOf(second)).code).toBe(3);
    expect(second.stderr()).toContain(dataDir);
    expect(lstatSync(socketPath).ino).toBe(ino);
    (await connectClient(socketPath)).destroy();
    await stop(first);
  });

  test("of five servers started at once on a fresh folder, exactly one serves", async () => {
    const winner = await race(join(root, "fresh"), 5);
    await stop(winner);
  }, 30_000);

  test("of five servers started at once after a SIGKILL, exactly one serves", async () => {
    const dataDir = join(root, "data");
    const killed = await startListening(dataDir);
    killed.child.kill("SIGKILL");
    await exitOf(killed);
    expect(lstatSync(join(dataDir, "server.sock")).isSocket()).toBe(true);
    const winner = await race(dataDir, 5);
    await stop(winner);
  }, 30_000);

  test("servers on different data folders run side by side", async () => {
    const one = await startListening(join(root, "one"));
    const two = await startListening(join(root, "two"));
    (await connectClient(join(root, "one", "server.sock"))).destroy();
    (await connectClient(join(root, "two", "server.sock"))).destroy();
    await stop(one);
    await stop(two);
  });
});

describe("stale socket", () => {
  test("a socket file left by a killed server refuses connections and is replaced at the next start", async () => {
    const dataDir = join(root, "data");
    const socketPath = join(dataDir, "server.sock");
    const killed = await startListening(dataDir);
    killed.child.kill("SIGKILL");
    await exitOf(killed);
    expect(lstatSync(socketPath).isSocket()).toBe(true);
    expect(await connectionRefused(socketPath)).toBe("ECONNREFUSED");
    const next = await startListening(dataDir);
    (await connectClient(socketPath)).destroy();
    await stop(next);
  });
});

describe("live socket", () => {
  test("a socket that answers is left alone even when the lock is free, and the server exits with 3", async () => {
    // A server the lock cannot see, as from another network namespace, is staged by a listener
    // on the socket path that holds no lock.
    const dataDir = join(root, "data");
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
  const cases: [string, (path: string) => void][] = [
    ["a regular file", (path) => writeFileSync(path, "keep")],
    ["a folder", (path) => mkdirSync(path)],
    ["a symbolic link", (path) => symlinkSync("/nonexistent-target", path)],
  ];
  test.each(cases)("%s at the socket path gives code 4 and is left alone", async (_, make) => {
    const dataDir = join(root, "data");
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
  });
});

describe("stop", () => {
  test.each(["SIGTERM", "SIGINT", "SIGHUP"] as const)(
    "%s with one hundred clients connected stops cleanly in under 5 seconds",
    async (signal) => {
      const dataDir = join(root, "data");
      const socketPath = join(dataDir, "server.sock");
      const server = await startListening(dataDir);
      const clients = await Promise.all(
        Array.from({ length: 100 }, () => connectClient(socketPath)),
      );
      const closed = Promise.all(
        clients.map((client) => new Promise<void>((resolve) => client.once("close", resolve))),
      );
      for (const client of clients) client.on("error", () => {});
      const startedAt = Date.now();
      server.child.kill(signal);
      const { code } = await exitOf(server, 5000);
      expect(Date.now() - startedAt).toBeLessThan(5000);
      expect(code).toBe(0);
      await withTimeout(closed, 5000, "the clients to see their connections close");
      expect(existsSync(socketPath)).toBe(false);
      expect(server.stderr()).toContain(`Stopping after ${signal}`);
      const next = await startListening(dataDir);
      await stop(next);
    },
    30_000,
  );
});

describe("connections", () => {
  test("a client that sends data gets nothing back and stays connected", async () => {
    const dataDir = join(root, "data");
    const socketPath = join(dataDir, "server.sock");
    const server = await startListening(dataDir);
    const client = await connectClient(socketPath);
    let received = 0;
    let closed = false;
    client.on("data", (chunk: Buffer) => (received += chunk.length));
    client.on("close", () => (closed = true));
    client.write(Buffer.alloc(1024 * 1024, 1));
    client.write("hello\n");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(received).toBe(0);
    expect(closed).toBe(false);
    client.destroy();
    await stop(server);
  });

  test("a large amount of data does not grow the server's memory", async () => {
    const dataDir = join(root, "data");
    const server = await startListening(dataDir);
    const rss = () => {
      const match = /^VmRSS:\s+(\d+) kB/m.exec(
        readFileSync(`/proc/${server.child.pid}/status`, "utf8"),
      );
      return Number(match?.[1]) * 1024;
    };
    const client = await connectClient(join(dataDir, "server.sock"));
    const chunk = Buffer.alloc(1024 * 1024, 7);
    const send = async (megabytes: number) => {
      for (let sent = 0; sent < megabytes; sent++) {
        if (!client.write(chunk)) await new Promise((resolve) => client.once("drain", resolve));
      }
    };
    // The first data warms up the heap. After that, more data must not grow it.
    await send(128);
    const warm = rss();
    await send(512);
    await new Promise<void>((resolve) => client.end(resolve));
    expect(rss() - warm).toBeLessThan(32 * 1024 * 1024);
    await stop(server);
  }, 30_000);

  test("a client killed while connected does not stop the server, and nothing is logged", async () => {
    const dataDir = join(root, "data");
    const socketPath = join(dataDir, "server.sock");
    const server = await startListening(dataDir);
    const logged = server.stderr();
    const client = spawn(
      process.execPath,
      [
        "-e",
        `const s = require("node:net").connect(${JSON.stringify(socketPath)}, () => { s.write("x".repeat(65536)); console.log("connected"); });`,
      ],
      { env: isolatedEnvironment(), stdio: ["ignore", "pipe", "ignore"] },
    );
    await new Promise((resolve) => client.stdout.once("data", resolve));
    client.kill("SIGKILL");
    await new Promise((resolve) => client.once("exit", resolve));
    await new Promise((resolve) => setTimeout(resolve, 300));
    (await connectClient(socketPath)).destroy();
    expect(server.child.exitCode).toBeNull();
    expect(server.stderr()).toBe(logged);
    await stop(server);
  });
});

describe("socket removed", () => {
  test("deleting the socket file gives code 1 within 5 seconds", async () => {
    const dataDir = join(root, "data");
    const server = await startListening(dataDir);
    unlinkSync(join(dataDir, "server.sock"));
    expect((await exitOf(server, 5000)).code).toBe(1);
    expect(server.stderr()).toMatch(/removed or replaced/);
  });

  test("removing the data folder gives code 1 within 5 seconds", async () => {
    const dataDir = join(root, "data");
    const server = await startListening(dataDir);
    rmSync(dataDir, { recursive: true });
    expect((await exitOf(server, 5000)).code).toBe(1);
  });
});

describe("no port", () => {
  test("SIGUSR1 leaves the server running and opens no debugger", async () => {
    const dataDir = join(root, "data");
    const server = await startListening(dataDir);
    server.child.kill("SIGUSR1");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(server.child.exitCode).toBeNull();
    expect(server.stderr()).not.toMatch(/Debugger listening/i);
    (await connectClient(join(dataDir, "server.sock"))).destroy();
    await stop(server);
  });
});
