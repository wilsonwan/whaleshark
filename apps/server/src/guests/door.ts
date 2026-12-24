import { createHmac, randomBytes } from "node:crypto";
import type { Duplex } from "node:stream";
import type { SessionClock } from "../timeline.ts";
import { mayEnter, readAddress, type Address, type Audience } from "./addresses.ts";
import { connectionWindow, maxConnections, maxPieceBytes, type Order } from "./program/wire.ts";

/** A connection on which neither side says anything ends. A watching page is told that it lives. */
export const idleMs = 60_000;
/** How long the last bytes may take to reach a guest once the program ended the connection. */
const lastBytesMs = 3000;
/** What all guests together may send and be sent in a second, in bytes. */
export const bytesInASecond = 512 * 1024;
export const bytesOutASecond = 8 * 1024 * 1024;
export const connectionsASecond = 50;
export const connectionsAtOnce = 100;
/**
 * The program keeps to `maxConnections` by ending the ones that matter least. Until it did, as many
 * may stand here as can come at once.
 */
export const mostConnections = maxConnections + connectionsAtOnce;
const idleLookMs = 5000;
const refillMs = 100;

/** What one address may have open, and how many it may open at once and in each second after. */
export const connectionsOfOne = 24;
export const newOfOne = { atOnce: 40, aSecond: 4 };
/** The same for a /48 of IPv6 as a whole. */
export const connectionsOfWide = 96;
export const newOfWide = { atOnce: 160, aSecond: 16 };
/** How many addresses are remembered before those that are idle are forgotten. */
const manySources = 1000;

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

  /** Whether nothing of it is in use. */
  get full(): boolean {
    return this.open && this.#left === this.#most;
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

/** Those who share an address, or the start of one. */
interface Source {
  readonly most: number;
  readonly arrivals: Allowance;
  held: number;
}

/** One way on which guests come. It lets through whom it is for, and nobody once it ended. */
export interface Entrance {
  /**
   * Takes a connection with the address of who made it. False when it is refused, and then it is
   * the caller's to end.
   */
  arrived(socket: Duplex, address: string): boolean;
  /** Ends every connection that came this way. */
  end(): void;
}

interface Connection {
  socket: Duplex;
  entrance: object;
  sources: Source[];
  /** When something was last said on it, in either direction. */
  heard: number;
  /** What the program sent and the computer's network did not take yet. */
  waiting: number;
  /** The program was told that it ended, and did not say the same yet. */
  told: boolean;
}

/**
 * Passes the bytes of guests to the program and back, without reading them. It bounds how many
 * connections there are, how fast they come and what waits in each direction, first for one
 * address and then for all.
 */
export class Door {
  readonly #clock: SessionClock;
  readonly #sources = new Map<string, Source>();
  readonly #secret = randomBytes(32);
  readonly #connections = new Map<number, Connection>();
  readonly #arrivals: Allowance;
  readonly #in: Allowance;
  readonly #out: Allowance;
  #line: ProgramLine | undefined;
  #last = 0;
  #full = false;
  #inTimer: unknown;
  #outTimer: unknown;
  #idleTimer: unknown;

  constructor(clock: SessionClock) {
    this.#clock = clock;
    this.#arrivals = new Allowance(clock, connectionsASecond, connectionsAtOnce);
    this.#in = new Allowance(clock, bytesInASecond);
    this.#out = new Allowance(clock, bytesOutASecond);
  }

  get connections(): number {
    return this.#connections.size;
  }

  /** Opens a way in for these people. */
  entrance(audience: Audience): Entrance {
    const entrance = { isOpen: true };
    return {
      arrived: (socket, given) => {
        const address = readAddress(given);
        if (!entrance.isOpen || !address || !mayEnter(address, audience)) return false;
        return this.#arrived(socket, address, entrance);
      },
      end: () => {
        entrance.isOpen = false;
        for (const { socket, entrance: from } of this.#connections.values())
          if (from === entrance) socket.destroy();
      },
    };
  }

  attach(line: ProgramLine): void {
    this.#line = line;
  }

  /** Ends every connection. Nothing is served until another program is attached. */
  detach(): void {
    this.#line = undefined;
    this.#clock.clearTimeout(this.#inTimer);
    this.#clock.clearTimeout(this.#outTimer);
    this.#clock.clearTimeout(this.#idleTimer);
    this.#inTimer = this.#outTimer = this.#idleTimer = undefined;
    this.#full = false;
    for (const [id, { socket }] of this.#connections) {
      this.#forget(id);
      socket.destroy();
    }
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
    connection.heard = this.#clock.now();
    if (connection.waiting > connectionWindow) throw new Violation("too many bytes at once");
    if (connection.told) return;
    if (!this.#out.spend(bytes.length)) this.#rest();
    const line = this.#line;
    connection.socket.write(bytes, (error) => {
      if (error || line !== this.#line) return;
      connection.waiting -= bytes.length;
      connection.heard = this.#clock.now();
      if (!connection.told) line?.send({ kind: "sent", connection: id, bytes: bytes.length });
    });
  }

  /** The program ends a connection. Throws for one that it ended before. */
  ended(id: number): void {
    const connection = this.#connections.get(id);
    if (!connection) throw new Violation("the end of no connection");
    this.#forget(id);
    const { socket } = connection;
    if (socket.destroyed) return;
    const timer = this.#clock.setTimeout(() => socket.destroy(), lastBytesMs);
    socket.once("close", () => this.#clock.clearTimeout(timer));
    socket.end();
  }

  /** The sources that an address belongs to, or undefined when one of them has all it may have. */
  #sourcesOf({ one, wide }: Address): Source[] | undefined {
    if (this.#sources.size > manySources)
      for (const [name, { held, arrivals }] of this.#sources)
        if (!held && arrivals.full) this.#sources.delete(name);
    const sources: Source[] = [];
    for (const [name, most, { aSecond, atOnce }] of [
      [one, connectionsOfOne, newOfOne],
      ...(wide === undefined ? [] : [[wide, connectionsOfWide, newOfWide] as const]),
    ] as const) {
      const arrivals = () => new Allowance(this.#clock, aSecond, atOnce);
      const source = this.#sources.get(name) ?? { most, arrivals: arrivals(), held: 0 };
      if (source.held >= most || !source.arrivals.open) return undefined;
      sources.push(source);
    }
    return sources;
  }

  #forget(id: number): void {
    for (const source of this.#connections.get(id)?.sources ?? []) source.held--;
    this.#connections.delete(id);
  }

  #arrived(socket: Duplex, address: Address, entrance: object): boolean {
    const line = this.#line;
    if (!line) return false;
    const sources = this.#sourcesOf(address);
    if (!sources || !this.#arrivals.open || this.#connections.size >= mostConnections) return false;
    this.#arrivals.spend(1);
    for (const [index, source] of sources.entries()) {
      source.arrivals.spend(1);
      source.held++;
      this.#sources.set((index ? address.wide : address.one) as string, source);
    }
    const id = ++this.#last;
    const connection: Connection = {
      socket,
      entrance,
      sources,
      heard: this.#clock.now(),
      waiting: 0,
      told: false,
    };
    this.#connections.set(id, connection);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      if (this.#connections.get(id) !== connection || line !== this.#line) return;
      connection.told = true;
      line.send({ kind: "close", connection: id });
    });
    socket.on("data", (bytes: Buffer) => {
      if (line !== this.#line || !this.#connections.has(id)) return;
      connection.heard = this.#clock.now();
      for (let at = 0; at < bytes.length; at += maxPieceBytes)
        if (!line.data(id, bytes.subarray(at, at + maxPieceBytes))) this.#full = true;
      if (!this.#in.spend(bytes.length)) this.#slow();
      if (this.#full) this.#pause();
    });
    const named = createHmac("sha256", this.#secret).update(address.one).digest("base64url");
    line.send({ kind: "open", connection: id, address: named });
    if (this.#full || this.#inTimer !== undefined) socket.pause();
    this.#watchIdle();
    return true;
  }

  #watchIdle(): void {
    this.#idleTimer ??= this.#clock.setTimeout(() => {
      this.#idleTimer = undefined;
      const now = this.#clock.now();
      for (const connection of this.#connections.values()) {
        connection.heard = Math.min(connection.heard, now);
        if (now - connection.heard >= idleMs) connection.socket.destroy();
      }
      if (this.#connections.size) this.#watchIdle();
    }, idleLookMs);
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
