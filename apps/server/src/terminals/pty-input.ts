import { write } from "node:fs";
import type { SessionClock } from "../timeline.ts";

/** How long a write waits before it tries again when the pseudo-terminal takes nothing. */
const retryMs = 10;

/**
 * Input on its way to a pseudo-terminal, written to its file descriptor in order. node-pty keeps
 * its own queue and says nothing of what waits in it, so the host writes the descriptor itself:
 * then it knows, to the byte, what the pseudo-terminal has not taken yet.
 */
export class PtyInput {
  #fd: number;
  #clock: SessionClock;
  #queue: Uint8Array[] = [];
  #head = 0;
  #offset = 0;
  #waiting = 0;
  #writing = false;
  #timer: unknown;
  #closed = false;

  constructor(fd: number, clock: SessionClock) {
    this.#fd = fd;
    this.#clock = clock;
  }

  /** The bytes given and not yet taken by the pseudo-terminal. */
  get waiting(): number {
    return this.#waiting;
  }

  push(data: Uint8Array): void {
    if (this.#closed || data.length === 0) return;
    this.#queue.push(data);
    this.#waiting += data.length;
    if (!this.#writing) this.#write();
  }

  close(): void {
    this.#closed = true;
    this.#clock.clearTimeout(this.#timer);
    this.#queue = [];
    this.#head = 0;
    this.#waiting = 0;
  }

  #write(): void {
    const head = this.#queue[this.#head];
    if (this.#closed || head === undefined) {
      this.#writing = false;
      return;
    }
    this.#writing = true;
    write(this.#fd, head, this.#offset, head.length - this.#offset, null, (error, written) => {
      if (this.#closed) return;
      if (error) {
        if (error.code === "EAGAIN") {
          this.#timer = this.#clock.setTimeout(() => this.#write(), retryMs);
          return;
        }
        this.close();
        return;
      }
      this.#offset += written;
      this.#waiting -= written;
      if (this.#offset === head.length) {
        this.#offset = 0;
        if (++this.#head === this.#queue.length) {
          this.#queue = [];
          this.#head = 0;
        }
      }
      this.#write();
    });
  }
}
