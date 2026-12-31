import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { PassThrough, Readable, Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { encodeMessage, MessageReader, preamble, type Message } from "@whaleshark/protocol";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { listenWindows, endpointPath } from "../../../packages/local-server/src/local-server.ts";
import { standIn } from "../../../packages/local-server/src/test-system.ts";
import {
  attachWaitMs,
  connectWaiting,
  phoneGreeting,
  errorLine,
  failedConnection,
  maxErrorLineBytes,
  relay,
  statusLine,
  type Connection,
} from "./attach.ts";
import { exitCode } from "./exit.ts";
import { entryPath } from "./paths.ts";
import {
  clientHello,
  connectClient,
  isolatedEnvironment,
  killStartedServers,
  ping,
  removeIsolatedEnvironment,
  startListening,
  temporaryFolder,
  withTimeout,
} from "./test-support.ts";

vi.setConfig({ testTimeout: 30_000 });

const okLine = "WHALESHARK-ATTACH 1 ok\n";

let root: string;
let removeRoot: () => Promise<void>;
const children = new Set<ChildProcessWithoutNullStreams>();
const servers = new Set<Server>();

beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
});

afterEach(async () => {
  for (const child of children) child.kill("SIGKILL");
  children.clear();
  killStartedServers();
  for (const server of servers) server.close();
  servers.clear();
  await removeRoot();
});

afterAll(removeIsolatedEnvironment);

interface Attach {
  child: ChildProcessWithoutNullStreams;
  stdout(): Buffer;
  stderr(): string;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  waitForStdout(check: (stdout: Buffer) => boolean, what: string): Promise<void>;
}

function startAttach(args: readonly string[], nodeArgs: readonly string[] = []): Attach {
  const env = isolatedEnvironment();
  const child = spawn(
    process.execPath,
    [...nodeArgs, "--disable-sigusr1", entryPath, "attach", ...args],
    { env, stdio: "pipe" },
  );
  children.add(child);
  const chunks: Buffer[] = [];
  let stderr = "";
  const listeners = new Set<() => void>();
  child.stdout.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
    for (const listener of listeners) listener();
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
  child.stdin.on("error", () => {});
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.once("close", (code, signal) => {
      children.delete(child);
      resolve({ code, signal });
      for (const listener of listeners) listener();
    }),
  );
  return {
    child,
    stdout: () => Buffer.concat(chunks),
    stderr: () => stderr,
    exited,
    waitForStdout(check, what) {
      return withTimeout(
        new Promise<void>((resolve, reject) => {
          const run = () => {
            if (check(Buffer.concat(chunks))) {
              listeners.delete(run);
              resolve();
            } else if (child.exitCode !== null || child.signalCode !== null) {
              listeners.delete(run);
              reject(new Error(`attach exited before ${what}: ${stderr}`));
            }
          };
          listeners.add(run);
          run();
        }),
        15_000,
        what,
      );
    },
  };
}

function exitOf(attach: Attach) {
  return withTimeout(attach.exited, 15_000, "attach to exit");
}

function messagesAfterStatus(stdout: Buffer): Message[] {
  const reader = new MessageReader();
  reader.helloAccepted();
  reader.push(stdout.subarray(okLine.length));
  const messages: Message[] = [];
  for (let result = reader.next(); result; result = reader.next()) {
    if (result.kind !== "message") throw new Error(`The stream broke: ${result.kind}`);
    messages.push(result.message);
  }
  return messages;
}

async function listenStandIn(path: string, onConnection: (socket: Socket) => void) {
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    socket.on("error", () => {});
    onConnection(socket);
  });
  servers.add(server);
  await new Promise<void>((resolve) => server.listen(path, resolve));
  return server;
}

