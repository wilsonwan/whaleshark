import {
  connectLocalServer,
  localSystem,
} from "../../../packages/local-server/src/local-server.ts";
import { sessionMoveFeature } from "@whaleshark/protocol";
import { spawn, type ChildProcess } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CallError,
  ClientConnection,
  encodeMessage,
  MessageReader,
  preamble,
  protocolMajor,
  type CallOptions,
  type MethodName,
  type Params,
  type ClientOptions,
  type Hello,
  type KnownEvent,
  type Message,
  type ReplyError,
} from "@whaleshark/protocol";
import { killProcessGroup } from "./agent-process.ts";
import { serverArgs, socketPathFor } from "./paths.ts";
import { endProcessesWith } from "./test-processes.ts";
import { noteServer } from "./test-record.ts";

const refusingProgram = `#!/bin/sh
echo "$(basename "$0") is a test fake and does not reach the service manager" >&2
exit 1
`;

let isolated: { root: string; env: NodeJS.ProcessEnv } | undefined;

function makeWritable(path: string): void {
  try {
    const stats = lstatSync(path);
    if (stats.isSymbolicLink()) return;
    if (stats.isDirectory()) {
      chmodSync(path, 0o700);
      for (const entry of readdirSync(path)) makeWritable(join(path, entry));
    } else {
      chmodSync(path, 0o600);
    }
  } catch {
    return;
  }
}

function removeTree(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    makeWritable(path);
    try {
      rmSync(path, { recursive: true, force: true });
    } catch {
      return;
    }
  }
}

function onTerminate(signal: NodeJS.Signals): void {
  removeIsolatedEnvironment();
  try {
    process.kill(process.pid, signal);
  } catch {
    process.exit(1);
  }
}

/**
 * The environment every process a test starts runs in: a temporary home and configuration folder,
 * no session variables, and fake service manager commands first on the PATH. The default data
 * folder is therefore inside the temporary home.
 */
function childCoverage(): NodeJS.ProcessEnv {
  const folder = process.env.WHALESHARK_CHILD_COVERAGE;
  return folder ? { NODE_V8_COVERAGE: folder } : {};
}

export function isolatedEnvironment(): NodeJS.ProcessEnv {
  if (!isolated) {
    const root = mkdtempSync(join(tmpdir(), "ws-env-"));
    const bin = join(root, "bin");
    mkdirSync(bin);
    for (const name of ["systemctl", "loginctl"]) {
      writeFileSync(join(bin, name), refusingProgram, { mode: 0o755 });
    }
    mkdirSync(join(root, "home"), { mode: 0o700 });
    const sharedCache = process.env.WHALESHARK_COMPILE_CACHE;
    const compileCache = sharedCache || join(root, "compile-cache");
    if (!sharedCache) mkdirSync(compileCache);
    isolated = {
      root,
      env: {
        PATH: `${bin}${delimiter}${process.env.PATH ?? "/usr/bin:/bin"}`,
        HOME: join(root, "home"),
        XDG_CONFIG_HOME: join(root, "config"),
        NODE_COMPILE_CACHE: compileCache,
        ...childCoverage(),
      },
    };
    process.once("exit", removeIsolatedEnvironment);
    process.once("SIGTERM", onTerminate);
    process.once("SIGINT", onTerminate);
  }
  return { ...isolated.env };
}

/** Removes the temporary folder behind `isolatedEnvironment`. Call it after a file's tests. */
export function removeIsolatedEnvironment(): void {
  if (!isolated) return;
  process.off("exit", removeIsolatedEnvironment);
  process.off("SIGTERM", onTerminate);
  process.off("SIGINT", onTerminate);
  for (const child of started) forceStop(child);
  for (const child of stopping.keys()) forceStop(child);
  removeTree(isolated.root);
  isolated = undefined;
}

