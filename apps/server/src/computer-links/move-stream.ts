import { once } from "node:events";
import type { Readable, Writable } from "node:stream";
import { z } from "zod";
import { LineReader } from "../hub/mcp-requests.ts";
import { hereMs, maxLinkLineBytes, silentMs } from "./wire.ts";

const blockSize = z.int().positive().max(maxLinkLineBytes);
export const moveGreeting = "M";

export class MoveStream {
  readonly #input: AsyncIterator<Buffer>;
  readonly #output: Writable;
  readonly #stop = new AbortController();
  readonly signal: AbortSignal;
  readonly #heartbeat: NodeJS.Timeout;
  #rest: Buffer;
  #line: Promise<unknown>;

  constructor(input: Readable, output: Writable, rest: Buffer, signal?: AbortSignal) {
    this.#input = input[Symbol.asyncIterator]();
    this.#output = output;
    this.#rest = rest;
    this.#heartbeat = setInterval(() => {
      if (!output.writableNeedDrain && output.writable) output.write("\n");
    }, hereMs);
    this.signal = signal ? AbortSignal.any([signal, this.#stop.signal]) : this.#stop.signal;
    const closed = () => this.#stop.abort();
    input.once("close", closed);
    input.once("end", closed);
    output.once("error", closed);
    const end = () => {
      clearInterval(this.#heartbeat);
      input.destroy();
      output.destroy();
    };
    this.signal.addEventListener("abort", end, { once: true });
    if (this.signal.aborted) end();
    this.#line = this.#listen();
  }

  close() {
    this.#stop.abort();
  }

  async #read(): Promise<Buffer> {
    this.signal.throwIfAborted();
    if (this.#rest.length) {
      const bytes = this.#rest;
      this.#rest = Buffer.alloc(0);
      return bytes;
    }
    const timer = setTimeout(() => this.close(), silentMs);
    const next = await this.#input.next().finally(() => clearTimeout(timer));
    if (next.done) throw new Error("The connection ended.");
    return next.value;
  }

  #listen() {
    const line = this.#control();
    void line.catch(() => this.close());
    return line;
  }

  async read<T>(schema: z.ZodType<T>): Promise<T> {
    const value = schema.parse(await this.#line);
    this.#line = this.#listen();
    return value;
  }

  async #control(): Promise<unknown> {
    const reader = new LineReader(maxLinkLineBytes);
    for (;;) {
      const bytes = await this.#read();
      const end = bytes.indexOf(10);
      const lines = reader.push(end < 0 ? bytes : bytes.subarray(0, end + 1));
      if (!lines) throw new Error("The message is too long.");
      if (lines[0]) {
        this.#rest = bytes.subarray(end + 1);
        if (!lines[0].length) continue;
        return JSON.parse(lines[0].toString()) as unknown;
      }
    }
  }

  async *blocks(left: number) {
    while (left) {
      let remaining = blockSize.parse(await this.#line);
      if (remaining > left) throw new Error("The block exceeds the remaining size.");
      left -= remaining;
      while (remaining) {
        const bytes = await this.#read();
        const n = Math.min(remaining, bytes.length);
        this.#rest = bytes.subarray(n);
        remaining -= n;
        if (!remaining) this.#line = this.#listen();
        yield bytes.subarray(0, n);
      }
    }
  }

  async block(bytes: Uint8Array) {
    for (let at = 0; at < bytes.length; at += maxLinkLineBytes) {
      this.signal.throwIfAborted();
      const part = bytes.subarray(at, at + maxLinkLineBytes);
      this.#output.write(String(part.length) + "\n");
      await this.write(part);
    }
  }

  async write(bytes: Uint8Array) {
    this.signal.throwIfAborted();
    if (!this.#output.write(bytes)) await once(this.#output, "drain", { signal: this.signal });
  }

  send(value: unknown) {
    const bytes = Buffer.from(JSON.stringify(value) + "\n");
    if (bytes.length > maxLinkLineBytes) throw new Error("The message is too long.");
    return this.write(bytes);
  }
}