describe("against a real server", () => {
  test("a hello and a request travel through attach after its status line, and the server stopping ends it with 0", async () => {
    const dataDir = join(root, "data");
    const server = await startListening(dataDir);
    expect(isolatedEnvironment().XDG_RUNTIME_DIR).toBeUndefined();
    const attach = startAttach(["--data-dir", dataDir]);
    attach.child.stdin.write(Buffer.concat([preamble, encodeMessage(clientHello()), ping(1)]));
    await attach.waitForStdout(
      (stdout) =>
        stdout.subarray(0, okLine.length).toString() === okLine &&
        messagesAfterStatus(stdout).some((message) => message.type === "reply"),
      "the reply to ping",
    );
    expect(attach.stdout().subarray(0, okLine.length).toString()).toBe(okLine);
    const messages = messagesAfterStatus(attach.stdout());
    expect(messages[0]?.type).toBe("hello");
    expect(messages.find((message) => message.type === "reply")).toMatchObject({ id: 1 });

    server.child.kill("SIGTERM");
    expect(await exitOf(attach)).toEqual({ code: 0, signal: null });
  });
});

describe("the status line", () => {
  test("is the only output when no socket exists, with exit code 9", async () => {
    const attach = startAttach(["--data-dir", join(root, "missing")]);
    expect(await exitOf(attach)).toEqual({ code: exitCode.notRunning, signal: null });
    expect(attach.stdout().toString()).toBe("WHALESHARK-ATTACH 1 not-running\n");
  });

  test("says not-running when the socket file is there and nothing listens", async () => {
    const dataDir = join(root, "data");
    mkdirSync(dataDir);
    const socketPath = join(dataDir, "server.sock");
    const holder = spawn(process.execPath, [
      "-e",
      `require("node:net").createServer().listen(${JSON.stringify(socketPath)}, () => process.kill(process.pid, "SIGKILL"))`,
    ]);
    await new Promise((resolve) => holder.once("exit", resolve));
    await expect(connectClient(socketPath)).rejects.toMatchObject({ code: "ECONNREFUSED" });

    const attach = startAttach(["--data-dir", dataDir]);
    expect(await exitOf(attach)).toEqual({ code: exitCode.notRunning, signal: null });
    expect(attach.stdout().toString()).toBe("WHALESHARK-ATTACH 1 not-running\n");
  });

  test("says unusable with the error code when the data folder is a file", async () => {
    const file = join(root, "file");
    writeFileSync(file, "");
    const attach = startAttach(["--data-dir", join(file, "data")]);
    expect(await exitOf(attach)).toEqual({ code: exitCode.unusable, signal: null });
    expect(attach.stdout().toString()).toBe("WHALESHARK-ATTACH 1 unusable ENOTDIR\n");
  });

  test("says unusable ENAMETOOLONG for a socket path over 107 bytes, and tries nothing", async () => {
    const dataDir = join(root, "d".repeat(107 - root.length - "/server.sock".length));
    expect(Buffer.byteLength(join(dataDir, "server.sock"))).toBe(108);
    const attach = startAttach(["--data-dir", dataDir]);
    expect(await exitOf(attach)).toEqual({ code: exitCode.unusable, signal: null });
    expect(attach.stdout().toString()).toBe("WHALESHARK-ATTACH 1 unusable ENAMETOOLONG\n");
  });

  test("is a pure function of the connection", () => {
    const lines = (
      [
        { kind: "ok", socket: undefined as unknown as Socket },
        { kind: "not-running" },
        { kind: "unusable", code: "EACCES" },
      ] satisfies Connection[]
    ).map(statusLine);
    expect(lines).toEqual([
      "WHALESHARK-ATTACH 1 ok\n",
      "WHALESHARK-ATTACH 1 not-running\n",
      "WHALESHARK-ATTACH 1 unusable EACCES\n",
    ]);
  });

  test("gives the operating system's code only when it is a short code", () => {
    const failure = (code: unknown) => Object.assign(new Error("failed"), { code });
    expect(failedConnection(failure("ENOENT"))).toEqual({ kind: "not-running" });
    expect(failedConnection(failure("ECONNREFUSED"))).toEqual({ kind: "not-running" });
    expect(failedConnection(failure("EACCES"))).toEqual({ kind: "unusable", code: "EACCES" });
    expect(failedConnection(failure("E".repeat(32)))).toEqual({
      kind: "unusable",
      code: "E".repeat(32),
    });
    for (const code of ["E".repeat(33), "lower", "WITH SPACE", "", 13, undefined]) {
      expect(failedConnection(failure(code))).toEqual({ kind: "unusable", code: "UNKNOWN" });
    }
  });
});

