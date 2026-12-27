import { createHmac, randomBytes } from "node:crypto";
import type { Duplex } from "node:stream";
import type { SessionClock } from "../timeline.ts";
import { mayEnter, readAddress, type Address, type Audience } from "./addresses.ts";
import { Allowance, Bound, newcomers, ofGuests, ofOne, ofStrangers, ofWide } from "./bounds.ts";
import { Known } from "./program/known.ts";
import { connectionWindow, maxPieceBytes, type Order } from "./program/wire.ts";

/** A connection on which neither side says anything ends. A watching page is told that it lives. */
export const idleMs = 60_000;
/** How long the last bytes may take to reach a guest once the program ended the connection. */
const lastBytesMs = 3000;
const idleLookMs = 5000;
const refillMs = 100;
/**
 * How many connections of strangers the program may have to answer before the others wait. One of
 * each address never waits.
 */
const mostAsking = 8;
/** What is not answered by then may wait for the rest of a request, and does not count. */
const askingMs = 1000;
/** How many addresses are remembered before those that are idle are forgotten. */
const manyAddresses = 1000;

export class Violation extends Error {}

export interface ProgramLine {
  send(order: Order): void;
  /** False when the program does not read as fast as this comes. */
  data(connection: number, bytes: Buffer): boolean;
}

/** One way on which guests come. It lets through whom it is for, and nobody once it ended. */
export interface Entrance {
  /**
   * Takes a connection with the address of who made it. False when it is refused, and then it is
   * the caller's to end. `isOwn` is a visit of the server itself, for which a place is kept.
   */
  arrived(socket: Duplex, address: string, isOwn?: boolean): boolean;
  /** Ends every connection that came this way. */
  end(): void;
}

/** What is known of an address, or of the start of one. `lane` is shared with all of its kind. */
interface Source {
  readonly name: string;
  readonly bound: Bound;
  lane: Bound | undefined;
}

interface Connection {
  readonly id: number;
  readonly socket: Duplex;
  readonly entrance: object;
  readonly one: Source;
  readonly wide: Source | undefined;
  /** When something was last said on it, in either direction. */
  heard: number;
  /** What the program sent and the computer's network did not take yet. */
  waiting: number;
  /** The part of it that waits here for its turn. */
  later: Buffer[];
  isPaused: boolean;
  /** When the program got the first bytes that it did not answer yet. */
  askedAt: number | undefined;
  /** The program was told that it ended, and did not say the same yet. */
  told: boolean;
  /** The program ended it, and what is left in `later` still goes out. */
  isOver: boolean;
  /** The program said that a right key came on it. */
  isGuest: boolean;
  delivered?: true;
  overflow?: { controller: AbortController; checking: boolean; incoming: Allowance };
}

function boundsOf({ one, wide }: Pick<Connection, "one" | "wide">): Bound[] {
  return [one.bound, wide?.bound, one.lane].filter((bound) => bound !== undefined);
}

/**
 * Whether bytes may pass this way. Who had few of them does not wait for the lane, so a visitor
 * with one small request never stands behind those who send or read without end.
 */
function mayPass({ one, wide }: Connection, way: "bytesIn" | "bytesOut"): boolean {
  const own = one.bound[way];
  if (!own.open || wide?.bound[way].open === false) return false;
  return own.isHardlyUsed || one.lane?.[way].open !== false;
}

/**
 * Passes the bytes of guests to the program and back, without reading them. It bounds how many
 * connections there are, how fast they come and their bytes in each direction: for one address, and
 * then apart for the addresses of guests and for those of everybody else.
 */
export class Door {
  readonly #clock: SessionClock;
  readonly #perAddress: typeof ofOne;
  readonly #secret = randomBytes(32);
  readonly #strangers: Bound;
  readonly #newcomers: Allowance;
  readonly #guests: Bound;
  readonly #known = new Known();
  /** The links that work. */
  readonly #links = new Set<string>();
  readonly #sources = new Map<string, Source>();
  /** The one that was served last is at the end. */
  readonly #connections = new Map<number, Connection>();
  readonly #own: Source;
  #line: ProgramLine | undefined;
  #last = 0;
  #turnedAway = 0;
  #full = false;
  #turnTimer: unknown;
  #idleTimer: unknown;

