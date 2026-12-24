import { createServer, type Server, type Socket } from "node:net";
import type { SessionClock } from "../timeline.ts";
import { connectionWindow, maxConnections, maxPieceBytes, type Order } from "./program/wire.ts";

/** A connection on which neither side says anything ends. A watching page is told that it lives. */
export const idleMs = 60_000;
/** How long the last bytes may take to reach a guest once the program ended the connection. */
const lastBytesMs = 3000;
/** What all guests together may send and be sent in a second, in bytes. */
export const bytesInASecond = 512 * 1024;
export const bytesOutASecond = 8 * 1024 * 1024;
export const connectionsASecond = 50;
const refillMs = 100;

/** Allows so much in a second, and as much at once. What it lent too much is paid back first. */
export class Allowance {
  readonly #clock: Pick<SessionClock, "now">;
  readonly #aSecond: number;
  readonly #most: number;
  #left: number;
  #at: number;

  constructor(clock: Pick<SessionClock, "now">, aSecond: number, most = aSecond) {
    this.#clock = clock;
    this.#aSecond = aSecond;
    this.#most = most;
    this.#left = most;
    this.#at = clock.now();
  }

  /** Whether anything is left. A clock that was set back gives nothing. */
  get open(): boolean {
    const now = this.#clock.now();
    const passed = Math.max(0, now - this.#at);
    this.#at = now;
    this.#left = Math.min(this.#most, this.#left + (passed * this.#aSecond) / 1000);
    return this.#left > 0;
  }

  spend(amount: number): boolean {
    const { open } = this;
    this.#left -= amount;
    return open;
  }
}

export class Violation extends Error {}

export interface ProgramLine {
  send(order: Order): void;
  /** False when the program does not read as fast as this comes. */
  data(connection: number, bytes: Buffer): boolean;
  /** Stops or goes on reading what the program sends. */
  hold(isHeld: boolean): void;
}

interface Connection {
  socket: Socket;
  /** What the program sent and the computer's network did not take yet. */
  waiting: number;
  /** The program was told that it ended, and did not say the same yet. */
  told: boolean;
}

/**
 * Listens for guests and passes their bytes to the program and back, without reading them. It
 * bounds how many connections there are, how fast they come and what waits in each direction.
 */
export class Door {
  readonly #clock: SessionClock;
  readonly #server: Server;
  readonly #connections = new Map<number, Connection>();
  readonly #arrivals: Allowance;
  readonly #in: Allowance;
  readonly #out: Allowance;
  #line: ProgramLine | undefined;
  #last = 0;
  #full = false;
  #inTimer: unknown;
  #outTimer: unknown;

  constructor(clock: SessionClock) {
    this.#clock = clock;
    this.#arrivals = new Allowance(clock, connectionsASecond, maxConnections);
    this.#in = new Allowance(clock, bytesInASecond);
    this.#out = new Allowance(clock, bytesOutASecond);
    this.#server = createServer({ noDelay: true }, (socket) => this.#arrived(socket));
    this.#server.maxConnections = maxConnections;
  }

  get port(): number | undefined {
    const address = this.#server.address();
    return typeof address === "object" && address !== null ? address.port : undefined;
  }

  get connections(): number {
    return this.#connections.size;
  }

  /** Listens on this computer only. 0 takes a port that is free. */
  async listen(port: number): Promise<number> {
    const { port: before } = this;
    if (before !== undefined) return before;
    await new Promise<void>((resolve, reject) => {
      this.#server.once("error", reject);
      this.#server.listen({ host: "127.0.0.1", port }, () => {
        this.#server.off("error", reject);
        resolve();
      });
    });
    const { port: now } = this;
    if (now === undefined) throw new Error("The guest links have no port");
    return now;
  }

  close(): void {
    this.detach();
    if (this.#server.listening) this.#server.close();
  }

  attach(line: ProgramLine): void {
    this.#line = line;
  }

  /** Ends every connection. Nothing is served until another program is attached. */
  detach(): void {
    this.#line = undefined;
    this.#clock.clearTimeout(this.#inTimer);
    this.#clock.clearTimeout(this.#outTimer);
    this.#inTimer = this.#outTimer = undefined;
    this.#full = false;
    for (const { socket } of this.#connections.values()) socket.destroy();
    this.#connections.clear();
  }

  /** The program reads again. */
  drained(): void {
    this.#full = false;
    this.#resume();
  }

  /** Bytes of the program for a connection. Throws for one that never was or too much at once. */
  data(id: number, bytes: Buffer): void {
    const connection = this.#connections.get(id);
    if (!connection) throw new Violation("bytes for no connection");
    connection.waiting += bytes.length;
    if (connection.waiting > connectionWindow) throw new Violation("too many bytes at once");
    if (connection.told) return;
    if (!this.#out.spend(bytes.length)) this.#rest();
    const line = this.#line;
    connection.socket.write(bytes, (error) => {
      if (error || line !== this.#line) return;
      connection.waiting -= bytes.length;
      if (!connection.told) line?.send({ kind: "sent", connection: id, bytes: bytes.length });
    });
  }

  /** The program ends a connection. Throws for one that it ended before. */
  ended(id: number): void {
    const connection = this.#connections.get(id);
    if (!connection) throw new Violation("the end of no connection");
    this.#connections.delete(id);
    const { socket } = connection;
    if (socket.destroyed) return;
    const timer = this.#clock.setTimeout(() => socket.destroy(), lastBytesMs);
    socket.once("close", () => this.#clock.clearTimeout(timer));
    socket.end();
  }

  #arrived(socket: Socket): void {
    const line = this.#line;
    if (!line || !this.#arrivals.open || this.#connections.size >= maxConnections) {
      socket.resetAndDestroy();
      return;
    }
    this.#arrivals.spend(1);
    const id = ++this.#last;
    const connection: Connection = { socket, waiting: 0, told: false };
    this.#connections.set(id, connection);
    socket.setTimeout(idleMs, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      if (this.#connections.get(id) !== connection || line !== this.#line) return;
      connection.told = true;
      line.send({ kind: "close", connection: id });
    });
    socket.on("data", (bytes: Buffer) => {
      if (line !== this.#line || !this.#connections.has(id)) return;
      for (let at = 0; at < bytes.length; at += maxPieceBytes)
        if (!line.data(id, bytes.subarray(at, at + maxPieceBytes))) this.#full = true;
      if (!this.#in.spend(bytes.length)) this.#slow();
      if (this.#full) this.#pause();
    });
    line.send({ kind: "open", connection: id, address: socket.remoteAddress ?? "" });
    if (this.#full || this.#inTimer !== undefined) socket.pause();
  }

  #pause(): void {
    for (const { socket } of this.#connections.values()) socket.pause();
  }

  #resume(): void {
    if (this.#full || this.#inTimer !== undefined) return;
    for (const { socket } of this.#connections.values()) socket.resume();
  }

  #slow(): void {
    this.#pause();
    this.#inTimer ??= this.#clock.setTimeout(() => {
      this.#inTimer = undefined;
      if (this.#in.open) this.#resume();
      else this.#slow();
    }, refillMs);
  }

  #rest(): void {
    if (this.#outTimer !== undefined) return;
    this.#line?.hold(true);
    const wait = () => {
      this.#outTimer = this.#clock.setTimeout(() => {
        this.#outTimer = undefined;
        if (this.#out.open) this.#line?.hold(false);
        else wait();
      }, refillMs);
    };
    wait();
  }
}