export interface ServerProcess {
  child: ChildProcess;
  /** Everything it has written to stdout so far. */
  stdout(): string;
  /** Everything it has written to stderr so far. */
  stderr(): string;
  /** Resolves with its exit code, or with the signal that ended it. */
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  /** Resolves when stderr matches, and rejects if the process exits first or time runs out. */
  waitForLog(pattern: RegExp, timeoutMs?: number): Promise<void>;
}

const servers = new Map<string, ServerProcess>();
const started = new Set<ChildProcess>();
const stopping = new Map<ChildProcess, Promise<void>>();
const shutdownGraceMs = 4000;

export function isStopping(child: ChildProcess): boolean {
  return stopping.has(child);
}

function forceStop(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") child.kill("SIGKILL");
  else if (child.pid !== undefined) killProcessGroup(child.pid);
}

export interface StartOptions {
  measureMemory?: boolean;
  cwd?: string;
  /** Variables added to the isolated environment. */
  env?: NodeJS.ProcessEnv;
}

/** Starts a server command in the isolated environment. */
export function startServer(args: readonly string[], options: StartOptions = {}): ServerProcess {
  return startProcess(serverArgs(args), options);
}

const testEntryPath = fileURLToPath(new URL("./test-entry.ts", import.meta.url));

/** Starts a server command through the test entry, with the named test setup. */
export function startTestServer(
  setup: string,
  args: readonly string[],
  options: StartOptions = {},
): ServerProcess {
  return startProcess(["--disable-sigusr1", testEntryPath, setup, ...args], options);
}

/** Starts Node with the given arguments in the isolated environment. */
export function startProcess(
  nodeArgs: readonly string[],
  options: StartOptions = {},
): ServerProcess {
  const args = options.measureMemory
    ? ["--expose-gc", "--import", new URL("./test-memory.ts", import.meta.url).href, ...nodeArgs]
    : nodeArgs;
  const child = spawn(process.execPath, args, {
    cwd: options.cwd,
    detached: process.platform !== "win32",
    env: { ...isolatedEnvironment(), ...options.env },
    stdio: options.measureMemory ? ["ignore", "pipe", "pipe", "ipc"] : ["ignore", "pipe", "pipe"],
  });
  started.add(child);
  let closed = false;
  let stdout = "";
  let stderr = "";
  const listeners = new Set<() => void>();
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
    for (const listener of listeners) listener();
  });
  child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("exit", () => {
      if (process.platform !== "win32" && child.pid !== undefined) killProcessGroup(child.pid);
    });
    child.once("close", (code, signal) => {
      closed = true;
      started.delete(child);
      resolve({ code, signal });
      for (const listener of listeners) listener();
    });
  });
  const server: ServerProcess = {
    child,
    stdout: () => stdout,
    stderr: () => stderr,
    exited,
    waitForLog(pattern, timeoutMs = 10_000) {
      return new Promise((resolve, reject) => {
        const check = () => {
          if (pattern.test(stderr)) finish();
          else if (closed) {
            finish(new Error(`The process exited before logging ${pattern}:\n${stderr}`));
          }
        };
        const finish = (error?: Error) => {
          clearTimeout(timer);
          listeners.delete(check);
          if (error) reject(error);
          else resolve();
        };
        const timer = setTimeout(
          () => finish(new Error(`Timed out waiting for ${pattern}:\n${stderr}`)),
          timeoutMs,
        );
        listeners.add(check);
        check();
      });
    },
  };
  const index = nodeArgs.indexOf("--data-dir");
  const dataDir = index < 0 ? undefined : nodeArgs[index + 1];
  if (dataDir && nodeArgs.includes("run")) {
    const folder = resolve(options.cwd ?? process.cwd(), dataDir);
    const path = socketPathFor(folder);
    noteServer(child, folder);
    servers.set(path, server);
    void exited.then(() => {
      if (servers.get(path) === server) servers.delete(path);
    });
  }
  return server;
}

