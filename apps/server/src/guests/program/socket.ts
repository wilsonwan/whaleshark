import { Duplex } from "node:stream";
import type { Link } from "./links.ts";
import { connectionWindow, maxPieceBytes, type Order } from "./wire.ts";

export interface SocketLine {
  data(connection: number, bytes: Uint8Array): void;
  /** `isWhole` when everything written to it was passed on, and the rest may still be sent. */
  close(connection: number, isWhole: boolean): void;
}

export type Arrival = Omit<Extract<Order, { kind: "open" }>, "kind">;

/** A connection that the server holds, as numbered bytes on the pipes. */
export class GuestSocket extends Duplex {
  readonly connection: number;
  readonly address: string;
  /** A word for the /48 of an IPv6 address. */
  readonly wide: string | undefined;
  /** Whether a right key came from its address, on this connection or another. */
  guest: boolean;
  /** Whether the server itself visits on it. */
  readonly own: boolean;
  /** The link whose key came on it last. */
  link: Link | undefined;
  /** How many answers on it follow a session. */
  streams = 0;
  /** How many requests it answers now. */
  answering = 0;
  readonly #line: SocketLine;
  #unsent = 0;
  #waiting: (() => void) | undefined;
  #deadline: ReturnType<typeof setTimeout> | undefined;
  #isEnding = false;
  #isWhole = false;

  constructor({ connection, address, wide, guest, own }: Arrival, line: SocketLine) {
    super({ writableHighWaterMark: 64 * 1024 });
    this.connection = connection;
    this.address = address;
    this.wide = wide;
    this.guest = guest;
    this.own = own === true;
    this.#line = line;
  }

  /** Ends the connection unless this is called again within the time. */
  endIn(ms: number | undefined): void {
    if (this.#isEnding) return;
    clearTimeout(this.#deadline);
    this.#deadline = ms === undefined ? undefined : setTimeout(() => this.destroy(), ms);
  }

  /** Ends the connection after this time, whatever happens on it. */
  endFor(ms: number): void {
    this.endIn(ms);
    this.#isEnding = true;
  }

  arrived(bytes: Buffer): void {
    if (!this.destroyed && !this.readableEnded) this.push(bytes);
  }

  /** The server passed this many bytes on. */
  sent(bytes: number): void {
    this.#unsent = Math.max(0, this.#unsent - bytes);
    const next = this.#waiting;
    this.#waiting = undefined;
    next?.();
  }

  override _read(): void {}

  override _write(chunk: Buffer, _encoding: string, done: () => void): void {
    this.#pass(chunk, done);
  }

  #pass(rest: Buffer, done: () => void): void {
    while (rest.length && this.#unsent < connectionWindow) {
      const piece = rest.subarray(0, Math.min(maxPieceBytes, connectionWindow - this.#unsent));
      this.#unsent += piece.length;
      this.#line.data(this.connection, piece);
      rest = rest.subarray(piece.length);
    }
    if (rest.length) this.#waiting = () => this.#pass(rest, done);
    else done();
  }

  override _final(done: () => void): void {
    this.push(null);
    this.#isWhole = true;
    done();
    this.destroy();
  }

  override _destroy(error: Error | null, done: (error: Error | null) => void): void {
    clearTimeout(this.#deadline);
    this.#waiting = undefined;
    this.link?.sockets.delete(this);
    this.#line.close(this.connection, this.#isWhole);
    done(error);
  }
}
