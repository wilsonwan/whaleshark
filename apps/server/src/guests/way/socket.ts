import { Duplex } from "node:stream";
import { Violation } from "../door.ts";
import { connectionWindow, maxPieceBytes } from "../program/wire.ts";
import type { WayOrder } from "./wire.ts";

export interface SocketEnd {
  send(order: WayOrder): void;
  data(connection: number, bytes: Buffer): void;
  /** Whether more bytes have to wait. `goOn` is called once they may go. */
  isFull(): boolean;
  /** The program knows that the connection is over. */
  over(connection: number): void;
}

/** The server's end of a connection whose other end is at the program outside. */
export class WaySocket extends Duplex {
  readonly #id: number;
  readonly #end: SocketEnd;
  /** What came and nobody here read yet. */
  #unread = 0;
  /** What was handed over and the visitor did not get yet. */
  #unsent = 0;
  #waiting: { bytes: Buffer; done: () => void } | undefined;
  /** Whether the program knows that it is over. */
  #isTold = false;

  constructor(id: number, end: SocketEnd) {
    super({ readableHighWaterMark: maxPieceBytes, writableHighWaterMark: maxPieceBytes });
    this.#id = id;
    this.#end = end;
  }

  arrived(bytes: Buffer): void {
    this.#unread += bytes.length;
    if (this.#unread > connectionWindow) throw new Violation("too many bytes at once");
    this.push(bytes);
  }

  /** The visitor got so many bytes. */
  sent(bytes: number): void {
    if (bytes > this.#unsent) throw new Violation("bytes that were never sent");
    this.#unsent -= bytes;
    this.#pass();
  }

  /** The visitor went away. */
  left(): void {
    this.#isTold = true;
    this.#end.over(this.#id);
    this.destroy();
  }

  override _read(): void {
    if (!this.#unread || this.#isTold) return;
    const bytes = this.#unread;
    this.#unread = 0;
    this.#end.send({ kind: "sent", connection: this.#id, bytes });
  }

  override _write(chunk: Buffer, _encoding: string, done: () => void): void {
    this.#waiting = { bytes: chunk, done };
    this.#pass();
  }

  goOn(): void {
    this.#pass();
  }

  #pass(): void {
    const waiting = this.#waiting;
    if (!waiting || this.#isTold) return;
    while (waiting.bytes.length) {
      const most = Math.min(maxPieceBytes, connectionWindow - this.#unsent);
      if (most <= 0 || this.#end.isFull()) return;
      const piece = waiting.bytes.subarray(0, most);
      waiting.bytes = waiting.bytes.subarray(most);
      this.#unsent += piece.length;
      this.#end.data(this.#id, piece);
    }
    this.#waiting = undefined;
    waiting.done();
  }

  /** The program ends the connection once the visitor has everything that was sent before. */
  override _final(done: () => void): void {
    this.#tell();
    done();
  }

  override _destroy(error: Error | null, done: (error: Error | null) => void): void {
    this.#tell();
    done(error);
  }

  #tell(): void {
    if (this.#isTold) return;
    this.#isTold = true;
    this.#end.send({ kind: "close", connection: this.#id });
    this.#end.over(this.#id);
  }
}
