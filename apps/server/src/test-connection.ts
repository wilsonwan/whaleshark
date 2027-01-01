import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  encodeMessage,
  MessageReader,
  preamble,
  type Message,
  type Reply,
} from "@whaleshark/protocol";
import { ServerConnection, type Clock } from "./connection.ts";
import { Directory } from "./directory.ts";
import type { FolderReader } from "./folders.ts";
import { roomy } from "./devices/test-platform.ts";
import { fakeDictation } from "./dictation/test-dictation.ts";
import { createHandlers, type HandlerOptions, type Handlers } from "./methods.ts";
import { migrations } from "./migrations.ts";
import type { AgentAdapter } from "./adapter.ts";
import { serverEnvironmentReader } from "./agent-environment.ts";
import { maxProjects } from "./projects.ts";
import { directoryMissing } from "./project-relocation.ts";
import { checkCacheMs } from "./agent-checks.ts";
import { idleCloseMs, maxSessions } from "./sessions.ts";
import { MemoryProcesses } from "./test-sessions.ts";
import { clientHello } from "./test-support.ts";
import { Machine } from "./machine.ts";
import type { ToolCallsOptions } from "./tools/calls.ts";
import { firstTools } from "./tools/first-tools.ts";

let migrated: Uint8Array | undefined;

function migratedImage(): Uint8Array {
  const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
  for (const migration of migrations) migration.run(db);
  const image = db.serialize();
  db.close();
  return image;
}

/**
 * A database in memory, brought to the real migrations' version. The migrations run once in each
 * test file, and each database is a copy with a server id of its own.
 */
export function memoryDatabase(): DatabaseSync {
  migrated ??= migratedImage();
  const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
  db.deserialize(migrated);
  db.prepare("UPDATE server SET id = ?").run(randomUUID());
  return db;
}

const testSearch: NonNullable<HandlerOptions["search"]> = {
  find: () => Promise.reject(new Error("These tests search no conversations")),
  refresh: () => {},
  close: () => Promise.resolve(),
};

export interface HandlerSetupOptions {
  forwardSocket?: HandlerOptions["forwardSocket"];
  grant?: import("./tools/endpoint.ts").SessionTools["grant"];
  onStop?: (close: () => Promise<void>) => void;
  /** Told the first catalogue served, which is the one of the sessions. */
  onTools?: (options: Omit<ToolCallsOptions, "log">) => void;
  directory?: Directory;
  db?: DatabaseSync;
  reader?: FolderReader;
  virtualFolders?: readonly string[];
  clock?: Clock;
  home?: string;
  dataDir?: string;
  maxProjects?: number;
  adapters?: readonly AgentAdapter[];
  log?: (line: string) => void;
  fail?: (error: unknown) => void;
  maxSessions?: number;
  maxQueued?: number;
  gatherMs?: number;
  sessionClock?: HandlerOptions["sessionClock"];
  guestLauncher?: HandlerOptions["guestLauncher"];
  guestsOutside?: HandlerOptions["guestsOutside"];
  environment?: HandlerOptions["environment"];
  environmentSystem?: HandlerOptions["environmentSystem"];
  releaseSource?: HandlerOptions["releaseSource"];
  gitHubTool?: HandlerOptions["gitHubTool"];
  presenceFiles?: HandlerOptions["presenceFiles"];
  devices?: HandlerOptions["devices"];
  phones?: HandlerOptions["phones"];
  movePacking?: HandlerOptions["movePacking"];
  linkedWork?: HandlerOptions["linkedWork"];
  runGit?: HandlerOptions["runGit"];
  library?: HandlerOptions["library"];
}

/**
 * The real handlers on a database in memory, with no socket. The home and data folders are
 * made-up paths unless the test gives its own, so nothing reads the real home folder.
 */