  constructor(clock: SessionClock, perAddress = ofOne) {
    this.#perAddress = perAddress;
    this.#clock = clock;
    this.#strangers = new Bound(clock, ofStrangers);
    this.#newcomers = new Allowance(clock, newcomers.aSecond, newcomers.atOnce);
    this.#guests = new Bound(clock, ofGuests);
    this.#own = { name: "own", bound: new Bound(clock, ofOne), lane: undefined };
  }

  /** How many connections found no place or came too fast, since this was asked the last time. */
  takeTurnedAway(): number {
    const count = this.#turnedAway;
    this.#turnedAway = 0;
    return count;
  }

  get connections(): number {
    return this.#connections.size;
  }

  /** Opens a way in for these people. */
  entrance(audience: Audience): Entrance {
    const entrance = { isOpen: true };
    return {
      arrived: (socket, given, isOwn = false) => {
        const address = readAddress(given);
        if (!entrance.isOpen || !address || !mayEnter(address, audience)) return false;
        const took = isOwn
          ? this.#visited(socket, entrance)
          : this.#arrived(socket, address, entrance);
        if (!took) this.#turnedAway++;
        return took;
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
    this.#clock.clearTimeout(this.#turnTimer);
    this.#clock.clearTimeout(this.#idleTimer);
    this.#turnTimer = this.#idleTimer = undefined;
    this.#full = false;
    for (const connection of this.#connections.values()) {
      this.#forget(connection);
      connection.socket.destroy();
    }
  }

  /** The program reads again. */
  drained(): void {
    this.#full = false;
    this.#turn();
  }

  linked(link: string): void {
    this.#links.add(link);
  }

  /** An address that only this link made known is one of a stranger again. */
  unlinked(link: string): void {
    this.#links.delete(link);
    for (const name of this.#known.end(link)) this.#move(this.#sources.get(name), this.#strangers);
  }

  /** The right key of a link came on a connection. Throws when it is said twice of one. */
  guest(id: number, link: string): void {
    const connection = this.#get(id);
    if (connection.isGuest) throw new Violation("the same guest twice");
    connection.isGuest = true;
    if (!this.#links.has(link)) return;
    const { one } = connection;
    const forgotten = this.#known.add(one.name, link);
    if (forgotten !== undefined) this.#move(this.#sources.get(forgotten), this.#strangers);
    this.#move(one, this.#guests);
  }

  delivery(id: number, more?: boolean): AbortSignal | undefined {
    const connection = this.#get(id);
    if (
      connection.delivered ||
      connection.overflow?.checking ||
      (connection.overflow && more === undefined) ||
      (!connection.overflow && more === false)
    )
      throw new Violation("unexpected delivery on this connection");
    if (!more) connection.delivered = true;
    if (more === undefined) return;
    const stream = (connection.overflow ??= {
      controller: new AbortController(),
      checking: false,
      incoming: new Allowance(this.#clock, 2 * 1024 * 1024, 256 * 1024),
    });
    stream.checking = true;
    this.#pauseFull();
    return stream.controller.signal;
  }

  checked(id: number) {
    const stream = this.#connections.get(id)?.overflow;
    if (!stream) return;
    stream.checking = false;
    this.#turn();
  }

  #move(source: Source | undefined, lane: Bound): void {
    if (!source?.lane || source.lane === lane) return;
    source.lane.held -= source.bound.held;
    lane.held += source.bound.held;
    source.lane = lane;
  }

  /** Bytes of the program for a connection. Throws for one that never was or too much at once. */
  data(id: number, bytes: Buffer): void {
    const connection = this.#get(id);
    connection.askedAt = undefined;
    connection.waiting += bytes.length;
    if (connection.waiting > connectionWindow) throw new Violation("too many bytes at once");
    if (connection.told) return;
    connection.later.push(bytes);
    this.#pass(connection);
  }

  /** The program ends a connection. Throws for one that it ended before. */
  ended(id: number): void {
    const connection = this.#get(id);
    connection.isOver = true;
    this.#pass(connection);
  }

  #get(id: number): Connection {
    const connection = this.#connections.get(id);
    if (!connection || connection.isOver) throw new Violation("a word on no connection");
    return connection;
  }

  /** Sends what waits as far as it may, and then the end if the program ended the connection. */
  #pass(connection: Connection): void {
    const { id, socket, later } = connection;
    const line = this.#line;
    const bounds = boundsOf(connection);
    while (later.length && !socket.destroyed) {
      if (!mayPass(connection, "bytesOut")) return this.#turnSoon();
      const bytes = later.shift() as Buffer;
      for (const { bytesOut } of bounds) bytesOut.spend(bytes.length);
      this.#served(connection);
      socket.write(bytes, (error) => {
        if (error || line !== this.#line) return;
        connection.waiting -= bytes.length;
        connection.heard = this.#clock.now();
        if (!connection.told && !connection.isOver)
          line?.send({ kind: "sent", connection: id, bytes: bytes.length });
      });
    }
    if (!connection.isOver) return;
    this.#forget(connection);
    if (socket.destroyed) return;
    const timer = this.#clock.setTimeout(() => socket.destroy(), lastBytesMs);
    socket.once("close", () => this.#clock.clearTimeout(timer));
    socket.end();
  }

  #served(connection: Connection): void {
    connection.heard = this.#clock.now();
    this.#connections.delete(connection.id);
    this.#connections.set(connection.id, connection);
  }

  #forget(connection: Connection): void {
    connection.overflow?.controller.abort();
    if (this.#connections.delete(connection.id))
      for (const bound of boundsOf(connection)) bound.held--;
  }

  #source(name: string, isWhole: boolean): Source {
    const lane = this.#known.has(name) ? this.#guests : this.#strangers;
    return (
      this.#sources.get(name) ?? {
        name,
        bound: new Bound(this.#clock, isWhole ? this.#perAddress : ofWide),
        lane: isWhole ? lane : undefined,
      }
    );
  }

  #visited(socket: Duplex, entrance: object): boolean {
    if (!this.#line || !this.#own.bound.hasPlace) return false;
    this.#own.bound.held++;
    this.#admit(this.#line, { socket, entrance, one: this.#own, wide: undefined });
    return true;
  }

  #arrived(socket: Duplex, address: Address, entrance: object): boolean {
    const line = this.#line;
    if (!line) return false;
    if (this.#sources.size > manyAddresses)
      for (const [name, { bound }] of this.#sources) if (bound.isUnused) this.#sources.delete(name);
    const one = this.#source(address.one, true);
    const wide = address.wide === undefined ? undefined : this.#source(address.wide, false);
    const bounds = boundsOf({ one, wide });
    const isNewcomer = one.lane === this.#strangers && one.bound.arrivals.isHardlyUsed;
    if (!one.bound.arrivals.open) return false;
    this.#sources.set(one.name, one);
    one.bound.arrivals.spend(1);
    const arrivals = [
      wide?.bound.arrivals,
      isNewcomer ? this.#newcomers : one.lane?.arrivals,
    ].filter((each) => each !== undefined);
    if (!arrivals.every(({ open }) => open)) return false;
    if (!bounds.every((bound) => this.#makePlace(bound))) return false;
    for (const each of arrivals) each.spend(1);
    for (const bound of bounds) bound.held++;
    if (wide) this.#sources.set(wide.name, wide);
    this.#admit(line, { socket, entrance, one, wide });
    return true;
  }

  #admit(
    line: ProgramLine,
    { socket, entrance, one, wide }: Pick<Connection, "socket" | "entrance" | "one" | "wide">,
  ): void {
    const id = ++this.#last;
    const connection: Connection = {
      id,
      socket,
      entrance,
      one,
      wide,
      heard: this.#clock.now(),
      waiting: 0,
      later: [],
      isPaused: false,
      askedAt: undefined,
      told: false,
      isOver: false,
      isGuest: false,
    };
    this.#connections.set(id, connection);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      if (this.#connections.get(id) !== connection || line !== this.#line) return;
      connection.later = [];
      if (connection.isOver) return this.#forget(connection);
      connection.told = true;
      line.send({ kind: "close", connection: id });
    });
    socket.on("data", (bytes: Buffer) => this.#read(connection, bytes, line));
    line.send({
      kind: "open",
      connection: id,
      address: this.#wordFor(one.name),
      ...(wide && { wide: this.#wordFor(wide.name) }),
      guest: one.lane === this.#guests,
      ...(one === this.#own && { own: true }),
    });
    this.#pauseFull();
    this.#watchIdle();
  }

  /** Where none is left, the connection goes that is over and was served the longest ago. */
  #makePlace(bound: Bound): boolean {
    if (bound.hasPlace) return true;
    for (const connection of this.#connections.values()) {
      if (!connection.isOver || !boundsOf(connection).includes(bound)) continue;
      this.#forget(connection);
      connection.socket.destroy();
      return bound.hasPlace;
    }
    return false;
  }

  #wordFor(name: string): string {
    return createHmac("sha256", this.#secret).update(name).digest("base64url");
  }

  #read(connection: Connection, bytes: Buffer, line: ProgramLine): void {
    if (line !== this.#line) return;
    const bounds = boundsOf(connection);
    if (connection.overflow) connection.overflow.incoming.spend(bytes.length);
    else for (const { bytesIn } of bounds) bytesIn.spend(bytes.length);
    if (this.#connections.has(connection.id)) {
      this.#served(connection);
      connection.askedAt ??= this.#clock.now();
      if (!connection.isOver)
        for (let at = 0; at < bytes.length; at += maxPieceBytes)
          if (!line.data(connection.id, bytes.subarray(at, at + maxPieceBytes))) this.#full = true;
    } else if (this.#full || !mayPass(connection, "bytesIn")) connection.socket.pause();
    const isBusy =
      this.#full ||
      (connection.overflow
        ? !connection.overflow.incoming.open
        : !bounds.every(({ bytesIn }) => bytesIn.open));
    if (isBusy || this.#asking().size >= mostAsking) this.#pauseFull();
  }

  #mayRead(connection: Connection, asking: Set<Connection>): boolean {
    if (connection.overflow)
      return !this.#full && !connection.overflow.checking && connection.overflow.incoming.open;
    return !this.#full && mayPass(connection, "bytesIn") && this.#mayAsk(connection, asking);
  }

  /** The strangers whom the program has to answer. */
  #asking(): Set<Connection> {
    const since = this.#clock.now() - askingMs;
    const all = [...this.#connections.values()];
    return new Set(
      all.filter(
        ({ askedAt, isOver, one }) =>
          !isOver && one.lane === this.#strangers && askedAt !== undefined && askedAt > since,
      ),
    );
  }

  #mayAsk(connection: Connection, asking: Set<Connection>): boolean {
    if (connection.one.lane !== this.#strangers || asking.size < mostAsking) return true;
    if (asking.has(connection)) return true;
    for (const { one } of asking) if (one === connection.one) return false;
    return true;
  }

  #pauseFull(): void {
    const asking = this.#asking();
    for (const connection of this.#connections.values()) {
      if (connection.isPaused || this.#mayRead(connection, asking)) continue;
      connection.isPaused = true;
      connection.socket.pause();
      this.#turnSoon();
    }
  }

  #turnSoon(): void {
    this.#turnTimer ??= this.#clock.setTimeout(() => this.#turn(), refillMs);
  }

  /** Goes on with what had to wait, first with the one that was served the longest ago. */
  #turn(): void {
    this.#clock.clearTimeout(this.#turnTimer);
    this.#turnTimer = undefined;
    const waiting = [...this.#connections.values()].filter(
      ({ later, isPaused }) => later.length || isPaused,
    );
    const asking = this.#asking();
    for (const connection of waiting) {
      if (connection.later.length) this.#pass(connection);
      if (!connection.isPaused) continue;
      if (this.#mayRead(connection, asking)) {
        if (connection.one.lane === this.#strangers) asking.add(connection);
        connection.isPaused = false;
        connection.socket.resume();
      } else if (!this.#full) this.#turnSoon();
    }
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
}
