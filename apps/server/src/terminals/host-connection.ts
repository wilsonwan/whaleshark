import { connect, type Socket } from "node:net";
import { connectLocalServer } from "../../../../packages/local-server/src/local-server.ts";
import type { HostEndpoint } from "./host-endpoint.ts";
import { errorCode } from "@whaleshark/protocol";
import { isSystemError } from "../exit.ts";
import { MethodError } from "../method-error.ts";
import type { SessionClock } from "../timeline.ts";
import {
  encodeHostMessage,
  helloProtocol,
  hostProtocol,
  HostReader,
  parseHostMessage,
  parseHostTerminal,
  preamble,
  type HostMessage,
  type HostOp,
  type HostRequest,
  type HostTerminal,
} from "./host-protocol.ts";

/** How long the host has to answer a request, and to send its hello when the server connects. */
export const hostRequestLimitMs = 5000;

export type HostHello = Extract<HostMessage, { type: "hello" }>;

export interface HostEvents {
  /** Called at once with the hello of a host of this version, before anything it sends after. */
  hello(hello: HostHello, connection: HostConnection): void;
  output(number: number, data: Uint8Array): void;
  changed(terminal: HostTerminal): void;
  lateCommand(terminal: HostTerminal): void;
  /** A connection ended, whoever ended it. Called once for each. */
  closed(connection: HostConnection): void;
}

export type HostProbe =
  | { kind: "answered"; connection: HostConnection }
  /** A host of another version: its pid and how many terminals it holds, as far as it said. */
  | {
      kind: "other";
      version: number;
      pid: number | undefined;
      terminals: number;
      connection: HostConnection;
    }
  /** No socket file. */
  | { kind: "absent" }
  /** A socket file no process listens on. */
  | { kind: "refused" }
  /** A host that took the connection and sent no hello in time. */
  | { kind: "silent" };

function probeFailure(error: unknown): HostProbe {
  if (isSystemError(error) && error.code === "ENOENT") return { kind: "absent" };
  if (isSystemError(error) && error.code === "ECONNREFUSED") return { kind: "refused" };
  return { kind: "silent" };
}

interface Pending {
  op: HostOp;
  resolve(result: unknown): void;
  reject(error: Error): void;
  onReply: ((result: unknown) => void) | undefined;
  timer: unknown;
}

export class HostConnection {
  #socket: Socket;
  #events: HostEvents;
  #clock: SessionClock;
  #log: (line: string) => void;
  #reader = new HostReader();
  #pending = new Map<number, Pending>();
  #nextId = 1;
  #lateCreate?: number;
  #lateShells = new Set<number>();
  #lateCommands = new Map<
    number,
    { session: string | undefined; line: string; onLate: (terminal: HostTerminal) => void }
  >();
  #closed = false;
  #helloSeen = false;
  #muted = false;
  #onFirst: (value: Record<string, unknown> | undefined) => void;

