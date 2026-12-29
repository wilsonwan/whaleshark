import type { Writable } from "node:stream";

export const startMs = 30000;
export const replyMs = 300000;
export const maxConnections = 256;
export const maxMcpSessionsPerToken = 4;
export const maxHeaderBytes = 16 * 1024;
export const maxBodyBytes = 256 * 1024;
export const maxPayload = 4 * 1024 * 1024;
export const maxPending = 64 * 1024 * 1024;
export const maxMessages = 64;

export class RelayBudget {
  readonly #limit: number;
  readonly #whole?: RelayBudget;
  #used = 0;

  /** A part of `whole` counts there too. */
  constructor(limit = maxPending, whole?: RelayBudget) {
    this.#limit = limit;
    this.#whole = whole;
  }

  take(bytes: number) {
    if (this.#used + bytes > this.#limit) return false;
    if (this.#whole && !this.#whole.take(bytes)) return false;
    this.#used += bytes;
    return true;
  }
  release(bytes: number) {
    this.#used -= bytes;
    this.#whole?.release(bytes);
  }
}

export class LinkBuffers {
  #budget: RelayBudget;
  #bytes = 0;
  #handshake = 0;
  #messages = 0;
  #line = this.partial();
  #closed = false;
  #overflow: () => void;

  constructor(budget: RelayBudget, overflow: () => void) {
    this.#budget = budget;
    this.#overflow = overflow;
  }

  retainHandshake(bytes: number) {
    if (this.#closed) return false;
    if (!this.#budget.take(bytes)) {
      this.#overflow();
      return false;
    }
    this.#handshake += bytes;
    return true;
  }

  #take(bytes: number, message: boolean) {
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
    return true;
  }

  #release(bytes: number, message: boolean) {
    if (this.#closed) return;
    if (message) this.#messages--;
    this.#bytes -= bytes;
    this.#budget.release(bytes);
  }

  hold(bytes: number, message = true) {
    if (!this.#take(bytes, message)) return;
    let released = false;
    return () => {
      if (released || this.#closed) return;
      released = true;
      this.#release(bytes, message);
    };
  }

  partial() {
    let size = 0;
    let data: Buffer = Buffer.alloc(0);
    return {
      append: (part: Buffer) => {
        if (!part.length) return;
        if (!this.#take(part.length, !size)) throw new Error();
        if (size + part.length > data.length) {
          const next = Buffer.allocUnsafe(
            Math.min(maxPayload, Math.max(size + part.length, data.length * 2)),
          );
          data.copy(next, 0, 0, size);
          data = next;
        }
        data.set(part, size);
        size += part.length;
      },
      take: () => {
        const bytes = data.subarray(0, size);
        if (size) this.#release(size, true);
        size = 0;
        data = Buffer.alloc(0);
        return bytes;
      },
    };
  }

  read(chunk: Buffer, onLine: (bytes: Buffer) => void) {
    let from = 0;
    while (!this.#closed && from < chunk.length) {
      const lf = chunk.indexOf(10, from);
      const part = chunk.subarray(from, lf === -1 ? chunk.length : lf);
      try {
        this.#line.append(part);
      } catch {
        return;
      }
      if (lf === -1) return;
      onLine(this.#line.take());
      from = lf + 1;
    }
  }

  resetLine() {
    this.#line.take();
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#budget.release(this.#bytes + this.#handshake);
    this.#line.take();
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

  end() {
    this.send({ text: "", end: true, release: () => {} });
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

export class StdioTransport {
  #input?: RelayWriter;
  #first?: Payload;
  #buffers: LinkBuffers;
  #oversize: () => void;

  constructor(buffers: LinkBuffers, oversize: () => void) {
    this.#buffers = buffers;
    this.#oversize = oversize;
  }

  attach(stdin: Writable, check: (text: string) => boolean) {
    this.#input = new RelayWriter(stdin);
    if (this.#first) {
      if (!check(this.#first.text)) return false;
      this.#input.send(this.#first);
      this.#first = undefined;
    }
    return true;
  }

  write(text: string, request?: string) {
    const bytes = Buffer.byteLength(text);
    if (bytes > maxBodyBytes) {
      this.#oversize();
      return false;
    }
    const release = this.#buffers.hold(bytes + 1);
    if (!release) return false;
    const payload = { text: text + "\n", release, request };
    if (this.#input) this.#input.send(payload);
    else this.#first = payload;
    return true;
  }

  discard(hash: string) {
    return this.#input?.discard(hash);
  }

  close() {
    this.#input?.clear();
    this.#input = undefined;
    this.#first = undefined;
  }
}
