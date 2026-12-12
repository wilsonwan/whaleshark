import type { Writable } from "node:stream";
import { LineSplitter } from "./agent-process.ts";
import type { SessionClock } from "./timeline.ts";

export type Fields = Record<string, unknown>;
export function fields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const maxLine = 16 * 1024 * 1024;

export class PiLines {
  #splitter: LineSplitter;
  #length = 0;
  #overflow: (bytes: number) => void;
  #skipping = false;

  constructor(line: (line: string) => void, overflow: (bytes: number) => void) {
    this.#overflow = overflow;
    this.#splitter = new LineSplitter(
      maxLine + 1,
      (record) => {
        const data = record.endsWith("\r") ? record.slice(0, -1) : record;
        if (Buffer.byteLength(data) > maxLine) overflow(Buffer.byteLength(data));
        else line(data);
      },
      () => {
        this.#skipping = true;
      },
      (piece) => Buffer.byteLength(piece),
    );
  }

  push(text: string) {
    let start = 0;
    while (start < text.length) {
      const end = text.indexOf("\n", start);
      if (end < 0) {
        this.#length += Buffer.byteLength(text.slice(start));
        this.#splitter.push(text.slice(start));
        return;
      }
      this.#length += Buffer.byteLength(text.slice(start, end));
      this.#splitter.push(text.slice(start, end + 1));
      if (this.#skipping) this.#overflow(this.#length);
      this.#skipping = false;
      this.#length = 0;
      start = end + 1;
    }
  }

  end() {
    this.#splitter.end();
    if (this.#skipping) this.#overflow(this.#length);
  }
}

type Command = "prompt" | "get_state" | "abort" | "clear_queue";
interface Pending {
  type: Command;
  reply: (record: Fields) => void;
  timer?: unknown;
}

export class PiRpc {
  #input: Writable;
  #clock: SessionClock;
  #failed: () => void;
  #pending = new Map<string, Pending>();
  #next = 0;
  #queue: string[] = [];
  #blocked = false;
  #closed = false;

  constructor(input: Writable, clock: SessionClock, failed: () => void) {
    this.#input = input;
    this.#clock = clock;
    this.#failed = failed;
  }

  send(type: Command, reply: (record: Fields) => void, message?: string) {
    if (this.#closed) return;
    if (this.#pending.size >= 16) return this.#fail();
    const id = String(++this.#next);
    const pending: Pending = { type, reply };
    if (type !== "prompt" && type !== "abort")
      pending.timer = this.#clock.setTimeout(() => this.#fail(), 30000);
    this.#pending.set(id, pending);
    this.#write({ id, type, message });
  }

  cancel(id: string) {
    this.#write({ id, type: "extension_ui_response", cancelled: true });
  }

  #write(value: Fields) {
    if (this.#closed) return;
    if (this.#queue.length >= 16) return this.#fail();
    this.#queue.push(JSON.stringify(value) + "\n");
    this.#flush();
  }

  #flush() {
    while (!this.#blocked && this.#queue.length) {
      if (!this.#input.write(this.#queue.shift()!)) {
        this.#blocked = true;
        this.#input.once("drain", () => {
          this.#blocked = false;
          this.#flush();
        });
      }
    }
  }

  receive(record: Fields): boolean {
    const { id, command, success, data } = record;
    if (typeof id !== "string" || typeof success !== "boolean") return false;
    const pending = this.#pending.get(id);
    if (!pending || command !== pending.type) return false;
    if (
      success &&
      command === "prompt" &&
      (!fields(data) ||
        typeof data.disposition !== "string" ||
        !["started", "handled", "queued"].includes(data.disposition))
    )
      return false;
    if (success && command === "get_state" && !fields(data)) return false;
    this.#pending.delete(id);
    if (pending.timer !== undefined) this.#clock.clearTimeout(pending.timer);
    pending.reply(record);
    return true;
  }

  #fail() {
    this.close();
    this.#failed();
  }

  close() {
    this.#closed = true;
    for (const { timer } of this.#pending.values())
      if (timer !== undefined) this.#clock.clearTimeout(timer);
    this.#pending.clear();
    this.#queue = [];
  }
}
