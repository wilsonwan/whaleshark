import {
  connectLocalServer,
  endpointPath,
  listenWindows,
  type LocalSystem,
  localSystem,
} from "../../../packages/local-server/src/local-server.ts";
import { sessionMoveFeature } from "@whaleshark/protocol";
import { randomUUID } from "node:crypto";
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
import type { Server, Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve, win32, posix } from "node:path";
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
import { acquireLock } from "./lock.ts";
import { prepareDataDir } from "./data-dir.ts";
import { programs, type Programs } from "./program.ts";
import { startTree, type ProgramTree } from "./program-tree.ts";
import { WindowsChild } from "./windows-child.ts";
import { endProcessesWith, trackProcess } from "./test-processes.ts";
import { noteServer } from "./test-record.ts";

const refusingProgram = `#!/bin/sh
echo "$(basename "$0") is a test fake and does not reach the service manager" >&2
exit 1
`;

let isolated: { root: string; env: Record<string, string> } | undefined;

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

function removeTree(path: string, system = programs): void {
  if (system.windows) {
    rmSync(path, { recursive: true, force: true, maxRetries: 5 });
    return;
  }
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

function onExit(): void {
  cleanIsolation(false);
}

function onTerminate(signal: NodeJS.Signals): void {
  onExit();
  try {
    process.kill(process.pid, signal);
  } catch {
    process.exit(1);
  }
}

export function fakeProgram(folder: string, source: string, args: readonly string[] = []) {
  const script = join(folder, randomUUID() + ".mjs");
  writeFileSync(script, source, { flag: "wx" });
  return { command: process.execPath, args: [script, ...args] };
}

export function testEnvironment(
  root: string,
  system: Programs,
  parent: NodeJS.ProcessEnv,
): Record<string, string> {
  const paths = system.windows ? win32 : posix;
  const home = paths.join(root, "home");
  const bin = paths.join(root, "bin");
  const path = system.variable(parent, "PATH") ?? (system.windows ? "" : "/usr/bin:/bin");
  const env: Record<string, string> = {
    PATH: [bin, path].filter(Boolean).join(paths.delimiter),
    HOME: home,
    XDG_CONFIG_HOME: paths.join(root, "config"),
    NODE_COMPILE_CACHE: parent.WHALESHARK_COMPILE_CACHE || paths.join(root, "compile-cache"),
  };
  if (parent.WHALESHARK_CHILD_COVERAGE) env.NODE_V8_COVERAGE = parent.WHALESHARK_CHILD_COVERAGE;
  if (system.windows) {
    for (const key of ["SystemRoot", "SystemDrive", "ComSpec", "PATHEXT", "WINDIR"]) {
      const value = system.variable(parent, key);
      if (value !== undefined) env[key] = value;
    }
    const drive = win32.parse(home).root.slice(0, -1);
    Object.assign(env, {
      USERPROFILE: home,
      HOMEDRIVE: drive,
      HOMEPATH: home.slice(drive.length),
      APPDATA: win32.join(home, "AppData", "Roaming"),
      LOCALAPPDATA: win32.join(home, "AppData", "Local"),
      TEMP: root,
      TMP: root,
    });
  }
  return env;
}

function createIsolation(system: Programs, parent: NodeJS.ProcessEnv) {
  const root = mkdtempSync(join(tmpdir(), "ws-env-"));
  try {
    const env = testEnvironment(root, system, parent);
    const bin = join(root, "bin");
    mkdirSync(bin);
    for (const name of ["systemctl", "loginctl", "launchctl"]) {
      if (system.windows) writeFileSync(join(bin, name + ".cmd"), "@exit /b 1\r\n");
      else writeFileSync(join(bin, name), refusingProgram, { mode: 0o755 });
    }
    if (system.windows) {
      mkdirSync(env.APPDATA!, { recursive: true });
      mkdirSync(env.LOCALAPPDATA!, { recursive: true });
    } else mkdirSync(env.HOME!, { mode: 0o700 });
    if (!parent.WHALESHARK_COMPILE_CACHE) mkdirSync(env.NODE_COMPILE_CACHE!);
    return { root, env };
  } catch (error) {
    removeTree(root, system);
    throw error;
  }
}

export function isolatedEnvironment(): Record<string, string> {
  if (!isolated) {
    isolated = createIsolation(programs, process.env);
    process.once("exit", onExit);
    process.once("SIGTERM", onTerminate);
    process.once("SIGINT", onTerminate);
  }
  return { ...isolated.env };
}

/** Removes the temporary folder behind `isolatedEnvironment`. Call it after a file's tests. */
export function removeIsolatedEnvironment(): void {
  cleanIsolation(programs.windows);
}

function cleanIsolation(waitForClose: boolean): void {
  if (!isolated) return;
  process.off("exit", onExit);
  process.off("SIGTERM", onTerminate);
  process.off("SIGINT", onTerminate);
  const { root } = isolated;
  isolated = undefined;
  const children = new Set([...started, ...stopping.keys()]);
  if (!waitForClose || children.size === 0) {
    for (const child of children) forceStop(child);
    return removeTree(root);
  }
  function finish() {
    process.off("exit", finish);
    removeTree(root);
  }
  process.once("exit", finish);
  for (const child of children) {
    child.once("close", () => {
      children.delete(child);
      if (children.size === 0) finish();
    });
    forceStop(child);
  }
}

type TestChild = ProgramTree["child"] & Pick<ChildProcess, "kill">;

export interface ServerProcess {
  child: TestChild;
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
const started = new Set<TestChild>();
const stopping = new Map<TestChild, Promise<void>>();
const shutdownGraceMs = 4000;

export function isStopping(child: TestChild): boolean {
  return stopping.has(child);
}

function forceStop(child: TestChild): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (child instanceof WindowsChild || programs.windows) child.kill("SIGKILL");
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
  system = programs,
): ServerProcess {
  const args = options.measureMemory
    ? ["--expose-gc", "--import", new URL("./test-memory.ts", import.meta.url).href, ...nodeArgs]
    : nodeArgs;
  const env = system.environment(isolatedEnvironment(), options.env ?? {});
  const { cwd } = options;
  const stdio = ["ignore", "pipe", "pipe"] as const;
  let child: TestChild;
  if (system.windows && !options.measureMemory) {
    const tree = startTree(
      system,
      { command: process.execPath, args, options: { windowsHide: true } },
      { cwd, env, stdio: [...stdio] },
      { onExit: "force" },
    );
    if (!(tree.child instanceof WindowsChild)) throw new Error("Expected a Windows job");
    child = Object.assign(tree.child, {
      kill() {
        tree.force();
        return true;
      },
    });
  } else {
    child = spawn(process.execPath, args, {
      cwd,
      detached: !system.windows,
      env,
      stdio: options.measureMemory ? [...stdio, "ipc"] : [...stdio],
    });
  }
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
      if (!system.windows && child.pid !== undefined) killProcessGroup(child.pid);
    });
    child.once("close", (code: number | null, signal: NodeJS.Signals | null) => {
      closed = true;
      started.delete(child);
      resolve({ code, signal });
      for (const listener of listeners) listener();
    });
  });
  trackProcess({
    pid: child.pid,
    values: [cwd, ...args, ...Object.values(env)],
    closed: exited,
    stop: () => forceStop(child),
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

function dataFolder(path: string, system: LocalSystem) {
  return (system.platform === "win32" ? win32 : posix).dirname(path);
}

/** A connected client. Rejects when the connection fails. */
export function connectClient(
  path: string,
  system = localSystem(process.platform),
): Promise<Socket> {
  return connectLocalServer(dataFolder(path, system), system);
}

async function privateDataFolder(path: string) {
  return (await prepareDataDir(path)).path;
}

/** A temporary folder with a short path, so socket paths stay within Linux's limit. */
export async function temporaryFolder(
  platform = process.platform,
  prepare = privateDataFolder,
): Promise<{ path: string; remove: () => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "ws-"));
  const discard = () => rm(root, { recursive: true, force: true, maxRetries: 5 });
  let path = root;
  try {
    if (platform === "win32") path = await prepare(join(root, "d"));
  } catch (error) {
    await discard();
    throw error;
  }
  return {
    path,
    async remove() {
      await Promise.all(stopping.values());
      await endProcessesWith(path, platform);
      await discard();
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
  system = localSystem(process.platform),
  privateFolder = privateDataFolder,
): Promise<Server> {
  const folder = dataFolder(path, system);
  const accept = fakeServer(protocol, version, answer, features);
  if (system.platform !== "win32")
    return system.listen(endpointPath(folder, system.platform), accept);

  const real = await privateFolder(folder);
  const lock = await acquireLock(undefined, real, system);
  const release = lock.close.bind(lock);
  let drained = Promise.resolve();
  async function unlock() {
    await drained;
    await new Promise<void>((resolve) => release(() => resolve()));
  }
  try {
    const listener = await listenWindows(
      real,
      {
        ...system,
        async listen(pipe, authenticate) {
          const server = await system.listen(pipe, authenticate);
          drained = new Promise<void>((resolve) => server.once("close", resolve));
          return server;
        },
      },
      accept,
    );
    let closing: Promise<void> | undefined;
    async function close() {
      try {
        listener.close();
      } finally {
        await unlock();
      }
    }
    lock.close = (done) => {
      closing ??= close();
      void closing.then(
        () => done?.(),
        (reason: unknown) => {
          const error = reason instanceof Error ? reason : new Error(String(reason));
          if (done) done(error);
          else lock.emit("error", error);
        },
      );
      return lock;
    };
    return lock;
  } catch (error) {
    await unlock();
    throw error;
  }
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