describe("usage errors", () => {
  test("exit with code 2, write nothing to stdout and one cut line to stderr", async () => {
    const attach = startAttach([`--${"x".repeat(4000)}`]);
    expect(await exitOf(attach)).toEqual({ code: exitCode.usage, signal: null });
    expect(attach.stdout().length).toBe(0);
    const stderr = attach.stderr();
    expect(stderr.endsWith("\n")).toBe(true);
    expect(stderr.split("\n")).toHaveLength(2);
    expect(Buffer.byteLength(stderr)).toBe(maxErrorLineBytes);
    expect(stderr).toMatch(/^attach: Unknown option '--x+/);
  });

  test.each([[["extra"]], [["--data-dir", ""]], [["--data-dir"]]])("%j", async (args) => {
    const attach = startAttach(args);
    expect(await exitOf(attach)).toEqual({ code: exitCode.usage, signal: null });
    expect(attach.stdout().length).toBe(0);
    expect(attach.stderr()).toMatch(/^attach: .+ \(usage: attach \[--data-dir <path>\]\)\n$/);
  });

  test("an error line is one line of at most 512 bytes, cut between characters", () => {
    expect(errorLine("a\nb\r\nc")).toBe("a b c\n");
    const cut = errorLine("é".repeat(1000));
    expect(Buffer.byteLength(cut)).toBe(maxErrorLineBytes - 1);
    expect(cut).toBe(`${"é".repeat(255)}\n`);
  });
});

describe("the relay", () => {
  test("the end of input half-closes the socket, and the server's last bytes still arrive", async () => {
    const dataDir = join(root, "data");
    mkdirSync(dataDir);
    let received = "";
    await listenStandIn(join(dataDir, "server.sock"), (socket) => {
      socket.setEncoding("utf8").on("data", (text: string) => (received += text));
      socket.once("end", () => socket.end(`last bytes after ${received}`));
    });
    const attach = startAttach(["--data-dir", dataDir]);
    await attach.waitForStdout((stdout) => stdout.toString() === okLine, "the status line");
    attach.child.stdin.end("question");
    expect(await exitOf(attach)).toEqual({ code: 0, signal: null });
    expect(attach.stdout().toString()).toBe(`${okLine}last bytes after question`);
  });

  test("after the socket closes, it ends only once the output has taken every byte", async () => {
    const socketPath = join(root, "server.sock");
    await listenStandIn(socketPath, (socket) => socket.end("last bytes"));
    const socket = await connectClient(socketPath);
    const taken: string[] = [];
    const pending: (() => void)[] = [];
    const output = new Writable({
      write(chunk: Buffer, _, done) {
        taken.push(chunk.toString());
        pending.push(done);
      },
    });
    let ended = false;
    const relayed = relay(socket, new PassThrough(), output).then(() => (ended = true));
    await new Promise((resolve) => socket.once("close", resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(taken.join("")).toBe("last bytes");
    expect(ended).toBe(false);
    while (pending.length > 0) pending.shift()?.();
    await withTimeout(relayed, 15_000, "the relay to end");
  });

  test.each(["SIGTERM", "SIGHUP", "SIGINT", "SIGPIPE"] as const)(
    "%s ends it with 0 and closes the socket",
    async (signal) => {
      const dataDir = join(root, "data");
      mkdirSync(dataDir);
      const closed = new Promise<void>((resolve) => {
        void listenStandIn(join(dataDir, "server.sock"), (socket) => socket.once("end", resolve));
      });
      const attach = startAttach(["--data-dir", dataDir]);
      await attach.waitForStdout((stdout) => stdout.toString() === okLine, "the status line");
      attach.child.kill(signal);
      expect(await exitOf(attach)).toEqual({ code: 0, signal: null });
      await withTimeout(closed, 15_000, "the stand-in server to see the client go");
    },
  );

  test("a write to standard output that fails ends it with 0", async () => {
    const dataDir = join(root, "data");
    mkdirSync(dataDir);
    await listenStandIn(join(dataDir, "server.sock"), (socket) =>
      socket.on("data", () => socket.write("reply")),
    );
    const attach = startAttach(["--data-dir", dataDir]);
    await attach.waitForStdout((stdout) => stdout.toString() === okLine, "the status line");
    attach.child.stdout.destroy();
    attach.child.stdin.write("question");
    expect(await exitOf(attach)).toEqual({ code: 0, signal: null });
  });

  test("an input that fails half-closes the socket", async () => {
    const socketPath = join(root, "server.sock");
    const ended = new Promise<void>((resolve) => {
      void listenStandIn(socketPath, (socket) => socket.once("end", resolve));
    });
    const socket = await connectClient(socketPath);
    const input = new PassThrough();
    void relay(socket, input, new PassThrough());
    input.destroy(new Error("read failed"));
    await withTimeout(ended, 15_000, "the stand-in server to see the end of input");
    socket.destroy();
  });

  test("with a reader that does not read while the server offers 64 MiB, at most 2 MiB is held", async () => {
    const offered = 64 * 1024 * 1024;
    const bound = 2 * 1024 * 1024;
    const socketPath = join(root, "server.sock");
    await listenStandIn(socketPath, (socket) => {
      const chunk = Buffer.alloc(1024 * 1024);
      let sent = 0;
      const offer = () => {
        while (sent < offered && !socket.destroyed) {
          sent += chunk.length;
          if (!socket.write(chunk)) return void socket.once("drain", offer);
        }
      };
      offer();
    });
    const socket = await connectClient(socketPath);
    const stalled = new Writable({ write: () => {} });
    void relay(socket, new PassThrough(), stalled);
    let maxHeld = 0;
    const measure = () => {
      maxHeld = Math.max(maxHeld, socket.readableLength + stalled.writableLength);
    };
    socket.on("data", measure);
    try {
      await vi.waitFor(
        () => {
          measure();
          const stoppedReading =
            socket.readableFlowing === false &&
            socket.readableLength >= socket.readableHighWaterMark;
          if (!stoppedReading && maxHeld <= bound) throw new Error("still reading");
        },
        { timeout: 20_000, interval: 20 },
      );
      expect(maxHeld).toBeLessThanOrEqual(bound);
      expect(socket.bytesRead).toBeLessThan(offered);
    } finally {
      socket.destroy();
    }
  });
});

describe("what attach holds from its input", () => {
  test("with a server that does not read while the input offers 64 MiB, at most 1 MiB is held", async () => {
    const offered = 64 * 1024 * 1024;
    const bound = 1024 * 1024;
    const socketPath = join(root, "server.sock");
    await listenStandIn(socketPath, (socket) => socket.pause());
    const socket = await connectClient(socketPath);
    const chunk = Buffer.alloc(64 * 1024);
    let produced = 0;
    const input = new Readable({
      read() {
        if (produced >= offered) return void this.push(null);
        produced += chunk.length;
        this.push(chunk);
      },
    });
    void relay(socket, input, new PassThrough());
    let maxHeld = 0;
    const measure = () => {
      maxHeld = Math.max(maxHeld, input.readableLength + socket.writableLength);
    };
    input.on("data", measure);
    try {
      await vi.waitFor(
        () => {
          measure();
          if (input.readableFlowing !== false && maxHeld <= bound && produced < offered) {
            throw new Error("still reading");
          }
        },
        { timeout: 20_000, interval: 20 },
      );
      expect(maxHeld).toBeLessThanOrEqual(bound);
      expect(produced).toBeLessThan(offered);
    } finally {
      socket.destroy();
      input.destroy();
    }
  });
});

describe("what attach loads", () => {
  test("its module imports only Node built-ins, paths.ts and exit.ts", () => {
    const source = readFileSync(new URL("./attach.ts", import.meta.url), "utf8");
    const specifiers = [...source.matchAll(/\bfrom\s+"([^"]+)"|\bimport\s*\(\s*"([^"]+)"/g)].map(
      (match) => match[1] ?? match[2],
    );
    expect(specifiers.length).toBeGreaterThan(0);
    for (const specifier of specifiers) {
      expect(specifier).toMatch(/^(?:node:.+|\.\/paths\.ts|\.\/exit\.ts)$/);
    }
  });

  test("main.ts attach loads no module beyond main.ts, attach.ts, paths.ts and exit.ts", async () => {
    const record = join(root, "loaded.txt");
    const hooks = join(root, "record-loads.mjs");
    writeFileSync(
      hooks,
      `import { appendFileSync } from "node:fs";
import { registerHooks } from "node:module";
registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith("file:")) appendFileSync(${JSON.stringify(record)}, url + "\\n");
    return nextLoad(url, context);
  },
});
`,
    );
    const attach = startAttach(
      ["--data-dir", join(root, "missing")],
      ["--import", pathToFileURL(hooks).href],
    );
    expect(await exitOf(attach)).toEqual({ code: exitCode.notRunning, signal: null });
    const loaded = readFileSync(record, "utf8")
      .trim()
      .split("\n")
      .map((url) => fileURLToPath(url))
      .sort();
    const beside = (name: string) => fileURLToPath(new URL(`./${name}`, import.meta.url));
    expect(loaded).toEqual(
      [beside("attach.ts"), beside("exit.ts"), beside("main.ts"), beside("paths.ts")].sort(),
    );
  });
});

describe("Windows attach", () => {
  const dataDir = "D:\\data";
  const path = endpointPath(dataDir, "win32");

  test("waits across publication and relays only the status, greeting and original bytes", async () => {
    const { system } = standIn();
    vi.useFakeTimers();
    try {
      const read = vi.spyOn(system.files, "read");
      const waiting = connectWaiting(dataDir, attachWaitMs, system);
      await vi.advanceTimersByTimeAsync(199);
      expect(read).toHaveBeenCalledOnce();
      const listener = await listenWindows(dataDir, system, (socket) => socket.pipe(socket));
      await vi.advanceTimersByTimeAsync(1);
      const result = await waiting;
      expect(result.kind).toBe("ok");
      if (result.kind !== "ok") throw new Error(statusLine(result));
      const bytes = Buffer.from([0, 255, 10, 7, 0, 1]);
      const greeting = phoneGreeting("1".repeat(32));
      const output = new PassThrough();
      output.write(statusLine(result));
      result.socket.write(greeting);
      await relay(result.socket, Readable.from([bytes]), output);
      expect(output.read(output.readableLength)).toEqual(
        Buffer.concat([Buffer.from(okLine + greeting), bytes]),
      );
      listener.close();
    } finally {
      vi.useRealTimers();
    }
  });

  test("retries only a missing record or absent listener and stops after eight seconds", async () => {
    const { system, listeners } = standIn();
    expect(statusLine(await connectWaiting(dataDir, 0, system))).toBe(
      "WHALESHARK-ATTACH 1 not-running\n",
    );
    const listener = await listenWindows(dataDir, system, vi.fn());
    listeners.clear();
    const connect = vi.spyOn(system, "connect");
    vi.useFakeTimers();
    try {
      const waiting = connectWaiting(dataDir, attachWaitMs, system);
      await vi.advanceTimersByTimeAsync(8000);
      expect(statusLine(await waiting)).toBe("WHALESHARK-ATTACH 1 not-running\n");
      expect(connect).toHaveBeenCalledTimes(40);
    } finally {
      vi.useRealTimers();
      listener.close();
    }
  });

  test("reports invalid data, rejected proof and denied access once, even with --wait", async () => {
    const { system, listeners } = standIn();
    system.files.write(path, "bad");
    const status = async () => statusLine(await connectWaiting(dataDir, attachWaitMs, system));
    expect(await status()).toBe("WHALESHARK-ATTACH 1 unusable EINVAL\n");
    system.files.remove(path);
    const listener = await listenWindows(dataDir, system, vi.fn());
    const [name] = listeners.keys();
    listeners.set(name, (socket) => socket.once("data", () => socket.end(Buffer.alloc(64))));
    const connect = vi.spyOn(system, "connect");
    expect(await status()).toBe("WHALESHARK-ATTACH 1 unusable EACCES\n");
    expect(connect).toHaveBeenCalledOnce();
    connect.mockImplementation(() => {
      throw Object.assign(new Error(name), { code: "EACCES" });
    });
    expect(await status()).toBe("WHALESHARK-ATTACH 1 unusable EACCES\n");
    expect(connect).toHaveBeenCalledTimes(2);
    listener.close();
  });
});
