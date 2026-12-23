import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import type { Server, Socket } from "node:net";
import { join } from "node:path";
import { minSecretLength, type McpServer } from "@whaleshark/protocol";
import type { AgentEnvironment } from "../agent-environment.ts";
import type { AgentProcessRecorder } from "../agent-records.ts";
import { osReason } from "../exit.ts";
import { GivenSecrets } from "../given-secrets.ts";
import { commandEnvironment, startCommand } from "../mcp/command.ts";
import type { Resolve } from "../mcp/http.ts";
import type { McpList } from "../mcp/list.ts";
import { listen, socketIdentity } from "../socket.ts";
import type { SessionClock } from "../timeline.ts";
import { HttpSlots } from "../tools/http-transport.ts";
import { maxPayload, RelayBudget } from "../tools/relay-buffers.ts";
import { RelayLink } from "../tools/relay-link.ts";
import { relayedHttp } from "../tools/relayed-http.ts";
import { LineReader, maxRequestBytes, readRequest, type McpRequest } from "./mcp-requests.ts";
import { McpSession, type Outcome } from "./mcp-session.ts";
import type { McpShares } from "./mcp-shares.ts";
import { hubSocketName, memberIn } from "./program.ts";

export const maxCalls = 8;
export const maxSessions = 16;
export const maxPrograms = 8;
export const maxAllPrograms = 32;
export const maxWaitingBytes = 8 * 1024 * 1024;
export const sessionIdleMs = 30 * 60_000;
/** How long a computer may leave an answer lying before its connection ends. */
export const stalledMs = 60_000;
const greetingMs = 5000;
const maxGreetingBytes = 64;

export interface CounterOptions {
  dataDir: string;
  log: (line: string) => void;
  clock: SessionClock;
  list: McpList;
  shares: McpShares;
  /** The computer whose line in `authorized_keys` this is, while it may use the hub. */
  computerOf: (line: string) => string | undefined;
  used: () => void;
  environment: () => Promise<AgentEnvironment>;
  processes: AgentProcessRecorder;
  /** The address of this server's own tools, which no MCP server may have. */
  listener: string;
  resolve?: Resolve;
}

type Asked = Extract<McpRequest, { server: string }>;
type Reply =
  | { is: "servers"; servers: Pick<McpServer, "id" | "name" | "status">[] }
  | { is: "tools" | "result"; id: number; result: Record<string, unknown> }
  | { is: "failed"; id: number; message: string };

const notAvailable = "This MCP server is not available to this computer.";

/** Where the computers that joined ask for the MCP servers of the hub. It is a socket of its own. */
export class McpCounter {
  readonly #options: CounterOptions;
  readonly #path: string;
  readonly #customers = new Map<string, Customer>();
  /** Connections that did not say yet whose they are. */
  readonly #nameless = new Set<Socket>();
  readonly #shared: Shared;
  #changing: Promise<unknown> = Promise.resolve();
  #server: Server | undefined;
  #isOpen = false;

