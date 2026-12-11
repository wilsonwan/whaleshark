import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ClientConnection } from "@whaleshark/protocol";
import { vi } from "vite-plus/test";
import type { ServerConnection } from "../server-connection";
import type { ConnectionState } from "../server-state";
import type { MachineEntry } from "./entry";
import type { Spawn } from "./run-limited";

/** The server's source in this checkout, which the tests run as the machine's server. */
export const serverMain = fileURLToPath(new URL("../../../server/src/main.ts", import.meta.url));
export const serverTestEntry = fileURLToPath(
  new URL("../../../server/src/test-entry.ts", import.meta.url),
);

export const entry: MachineEntry = {
  id: "0123456789ab",
  name: "Build box",
  host: "build.example.test",
  connectAtStart: true,
};

/** A short temporary folder: socket and control paths have to stay short. */
export async function temporaryFolder(): Promise<{ path: string; remove: () => Promise<void> }> {
  const path = await mkdtemp(join(tmpdir(), "ws-"));
  return { path, remove: () => rm(path, { recursive: true, force: true }) };
}

/** A process a test watches, standing in for `ssh`. Everything on it is synchronous. */
export class FakeChild extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly written: Buffer[] = [];
  readonly stdin = Object.assign(new EventEmitter(), {
    destroyed: false,
    write: (bytes: Uint8Array) => {
      this.written.push(Buffer.from(bytes));
      return true;
    },
  });
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly signals: NodeJS.Signals[] = [];
  /** Signals that end it, the way the real `ssh` ends on SIGTERM. */
  endsOn: NodeJS.Signals[] = ["SIGTERM", "SIGKILL"];

  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    this.signals.push(signal);
    if (this.endsOn.includes(signal) && this.exitCode === null && this.signalCode === null) {
      this.end(null, signal);
    }
    return true;
  }

  out(...chunks: (string | Uint8Array)[]): void {
    for (const chunk of chunks) this.stdout.emit("data", Buffer.from(chunk));
  }

  err(text: string): void {
    this.stderr.emit("data", Buffer.from(text));
  }

  /** The process ends, and its output is complete. */
  end(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.exitCode = code;
    this.signalCode = signal;
    this.emit("exit", code, signal);
    this.emit("close", code, signal);
  }
}

export interface Spawned {
  command: string;
  args: string[];
  options: Parameters<Spawn>[2];
  child: FakeChild;
}

/** A `spawn` that starts no process and hands out `FakeChild`ren. */
export function fakeSpawn(): { spawn: Spawn; spawned: Spawned[] } {
  const spawned: Spawned[] = [];
  const fake = vi.fn((command: string, args: string[], options: Spawned["options"]) => {
    const child = new FakeChild();
    spawned.push({ command, args, options, child });
    return child as unknown as ChildProcess;
  });
  return { spawn: fake as unknown as Spawn, spawned };
}

export interface ServerProcess {
  /** Stops it with SIGTERM and waits for it to be gone. */
  stop(): Promise<void>;
  child: ChildProcess;
}

/** Starts the checkout's server with the fake agents on a data folder, with a temporary home. */
export async function startServer(
  dataDir: string,
  home: string,
  extraEnv: NodeJS.ProcessEnv = {},
): Promise<ServerProcess> {
  const child = spawn(
    process.execPath,
    ["--disable-sigusr1", serverTestEntry, "sessions", "run", "--data-dir", dataDir],
    {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        XDG_CONFIG_HOME: join(home, ".config"),
        ...extraEnv,
      },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  let log = "";
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  await new Promise<void>((resolve, reject) => {
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      log += chunk;
      if (/^Listening on /m.test(log)) resolve();
    });
    child.once("exit", () => reject(new Error(`The server exited before it listened:\n${log}`)));
  });
  return {
    child,
    async stop() {
      child.kill("SIGTERM");
      await exited;
    },
  };
}

const realSetTimeout = globalThis.setTimeout;

/** Resolves when the check holds, polling in real time; rejects after `timeoutMs`. */
export async function until(check: () => boolean, what: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => realSetTimeout(resolve, 2));
  }
}

/** Whether a process with this id is still there. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A real `spawn` that keeps each process it starts, so that a test ends only its own. */
export function trackedSpawn() {
  const children: ChildProcess[] = [];
  const tracked = (command: string, args: string[], options: SpawnOptions) => {
    const child = spawn(command, args, options);
    children.push(child);
    return child;
  };
  return {
    spawn: tracked as unknown as Spawn,
    childOf: (pid: number) => children.find((child) => child.pid === pid)!,
    killAll: () => {
      for (const child of children.splice(0)) child.kill("SIGKILL");
    },
  };
}

/** The processes whose command line or environment holds the text. */
export function processesWith(text: string): number[] {
  const found: number[] = [];
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name) || Number(name) === process.pid) continue;
    try {
      const line = readFileSync(`/proc/${name}/cmdline`, "utf8");
      const environ = readFileSync(`/proc/${name}/environ`, "utf8");
      if (line.includes(text) || environ.includes(text)) found.push(Number(name));
    } catch {
      // Gone, or not ours to read.
    }
  }
  return found;
}

/** Resolves when the connection is in a state the check accepts. */
export function untilState(
  connection: ServerConnection,
  check: (state: ConnectionState) => boolean,
  what: string,
  timeoutMs = 30_000,
): Promise<ConnectionState> {
  return new Promise((resolve, reject) => {
    if (check(connection.state)) return resolve(connection.state);
    const timer = realSetTimeout(() => {
      off();
      reject(
        new Error(
          `Timed out waiting for ${what}; the state is ${JSON.stringify(connection.state)}`,
        ),
      );
    }, timeoutMs);
    const off = connection.onStateChange((state) => {
      if (!check(state)) return;
      clearTimeout(timer);
      off();
      resolve(state);
    });
  });
}

/** A client of the server's socket, for making things happen on the server. */
export async function directClient(dataDir: string) {
  const socket = connect(join(dataDir, "server.sock"));
  const events: { name: string; data: unknown }[] = [];
  const client = new ClientConnection({
    app: { name: "test", version: "0.0.0" },
    write: (bytes) => {
      if (!socket.destroyed) socket.write(bytes);
    },
    close: () => socket.end(),
    onEvent: (event) => events.push({ name: event.name, data: event.data }),
  });
  socket.on("data", (chunk: Buffer) => client.receive(chunk));
  socket.once("close", () => client.streamClosed());
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  client.open();
  await client.ready;
  return {
    client,
    events,
    close() {
      client.close();
      socket.destroy();
    },
  };
}
