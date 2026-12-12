import type { Writable } from "node:stream";

export const maxBodyBytes = 256 * 1024;
export const maxPayload = 4 * 1024 * 1024;
export const maxPending = 64 * 1024 * 1024;
export const maxMessages = 64;

export class RelayBudget {
  #used = 0;

  take(bytes: number) {
    if (this.#used + bytes > maxPending) return false;
    this.#used += bytes;
    return true;
  }
  release(bytes: number) {
    this.#used -= bytes;
  }
}

export class LinkBuffers {
  #budget: RelayBudget;
  #bytes = 0;
  #messages = 0;
  #pieces: Buffer[] = [];
  #size = 0;
  #closed = false;
  #overflow: () => void;

  constructor(budget: RelayBudget, overflow: () => void) {
    this.#budget = budget;
    this.#overflow = overflow;
  }

  hold(bytes: number, message = true) {
    if (this.#closed) return;
    if (
      this.#bytes + bytes > maxPayload ||
      (message && this.#messages >= maxMessages) ||
      !this.#budget.take(bytes)
    ) {
      this.#overflow();
      return;
    }
    this.#bytes += bytes;
    if (message) this.#messages++;
    let released = false;
    return () => {
      if (released || this.#closed) return;
      released = true;
      if (message) this.#messages--;
      this.#bytes -= bytes;
      this.#budget.release(bytes);
    };
  }

  read(chunk: Buffer, onLine: (bytes: Buffer) => void) {
    let from = 0;
    while (!this.#closed && from < chunk.length) {
      const lf = chunk.indexOf(10, from);
      const part = chunk.subarray(from, lf === -1 ? chunk.length : lf);
      if (!this.#pieces.length && ++this.#messages > maxMessages) return this.#overflow();
      if (this.#bytes + part.length > maxPayload || !this.#budget.take(part.length))
        return this.#overflow();
      this.#bytes += part.length;
      this.#size += part.length;
      this.#pieces.push(part);
      if (lf === -1) return;
      const bytes = Buffer.concat(this.#pieces, this.#size);
      this.#budget.release(this.#size);
      this.#bytes -= this.#size;
      this.#pieces = [];
      this.#size = 0;
      this.#messages--;
      onLine(bytes);
      from = lf + 1;
    }
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#budget.release(this.#bytes);
    this.#pieces = [];
  }
}

export interface Payload {
  text: string;
  release: () => void;
  end?: boolean;
  request?: string;
}

export class RelayWriter {
  readonly stream: Writable;
  #queue: Payload[] = [];
  #active?: Payload;
  #closed = false;

  constructor(stream: Writable) {
    this.stream = stream;
    stream.once("close", () => this.clear());
  }

  send(payload: Payload) {
    if (this.#closed || this.stream.destroyed) return payload.release();
    this.#queue.push(payload);
    this.#write();
  }

  #write() {
    if (this.#closed || this.#active) return;
    const next = this.#queue.shift();
    if (!next) return;
    this.#active = next;
    const done = () => {
      if (this.#active !== next) return;
      this.#active = undefined;
      next.release();
      this.#write();
    };
    if (next.end) this.stream.end(next.text, done);
    else this.stream.write(next.text, done);
  }

  discard(request: string) {
    const index = this.#queue.findIndex((item) => item.request === request);
    if (index === -1) return false;
    this.#queue.splice(index, 1)[0]!.release();
    return true;
  }

  clear() {
    this.#closed = true;
    this.#active?.release();
    this.#active = undefined;
    for (const item of this.#queue.splice(0)) item.release();
  }
}