/** Starts `run` on a data folder and waits until it listens. */
export async function startListening(
  dataDir: string,
  options?: StartOptions,
): Promise<ServerProcess> {
  const server = startServer(["run", "--data-dir", dataDir], options);
  await server.waitForLog(/^Listening on /m);
  return server;
}

/** Kills every server a test started and did not see exit. */
export function killStartedServers(): void {
  for (const child of started) {
    const timer = setTimeout(() => forceStop(child), shutdownGraceMs);
    const closed = new Promise<void>((resolve) => {
      child.once("close", () => {
        clearTimeout(timer);
        stopping.delete(child);
        resolve();
      });
    });
    stopping.set(child, closed);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  }
  started.clear();
}

export async function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out after ${ms} ms: ${what}`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function ifPresent<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * Every file below the folders, with its content. A running server may remove a file during the
 * reading: that one is left out. A stop removes files too, so a test that looks for a value nobody
 * may keep reads both before and after the stop.
 */
export function storedFiles(...folders: string[]): { path: string; bytes: Buffer }[] {
  return folders.flatMap((folder) =>
    (ifPresent(() => readdirSync(folder, { withFileTypes: true })) ?? []).flatMap((entry) => {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) return storedFiles(path);
      const bytes = entry.isFile() ? ifPresent(() => readFileSync(path)) : undefined;
      return bytes ? [{ path, bytes }] : [];
    }),
  );
}

/** A connected client. Rejects when the connection fails. */
export function connectClient(path: string): Promise<Socket> {
  return connectLocalServer(dirname(path), localSystem(process.platform));
}

/** A temporary folder with a short path, so socket paths stay within Linux's limit. */
export async function temporaryFolder(): Promise<{ path: string; remove: () => Promise<void> }> {
  const path = await mkdtemp(join(tmpdir(), "ws-"));
  return {
    path,
    async remove() {
      await Promise.all(stopping.values());
      await endProcessesWith(path);
      await rm(path, { recursive: true, force: true });
    },
  };
}

export function clientHello(protocol = protocolMajor): Hello {
  return { type: "hello", protocol, features: [], app: { name: "test-client", version: "1.0.0" } };
}

export function ping(id: number): Uint8Array {
  return encodeMessage({ type: "request", id, method: "ping", params: {} });
}

/**
 * A client that speaks the protocol by hand, for tests that send raw bytes. It reads what the
 * server sends with the package's reader and records every message.
 */
export class RawClient {
  readonly socket: Socket;
  readonly messages: Message[] = [];
  /** Every byte received, in order. */
  readonly bytes: Buffer[] = [];
  readonly closed: Promise<void>;
  #reader = new MessageReader();
  #listeners = new Set<() => void>();
  #isClosed = false;

  constructor(socket: Socket, read = true) {
    this.socket = socket;
    this.#reader.helloAccepted();
    socket.on("error", () => {});
    this.closed = new Promise((resolve) =>
      socket.once("close", () => {
        this.#isClosed = true;
        resolve();
        this.#notify();
      }),
    );
    if (read) this.read();
  }

  static async connect(path: string, read = true): Promise<RawClient> {
    return new RawClient(await connectClient(path), read);
  }

  read(): void {
    this.socket.on("data", (chunk: Buffer) => {
      this.bytes.push(chunk);
      this.#reader.push(chunk);
      for (let result = this.#reader.next(); result; result = this.#reader.next()) {
        if (result.kind !== "message")
          throw new Error(`The server broke the stream: ${result.kind}`);
        this.messages.push(result.message);
      }
      this.#notify();
    });
  }

  get isClosed(): boolean {
    return this.#isClosed;
  }

  write(...parts: Uint8Array[]): void {
    for (const part of parts) this.socket.write(part);
  }

  /** Sends the preamble and a hello. */
  hello(protocol = protocolMajor): void {
    this.write(preamble, encodeMessage(clientHello(protocol)));
  }

  waitFor(match: (message: Message) => boolean, timeoutMs = 5000): Promise<Message> {
    return this.#until(() => this.messages.find(match), timeoutMs, "a matching message");
  }

  reply(id: number, timeoutMs = 5000): Promise<Message> {
    return this.waitFor((message) => message.type === "reply" && message.id === id, timeoutMs);
  }

  /** Waits until the connection closes, and returns every message received. */
  async waitForClose(timeoutMs = 5000): Promise<Message[]> {
    await withTimeout(this.closed, timeoutMs, "the connection to close");
    return this.messages;
  }

  #until<T>(check: () => T | undefined, timeoutMs: number, what: string): Promise<T> {
    return new Promise((resolve, reject) => {
      const run = () => {
        const value = check();
        if (value !== undefined) finish(value);
        else if (this.#isClosed)
          finish(undefined, new Error(`The connection closed before ${what}`));
      };
      const finish = (value: T | undefined, error?: Error) => {
        clearTimeout(timer);
        this.#listeners.delete(run);
        if (error) reject(error);
        else resolve(value as T);
      };
      const timer = setTimeout(
        () => finish(undefined, new Error(`Timed out waiting for ${what}`)),
        timeoutMs,
      );
      this.#listeners.add(run);
      run();
    });
  }

  #notify(): void {
    for (const listener of this.#listeners) listener();
  }

  destroy(): void {
    this.socket.destroy();
  }
}

/**
 * A fake server on a socket path that speaks the protocol with the given major version: it sends
 * its hello, answers `ping` and, on a different major, sends `bye` with `incompatible`.
 */
export async function listenFakeServer(
  path: string,
  protocol: number,
  version: string | (() => string) = "9.9.9",
  /** The result of a method, or its error when it has a `code`. */
  answer: (
    method: string,
  ) => Record<string, unknown> | Promise<Record<string, unknown>> = () => ({}),
  features: string[] = [],
): Promise<Server> {
  const server = createServer(fakeServer(protocol, version, answer, features));
  await new Promise<void>((resolve) => server.listen(path, resolve));
  return server;
}

export function fakeServer(
  protocol: number,
  version: string | (() => string),
  answer: (method: string) => Record<string, unknown> | Promise<Record<string, unknown>>,
  features: string[] = [],
) {
  return (socket: Socket) => {
    socket.on("error", () => {});
    const app = { name: "fake", version: typeof version === "string" ? version : version() };
    const hello: Hello = { type: "hello", protocol, features, app };
    socket.write(concatBytes(preamble, encodeMessage(hello)));
    const reader = new MessageReader();
    socket.on("data", (chunk: Buffer) => {
      reader.push(chunk);
      for (let result = reader.next(); result; result = reader.next()) {
        if (result.kind !== "message") return socket.destroy();
        const message = result.message;
        if (message.type === "hello" && message.protocol !== protocol) {
          socket.end(encodeMessage({ type: "bye", reason: "incompatible", message: "No" }));
          return;
        }
        if (message.type === "hello") reader.helloAccepted();
        if (message.type === "request") {
          const { id } = message;
          void Promise.resolve(answer(message.method)).then((result) =>
            socket.write(
              encodeMessage(
                "code" in result
                  ? { type: "reply", id, error: result as unknown as ReplyError }
                  : { type: "reply", id, result },
              ),
            ),
          );
        }
      }
    });
  };
}

export function concatBytes(...parts: Uint8Array[]): Buffer {
  return Buffer.concat(parts);
}

export interface ProtocolClient {
  client: ClientConnection;
  socket: Socket;
  events: KnownEvent[];
  waitForEvent(match: (event: KnownEvent) => boolean, timeoutMs?: number): Promise<KnownEvent>;
  /** Waits until `check` returns a defined value, checking on each event and connection end. */
  waitForChange<T>(
    check: () => T | undefined,
    timeoutMs?: number,
    describe?: () => string,
  ): Promise<T>;
  close(): void;
}

async function describeClosure(server: ServerProcess | undefined, error: unknown): Promise<never> {
  if (!server || !(error instanceof Error)) throw error;
  if (
    error instanceof CallError &&
    (error.failure.kind !== "ended" || error.failure.end.kind !== "closed")
  )
    throw error;
  const { child } = server;
  let timer: NodeJS.Timeout | undefined;
  const exit = await Promise.race([
    server.exited,
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), shutdownGraceMs);
    }),
  ]).finally(() => clearTimeout(timer));
  const status = !exit
    ? "still running"
    : exit.signal
      ? "signal " + exit.signal
      : "exit code " + exit.code;
  if (!error.message.includes("\nServer process "))
    error.message +=
      "\nServer process " + child.pid + " (" + status + ")\n" + server.stderr().slice(-4096);
  throw error;
}

/** Connects the package's client connection to a socket and waits for the server's hello. */
export async function connectProtocolClient(
  path: string,
  browserRead?: ClientOptions["browserRead"],
  browserAct?: ClientOptions["browserAct"],
  visualCheck?: ClientOptions["visualCheck"],
  without?: string,
): Promise<ProtocolClient> {
  const server = servers.get(socketPathFor(dirname(path)));
  const socket = await connectClient(path);
  socket.on("error", () => {});
  const events: KnownEvent[] = [];
  const listeners = new Set<() => void>();
  const client = new ClientConnection({
    browserRead,
    browserAct,
    visualCheck,
    app: { name: "test-client", version: "1.0.0" },
    write: (bytes) => {
      if (!socket.destroyed) socket.write(bytes);
    },
    close: () => socket.end(),
    unsentBytes: () => socket.writableLength,
    onEvent: (event) => {
      events.push(event);
      for (const listener of listeners) listener();
    },
    onEnd: () => {
      for (const listener of listeners) listener();
    },
  });
  socket.on("data", (chunk: Buffer) => client.receive(chunk));
  socket.once("close", () => client.streamClosed());
  socket.on("drain", () => client.drained());
  client.hello.features.push(sessionMoveFeature);
  if (without) client.hello.features = client.hello.features.filter((name) => name !== without);
  client.open();
  await client.ready.catch((error: unknown) => describeClosure(server, error));
  if (server) {
    const call = client.call.bind(client);
    client.call = <M extends MethodName>(method: M, params?: Params<M>, options?: CallOptions) =>
      call(method, params, options).catch((error: unknown) => {
        if (!(error instanceof CallError) || options?.signal?.reason === error) throw error;
        return describeClosure(server, error);
      });
  }
  const waitForChange = <T>(
    check: () => T | undefined,
    timeoutMs = 5000,
    describe?: () => string,
  ): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const run = () => {
        const value = check();
        if (value !== undefined) finish(value);
        else if (client.end) finish(undefined, new Error("The connection ended before the event"));
      };
      const finish = (value?: T, error?: Error) => {
        clearTimeout(timer);
        listeners.delete(run);
        if (error) reject(error);
        else resolve(value as T);
      };
      const timer = setTimeout(
        () =>
          finish(undefined, new Error(describe ? describe() : "Timed out waiting for an event")),
        timeoutMs,
      );
      listeners.add(run);
      run();
    }).catch((error: unknown) => {
      if (client.end?.kind === "closed") return describeClosure(server, error);
      throw error;
    });
  return {
    client,
    socket,
    events,
    waitForEvent(match, timeoutMs = 5000) {
      return waitForChange(() => events.find(match), timeoutMs);
    },
    waitForChange,
    close: () => {
      client.close();
      socket.destroy();
    },
  };
}

/** The resident memory of a process, read from `/proc/<pid>/status`, in bytes. */
export function residentBytes(pid: number): number {
  const match = /^VmRSS:\s+(\d+) kB/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"));
  if (!match) throw new Error(`No VmRSS for process ${pid}`);
  return Number(match[1]) * 1024;
}

export function callFailure(error: unknown) {
  if (!(error instanceof CallError) || error.failure.kind !== "error") throw error;
  return error.failure;
}