export function setupHandlers(options: HandlerSetupOptions = {}): Handlers {
  let served = false;
  return createHandlers(
    {
      directory: options.directory ?? new Directory(),
      db: options.db ?? memoryDatabase(),
      dataDir: options.dataDir ?? "/nonexistent/home/.whaleshark",
      home: options.home ?? "/nonexistent/home",
      uid: process.getuid?.() ?? 0,
      log: options.log ?? (() => {}),
      onStop: options.onStop ?? (() => {}),
      processes: new MemoryProcesses(),
      tools: {
        url: "http://127.0.0.1:1/mcp",
        containsToken: () => false,
        serve: (tools) => {
          if (!served) options.onTools?.(tools);
          served = true;
          return {
            grant:
              options.grant ??
              (() => {
                throw new Error("The handlers without a socket serve no tools");
              }),
            turnEnded: () => {},
          };
        },
      },
      fail:
        options.fail ??
        ((error) => {
          throw error;
        }),
      machine: new Machine({
        directory: new Directory(),
        readHostName: () => "test",
        log: () => {},
      }),
    },
    {
      forwardSocket: options.forwardSocket,
      webhookLocalPort: 0,
      ...(options.guestLauncher && { guestLauncher: options.guestLauncher }),
      ...(options.guestsOutside && { guestsOutside: options.guestsOutside }),
      maxProjects: options.maxProjects ?? maxProjects,
      maxSessions: options.maxSessions ?? maxSessions,
      maxQueued: options.maxQueued,
      gatherMs: options.gatherMs,
      devices: options.devices,
      phones: options.phones,
      ...(options.movePacking && { movePacking: options.movePacking }),
      ...(options.linkedWork && { linkedWork: options.linkedWork }),
      ...(options.runGit && { runGit: options.runGit }),
      ...(options.library && { library: options.library }),
      memory: roomy().memory,
      idleCloseMs,
      checkCacheMs,
      adapters: options.adapters ?? [],
      environment: options.environment ?? serverEnvironmentReader,
      environmentSystem: options.environmentSystem,
      releaseSource: options.releaseSource ?? (async () => Response.error()),
      gitHubTool: options.gitHubTool,
      dictation: fakeDictation,
      search: testSearch,
      tools: firstTools(),
      ...(options.reader ? { reader: options.reader } : {}),
      ...(options.virtualFolders && {
        sessionFolderMissing: (path: string) =>
          !options.virtualFolders?.includes(path) && directoryMissing(path),
      }),
      ...(options.clock ? { clock: options.clock } : {}),
      ...(options.sessionClock ? { sessionClock: options.sessionClock } : {}),
      ...(options.presenceFiles ? { presenceFiles: options.presenceFiles } : {}),
    },
  );
}

/** A clock whose time moves only when a test moves it. */
export class FakeClock implements Clock {
  now = 0;
  #timers = new Map<number, { at: number; callback: () => void }>();
  #nextId = 1;

  setTimeout(callback: () => void, ms: number): unknown {
    const id = this.#nextId++;
    this.#timers.set(id, { at: this.now + ms, callback });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.#timers.delete(handle as number);
  }

  advance(ms: number): void {
    this.now += ms;
    for (const [id, timer] of this.#timers) {
      if (timer.at <= this.now) {
        this.#timers.delete(id);
        timer.callback();
      }
    }
  }

  get pending(): number {
    return this.#timers.size;
  }
}

export interface ConnectionSetupOptions {
  canReadFiles?: (session: string) => boolean;
  onMessage?: (message: Message) => void;
  escalate?: (error: unknown) => void;
  failWrites?: () => boolean;
  /** The directory the handlers serve. A new one unless the test gives its own. */
  directory?: Directory;
  /** The unsent output the connection sees after each write. None unless the test says. */
  unsentBytes?: () => number;
  /** The handlers. The real ones on the directory, with no socket, unless the test gives its own. */
  handlers?: Handlers;
  /** The clock. A new fake one unless the test gives its own. */
  clock?: FakeClock;
}

/**
 * A server connection with no socket: it records the messages it sends, its log lines and how it
 * closed. Its handlers are the real ones, on the given directory.
 */
export function setupConnection(options: ConnectionSetupOptions = {}) {
  const clock = options.clock ?? new FakeClock();
  const data: { transfer: number; bytes: Uint8Array; after: number }[] = [];
  const sent: Message[] = [];
  const awaited = new Map<number, (reply: Reply) => void>();
  const reader = new MessageReader({
    onData: (transfer, bytes) => data.push({ transfer, bytes, after: sent.length }),
  });
  reader.helloAccepted();
  const logs: string[] = [];
  let closes = 0;
  let destroys = 0;
  const directory = options.directory ?? new Directory();
  const connection = new ServerConnection({
    canReadFiles: options.canReadFiles,
    app: { name: "whaleshark-server", version: "1.2.3" },
    clock,
    log: (line) => logs.push(line),
    handlers: options.handlers ?? setupHandlers({ directory }),
    ...(options.escalate && { escalate: options.escalate }),
    io: {
      write(bytes) {
        if (options.failWrites?.()) throw new Error("The socket failed");
        reader.push(bytes);
        for (let result = reader.next(); result; result = reader.next()) {
          if (result.kind !== "message") throw new Error(result.kind);
          sent.push(result.message);
          options.onMessage?.(result.message);
          if (result.message.type === "reply") awaited.get(result.message.id)?.(result.message);
        }
      },
      unsentBytes: () => options.unsentBytes?.() ?? 0,
      close: () => closes++,
      destroy: () => destroys++,
    },
  });
  connection.open();
  return {
    clock,
    connection,
    directory,
    sent,
    data,
    logs,
    closes: () => closes,
    destroys: () => destroys,
    hello: (features: string[] = []) =>
      connection.receive(Buffer.concat([preamble, encodeMessage({ ...clientHello(), features })])),
    request: (id: number, method: string, params?: unknown) =>
      connection.receive(encodeMessage({ type: "request", id, method, params })),
    reply: (id: number) =>
      new Promise<Reply>((resolve) => {
        const reply = sent.find((message) => message.type === "reply" && message.id === id);
        if (reply?.type === "reply") resolve(reply);
        else awaited.set(id, resolve);
      }),
  };
}