  private constructor(
    socket: Socket,
    events: HostEvents,
    clock: SessionClock,
    log: (line: string) => void,
    onFirst: (value: Record<string, unknown> | undefined) => void,
  ) {
    this.#socket = socket;
    this.#events = events;
    this.#clock = clock;
    this.#log = log;
    this.#onFirst = onFirst;
    socket.on("data", (chunk: Buffer) => this.#receive(chunk));
    socket.once("close", () => this.#ended());
    socket.write(preamble);
    socket.write(encodeHostMessage({ type: "hello", hostProtocol }));
  }

  /**
   * Connects to the host's socket and waits up to `limitMs` for its hello. A host that closes the
   * connection at once, as it does while it still serves an earlier server, is tried again within
   * the limit.
   */
  static async probe(
    path: HostEndpoint,
    events: HostEvents,
    clock: SessionClock,
    log: (line: string) => void,
    limitMs = hostRequestLimitMs,
  ): Promise<HostProbe> {
    const deadline = clock.now() + limitMs;
    for (;;) {
      const outcome = await HostConnection.#probeOnce(path, events, clock, log, deadline);
      if (outcome !== "again") return outcome;
    }
  }

  static async #probeOnce(
    path: HostEndpoint,
    events: HostEvents,
    clock: SessionClock,
    log: (line: string) => void,
    deadline: number,
  ): Promise<HostProbe | "again"> {
    let socket: Socket;
    try {
      socket =
        typeof path === "string"
          ? connect(path)
          : await connectLocalServer(path.folder, path.system, {
              timeoutMs: deadline - clock.now(),
            });
    } catch (error) {
      return probeFailure(error);
    }
    return new Promise((resolve) => {
      let settled = false;
      const settle = (outcome: HostProbe | "again") => {
        if (settled) return;
        settled = true;
        clock.clearTimeout(timer);
        resolve(outcome);
      };
      const timer = clock.setTimeout(
        () => {
          socket.destroy();
          settle({ kind: "silent" });
        },
        Math.max(0, deadline - clock.now()),
      );
      socket.once("error", (error) => {
        if (connection === undefined) settle(probeFailure(error));
      });
      let connection: HostConnection | undefined;
      const connected = () => {
        connection = new HostConnection(socket, events, clock, log, (value) => {
          if (value === undefined) {
            settle(clock.now() < deadline ? "again" : { kind: "silent" });
            return;
          }
          const version = helloProtocol(value) as number;
          if (version === hostProtocol) {
            settle({ kind: "answered", connection: connection as HostConnection });
            return;
          }
          settle({
            kind: "other",
            version,
            pid: Number.isSafeInteger(value.pid) ? (value.pid as number) : undefined,
            terminals: Array.isArray(value.terminals) ? value.terminals.length : 0,
            connection: connection as HostConnection,
          });
        });
      };
      if (typeof path === "string") socket.once("connect", connected);
      else connected();
    });
  }

  get closed(): boolean {
    return this.#closed;
  }

  /**
   * Sends a request, and resolves with its result. It rejects with a MethodError when the host
   * refuses it, answers nothing within 5 seconds (`terminals_unavailable`) or goes away first.
   * `onReply` runs as the reply is read, before anything the host sent after it. `onLate` takes the
   * terminal of a saved command that started after the request had failed, instead of `lateCommand`.
   */
  request<R>(
    request: HostRequest,
    onReply?: (result: R) => void,
    deadline = Infinity,
    onLate = (terminal: HostTerminal) => this.#events.lateCommand(terminal),
  ): Promise<R> {
    if (this.#closed) return Promise.reject(unavailable("The terminal host ended."));
    const trackedCreate =
      request.op === "create" && (request.startedBy === "agent" || request.job !== undefined);
    if (trackedCreate && this.#lateCreate !== undefined) {
      return Promise.reject(unavailable("The terminal host has not answered the previous create."));
    }
    const command = request.op === "create" &&
      request.command && {
        session: request.target.session,
        line: request.command.line,
        onLate,
      };
    if (
      command &&
      [...this.#lateCommands.values()].some(
        ({ session, line }) => command.session === session && command.line === line,
      )
    )
      return Promise.reject(unavailable("Still waiting for this command to start."));
    const remaining = deadline - this.#clock.now();
    const expired = () => new MethodError(errorCode.timedOut, "The terminal read deadline passed.");
    if (remaining <= 0) return Promise.reject(expired());
    const id = this.#nextId++;
    return new Promise<R>((resolve, reject) => {
      const timer = this.#clock.setTimeout(
        () => {
          if (!this.#pending.delete(id)) return;
          if (trackedCreate) this.#lateCreate = id;
          else if (command) this.#lateCommands.set(id, command);
          else if (request.op === "create") this.#lateShells.add(id);
          if (request.op === "create" && request.job) this.#send({ type: "cancelJob", id });
          if (remaining <= hostRequestLimitMs) return reject(expired());
          this.#log(
            `A request to the terminal host (${request.op}) timed out after ${hostRequestLimitMs / 1000} seconds`,
          );
          reject(
            unavailable(
              `The terminal host did not answer within ${hostRequestLimitMs / 1000} seconds.`,
            ),
          );
        },
        Math.min(remaining, hostRequestLimitMs),
      );
      this.#pending.set(id, {
        op: request.op,
        resolve: resolve as (result: unknown) => void,
        reject,
        onReply: onReply as ((result: unknown) => void) | undefined,
        timer,
      });
      this.#send({ type: "request", id, ...request });
    });
  }

  ack(number: number, bytes: number): void {
    this.#send({ type: "ack", number, bytes });
  }

  /** Tells the host to end, with its terminals, and closes the connection. */
  stop(): void {
    this.#send({ type: "stop" });
    this.#socket.end();
  }

  close(): void {
    this.#socket.destroy();
  }

  #send(message: Parameters<typeof encodeHostMessage>[0]): void {
    if (!this.#closed && !this.#socket.destroyed) this.#socket.write(encodeHostMessage(message));
  }

  #receive(chunk: Buffer): void {
    this.#reader.push(chunk);
    for (;;) {
      if (this.#closed || this.#muted) return;
      const read = this.#reader.next();
      if (read === undefined) return;
      if (read.kind === "error") return this.#broken(read.problem);
      if (!this.#helloSeen) {
        if (read.kind !== "message" || helloProtocol(read.value) === undefined) {
          return this.#broken("it did not start with its hello");
        }
        this.#helloSeen = true;
        if (helloProtocol(read.value) !== hostProtocol) {
          this.#muted = true;
          this.#onFirst(read.value);
          return;
        }
        const hello = parseHostMessage(read.value);
        if (hello?.type !== "hello") return this.#broken("its hello is invalid");
        this.#events.hello(hello, this);
        this.#onFirst(read.value);
        continue;
      }
      if (read.kind === "output") {
        this.#events.output(read.number, read.data);
        continue;
      }
      const message = parseHostMessage(read.value);
      if (message === undefined || message.type === "hello") {
        return this.#broken("it sent an invalid message");
      }
      if (message.type === "changed") {
        this.#events.changed(message.terminal);
        continue;
      }
      const command = this.#lateCommands.get(message.id);
      this.#lateCommands.delete(message.id);
      if (command || this.#lateShells.delete(message.id) || message.id === this.#lateCreate) {
        if (message.id === this.#lateCreate) this.#lateCreate = undefined;
        if (
          "result" in message &&
          message.result &&
          typeof message.result === "object" &&
          "terminal" in message.result
        ) {
          const terminal = parseHostTerminal(message.result.terminal);
          if (command && terminal?.command) command.onLate(terminal);
          else if (!command && terminal) {
            this.#send({ type: "request", id: this.#nextId++, op: "close", terminal: terminal.id });
          }
        }
        continue;
      }
      const pending = this.#pending.get(message.id);
      if (pending === undefined) continue;
      this.#pending.delete(message.id);
      this.#clock.clearTimeout(pending.timer);
      if ("error" in message) {
        pending.reject(new MethodError(message.error.code, message.error.message));
        continue;
      }
      pending.onReply?.(message.result);
      pending.resolve(message.result);
    }
  }

  #broken(problem: string): void {
    this.#log(`Closed the connection to the terminal host: ${problem}`);
    this.#socket.destroy();
  }

  #ended(): void {
    if (this.#closed) return;
    this.#closed = true;
    if (!this.#helloSeen) this.#onFirst(undefined);
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    for (const call of pending) {
      this.#clock.clearTimeout(call.timer);
      call.reject(unavailable("The terminal host ended."));
    }
    this.#events.closed(this);
  }
}

export function unavailable(message: string): MethodError {
  return new MethodError(errorCode.terminalsUnavailable, message);
}