  constructor(options: CounterOptions) {
    this.#options = options;
    this.#path = join(options.dataDir, hubSocketName);
    this.#shared = {
      ...options,
      budget: new RelayBudget(),
      slots: new HttpSlots(),
      folder: join(options.dataDir, "hub-mcp"),
      programs: 0,
    };
    options.list.follow((credential) => this.changed(credential));
  }

  open(isOpen: boolean): Promise<void> {
    const changed = this.#changing.then(async () => {
      if (isOpen === (this.#server !== undefined)) return;
      if (isOpen) {
        if (socketIdentity(this.#path)) rmSync(this.#path);
        rmSync(this.#shared.folder, { recursive: true, force: true });
        this.#server = (await listen(this.#path, (socket) => this.#accept(socket))).server;
        return;
      }
      this.#server?.close();
      this.#server = undefined;
    });
    this.#isOpen = isOpen;
    if (!isOpen) {
      for (const socket of this.#nameless) socket.destroy();
      for (const customer of this.#customers.values()) customer.end();
    }
    this.#changing = changed.catch((error: unknown) =>
      this.#options.log(`The MCP servers of the hub are not offered: ${osReason(error)}`),
    );
    return this.#changing as Promise<void>;
  }

  async stop(): Promise<void> {
    await this.open(false);
    await Promise.all([...this.#customers.values()].map((customer) => customer.ended));
  }

  /** Ends the connection and every call of a computer. */
  remove(computer: string): void {
    this.#customers.get(computer)?.end();
  }

  /** Call it when the servers, or who may use them, changed. */
  changed(credential?: string): void {
    for (const customer of this.#customers.values()) customer.changed(credential);
  }

  #accept(socket: Socket): void {
    const { clock, computerOf, log } = this.#options;
    socket.on("error", () => {});
    if (!this.#isOpen) return void socket.destroy();
    this.#nameless.add(socket);
    const reader = new LineReader(maxGreetingBytes);
    const late = clock.setTimeout(() => socket.destroy(), greetingMs);
    socket.once("close", () => {
      clock.clearTimeout(late);
      this.#nameless.delete(socket);
    });
    const greet = (chunk: Buffer) => {
      if (socket.destroyed) return;
      const end = chunk.indexOf(0x0a);
      const lines = reader.push(end < 0 ? chunk : chunk.subarray(0, end + 1));
      if (lines === undefined) return void socket.destroy();
      if (!lines[0]) return;
      socket.off("data", greet);
      clock.clearTimeout(late);
      const line = memberIn(lines[0].toString("latin1"));
      const computer = line === undefined ? undefined : computerOf(line);
      if (line === undefined || computer === undefined) return void socket.destroy();
      this.#nameless.delete(socket);
      const earlier = this.#customers.get(computer);
      earlier?.end();
      const customer = new Customer(socket, computer, line, this.#shared, earlier?.ended);
      this.#customers.set(computer, customer);
      log(`The computer ${computer} connected to the MCP servers of the hub`);
      void customer.ended.then(() => {
        if (this.#customers.get(computer) === customer) this.#customers.delete(computer);
      });
      customer.receive(chunk.subarray(end + 1));
    };
    socket.on("data", greet);
  }
}

type Shared = CounterOptions & {
  budget: RelayBudget;
  slots: HttpSlots;
  folder: string;
  programs: number;
};

interface Open {
  server: string;
  number: number;
  transport: McpServer["transport"];
  session: McpSession;
  running: number;
  usedAt: number;
  close: () => void;
}

/** One computer at the hub, with its limits. */
class Customer {
  readonly ended: Promise<void>;
  readonly #socket: Socket;
  readonly #computer: string;
  readonly #line: string;
  readonly #shared: Shared;
  readonly #budget: RelayBudget;
  readonly #reader = new LineReader(maxRequestBytes);
  readonly #running = new Map<number, AbortController>();
  readonly #open = new Map<string, Open>();
  /** Each link to a program, with a promise that the program ended. */
  readonly #programs = new Map<RelayLink, Promise<void>>();
  readonly #before: Promise<void>;
  /** Aborts what still says goodbye to a server when the connection of the computer ended. */
  readonly #gone = new AbortController();
  #finish!: () => void;
  #isEnded = false;
  #told = "";
  #idle: unknown;

  constructor(
    socket: Socket,
    computer: string,
    line: string,
    shared: Shared,
    before: Promise<void> = Promise.resolve(),
  ) {
    this.#socket = socket;
    this.#computer = computer;
    this.#line = line;
    this.#shared = shared;
    this.#before = before;
    this.#budget = new RelayBudget(maxWaitingBytes, shared.budget);
    this.ended = new Promise((resolve) => (this.#finish = resolve));
    socket.on("data", (chunk: Buffer) => this.receive(chunk));
    socket.on("drain", () => socket.resume());
    socket.once("end", () => this.end());
    socket.once("close", () => {
      this.end();
      this.#gone.abort();
    });
    this.changed();
    this.#watchIdle();
  }

  receive(chunk: Buffer): void {
    if (this.#isEnded || !chunk.length) return;
    const lines = this.#reader.push(chunk);
    if (!lines) return this.#refuse("a request over the limit");
    for (const line of lines) {
      if (this.#isEnded) return;
      const request = readRequest(line);
      if (!request) return this.#refuse("something that is not a request");
      this.#take(request);
    }
  }

  end(): void {
    if (this.#isEnded) return;
    this.#isEnded = true;
    this.#shared.clock.clearTimeout(this.#idle);
    this.#socket.destroy();
    for (const open of this.#open.values()) open.close();
    for (const call of this.#running.values()) call.abort();
    this.#running.clear();
    void Promise.all([this.#before, ...this.#programs.values()]).then(() => this.#finish());
  }

  /** Ends the sessions of servers that changed or may not be used any more, and tells the list. */
  changed(credential?: string): void {
    if (this.#isEnded) return;
    const servers = this.#shared.shares.for(this.#computer);
    for (const open of this.#open.values()) {
      const now = servers.find(({ id }) => id === open.server);
      const same = JSON.stringify(now?.transport) === JSON.stringify(open.transport);
      if (!same || credential === open.server) open.close();
    }
    const list = servers.map(({ id, name, status }) => ({ id, name, status }));
    const text = JSON.stringify(list);
    if (text === this.#told) return;
    this.#told = text;
    void this.#write({ is: "servers", servers: list });
  }

  #refuse(what: string): void {
    this.#shared.log(`Ended the MCP connection of the computer ${this.#computer}: it sent ${what}`);
    this.end();
  }

  #take(request: McpRequest): void {
    if (request.do === "cancel") {
      this.#running.get(request.id)?.abort();
      this.#running.delete(request.id);
      return;
    }
    if (request.do === "end") {
      for (const open of this.#open.values()) if (open.number === request.session) open.close();
      return;
    }
    if (this.#shared.computerOf(this.#line) !== this.#computer) return this.end();
    if (this.#running.has(request.id)) return this.#refuse("the number of a call that still runs");
    if (this.#running.size >= maxCalls) {
      const message = `The hub runs at most ${maxCalls} calls of one computer at once. Try again.`;
      void this.#write({ is: "failed", id: request.id, message });
      return;
    }
    const call = new AbortController();
    this.#running.set(request.id, call);
    this.#answer(request, call.signal).catch((error: unknown) => {
      this.#shared.log(`An MCP call on the hub failed: ${osReason(error)}`);
      void this.#reply(request, call.signal, { failure: "The hub could not make this call." });
    });
  }

  async #answer(request: Asked, signal: AbortSignal): Promise<void> {
    const server = this.#shared.shares.for(this.#computer).find(({ id }) => id === request.server);
    const reply = (outcome: Outcome) => this.#reply(request, signal, outcome);
    if (!server) return reply({ failure: notAvailable });
    const open = this.#session(server, request.session);
    if (typeof open === "string") return reply({ failure: open });
    open.running++;
    try {
      if (request.do === "tools") {
        await reply(await open.session.tools(signal, maxPayload));
        return;
      }
      if (this.#shared.shares.used(server.id, this.#computer)) this.#shared.used();
      await open.session.call(request.tool, request.arguments, signal, reply);
    } finally {
      open.running--;
      open.usedAt = this.#shared.clock.now();
    }
  }

  async #reply(request: Asked, signal: AbortSignal, outcome: Outcome): Promise<void> {
    if (signal.aborted) return;
    const { id } = request;
    this.#running.delete(id);
    await this.#write(
      "failure" in outcome
        ? { is: "failed", id, message: outcome.failure }
        : { is: request.do === "tools" ? "tools" : "result", id, result: outcome.result },
    );
  }

  /** Resolves once the computer took it, or its connection ended. */
  #write(reply: Reply): Promise<void> {
    if (this.#isEnded) return Promise.resolve();
    const { clock } = this.#shared;
    return new Promise((resolve) => {
      const stalled = clock.setTimeout(
        () => this.#refuse("nothing, and took no answer"),
        stalledMs,
      );
      const done = () => {
        clock.clearTimeout(stalled);
        resolve();
      };
      if (!this.#socket.write(`${JSON.stringify(reply)}\n`, done)) this.#socket.pause();
    });
  }

  #session(server: McpServer, number: number): Open | string {
    const key = `${number} ${server.id}`;
    const known = this.#open.get(key);
    if (known && !known.session.link.closed) return known;
    known?.close();
    if (this.#open.size >= maxSessions && !this.#closeOldest())
      return "The hub has too many sessions of this computer open. Try again.";
    const link = this.#link(server);
    if (typeof link === "string") return link;
    const session = new McpSession(link);
    const open: Open = {
      server: server.id,
      number,
      transport: server.transport,
      session,
      running: 0,
      usedAt: this.#shared.clock.now(),
      close: () => {
        if (this.#open.get(key) === open) this.#open.delete(key);
        session.close();
      },
    };
    this.#open.set(key, open);
    return open;
  }

  /** Ends the session that was not used for the longest time, unless all are in use. */
  #closeOldest(kind?: McpServer["transport"]["kind"]): RelayLink | undefined {
    const [oldest] = [...this.#open.values()]
      .filter(({ running, transport }) => !running && (!kind || transport.kind === kind))
      .sort((a, b) => a.usedAt - b.usedAt);
    oldest?.close();
    return oldest?.session.link;
  }

  #link(server: McpServer): RelayLink | string {
    const { list, clock, slots, listener, resolve, log } = this.#shared;
    const { id, name } = server;
    const transport = list.transport(id);
    const credentials = list.values(id);
    if (!transport || !credentials) return `The MCP server ${name} needs a key. Add it on the hub.`;
    if (list.hasShortCredential(id))
      return `The key of the MCP server ${name} needs at least ${minSecretLength} characters.`;
    const reading = new AbortController();
    const options = {
      clock,
      budget: this.#budget,
      name,
      secrets: new GivenSecrets(),
      refused: (limit: string) =>
        log(`Ended a session of the MCP server ${id} on the hub for a computer: ${limit}`),
    };
    if (transport.kind === "command") return this.#program(server, transport, credentials, options);
    const signsIn = transport.auth === "oauth";
    const token = signsIn ? list.oauth.available(id, transport, true) : undefined;
    if (signsIn && !token) return `Sign in to the MCP server ${name} on the hub.`;
    if (slots.full) return "The hub has too many connections to MCP servers. Try again.";
    const link: RelayLink = new RelayLink({
      ...options,
      ended: () => reading.abort(),
      http: relayedHttp({
        list,
        id,
        transport,
        credentials,
        listener: new URL(listener),
        slots,
        resolve,
        route: this.#gone.signal,
        short: () => link.close(),
        status: (code) => log(`The MCP server ${id} on the hub answered with HTTP ${code}`),
      }),
    });
    if (token) link.bearer(token.access);
    return link;
  }

  #program(
    { id, name }: McpServer,
    command: Parameters<typeof commandEnvironment>[1],
    secrets: Record<string, string>,
    options: Omit<ConstructorParameters<typeof RelayLink>[0], "ended" | "http">,
  ): RelayLink | string {
    const shared = this.#shared;
    const isFull = this.#programs.size >= maxPrograms || shared.programs >= maxAllPrograms;
    const leaving = isFull ? this.#closeOldest("command") : undefined;
    if (isFull && !leaving) return "The hub runs too many programs of MCP servers. Try again.";
    let stopped!: () => void;
    const running = new Promise<void>((resolve) => (stopped = resolve));
    shared.programs++;
    let child: ReturnType<typeof startCommand>;
    let folder: string | undefined;
    const link = new RelayLink({
      ...options,
      ended: () => {
        void Promise.resolve(child?.stop()).finally(() => {
          if (folder) rmSync(folder, { recursive: true, force: true });
          shared.programs--;
          this.#programs.delete(link);
          stopped();
        });
      },
    });
    this.#programs.set(link, running);
    const missing = `The MCP server ${name} could not be started on the hub: its program was not found.`;
    const start = async () => {
      if (leaving) await this.#programs.get(leaving);
      const env = commandEnvironment(await shared.environment(), command, secrets);
      if (link.closed) return;
      mkdirSync(shared.folder, { recursive: true, mode: 0o700 });
      folder = mkdtempSync(join(shared.folder, "run-"));
      child = startCommand({
        command,
        env,
        folder,
        server: id,
        session: `of the computer ${this.#computer}`,
        log: shared.log,
        processes: shared.processes,
        output: (chunk) => link.read(chunk),
        ended: (notFound) => link.close(notFound ? missing : undefined),
      });
      if (!child) return link.close(missing);
      link.attach(child.input, Object.values(secrets));
    };
    void start().catch((error: unknown) => {
      shared.log(`Could not start the MCP server ${id} on the hub: ${osReason(error)}`);
      link.close(`The MCP server ${name} could not be started on the hub.`);
    });
    return link;
  }

  #watchIdle(): void {
    const { clock } = this.#shared;
    this.#idle = clock.setTimeout(() => {
      for (const open of this.#open.values())
        if (!open.running && clock.now() - open.usedAt >= sessionIdleMs) open.close();
      this.#watchIdle();
    }, 60_000);
  }
}
