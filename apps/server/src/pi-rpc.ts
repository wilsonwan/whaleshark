import type { Writable } from "node:stream";
import { LineSplitter } from "./agent-process.ts";
import type { SessionClock } from "./timeline.ts";

export type Fields = Record<string, unknown>;
export function fields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function dialog(record: Fields) {
  return (
    record.type === "extension_ui_request" &&
    typeof record.method === "string" &&
    ["confirm", "input", "editor", "select"].includes(record.method)
  );
}

export const maxLine = 16 * 1024 * 1024;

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
    if (this.#skipping) this.#overflow(this.#length);
  }
}

function texts(value: unknown) {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function validReply(command: Command, record: Fields) {
  const { success, data, error } = record;
  if (success === false) return typeof error === "string";
  if (success !== true || error !== undefined) return false;
  switch (command) {
    case "set_thinking_level":
    case "abort":
      return data === undefined;
    case "get_state":
      return (
        fields(data) &&
        typeof data.sessionId === "string" &&
        (data.isStreaming === undefined || typeof data.isStreaming === "boolean") &&
        (data.isCompacting === undefined || typeof data.isCompacting === "boolean")
      );
    case "clear_queue":
      return fields(data) && texts(data.steering) && texts(data.followUp);
    case "get_commands":
    case "get_session_stats":
    case "compact":
      return fields(data);
    case "set_model":
      return fields(data) && typeof data.provider === "string" && typeof data.id === "string";
    case "get_last_assistant_text":
      return fields(data) && (typeof data.text === "string" || data.text === null);
    case "fork":
      return fields(data) && typeof data.cancelled === "boolean";
    case "get_fork_messages":
      return fields(data) && Array.isArray(data.messages);
    case "get_available_models":
      return fields(data) && Array.isArray(data.models);
    case "get_available_thinking_levels":
      return fields(data) && Array.isArray(data.levels);
    case "steer":
    case "prompt":
      return (
        fields(data) &&
        typeof data.disposition === "string" &&
        (data.disposition === "handled" ||
          data.disposition === "queued" ||
          (command === "prompt" && data.disposition === "started"))
      );
  }
}

type Command =
  | "get_commands"
  | "get_session_stats"
  | "set_model"
  | "set_thinking_level"
  | "get_last_assistant_text"
  | "get_available_models"
  | "get_available_thinking_levels"
  | "steer"
  | "compact"
  | "prompt"
  | "get_state"
  | "abort"
  | "clear_queue"
  | "fork"
  | "get_fork_messages";
interface Pending {
  type: Command;
  reply: (record: Fields) => void;
  timer?: unknown;
  deadline?: number;
  reject?: () => void;
}

type Write = { line: string; beforeWrite?: () => void } & (
  | { id: string; dialogId?: never; expires?: never }
  | { id?: never; dialogId: string; expires?: number }
);

export class PiRpc {
  #input: Writable;
  #clock: SessionClock;
  #failed: (inputEnded: boolean) => void;
  #pending = new Map<string, Pending>();
  #next = 0;
  #pausedAt?: number;
  #queue: Write[] = [];
  #blocked = false;
  #drainTimer?: unknown;
  #state: "open" | "ending" | "closed" = "open";

  constructor(input: Writable, clock: SessionClock, failed: (inputEnded: boolean) => void) {
    this.#input = input;
    this.#clock = clock;
    this.#failed = failed;
  }

  sendIfWritable(type: Command, reply: Pending["reply"]) {
    if (this.#input.writable) return this.send(type, reply);
  }

  request(type: Command, args: Fields = {}, observe?: (record: Fields) => void): Promise<Fields> {
    return new Promise((resolve, reject) => {
      const failed = () => reject(new Error("Pi stopped answering."));
      const received = (record: Fields) => {
        observe?.(record);
        resolve(record);
      };
      if (!this.send(type, received, args, failed)) failed();
    });
  }

  send(
    type: Command,
    reply: (record: Fields) => void,
    args: Fields | ((id: string) => Fields) = {},
    reject?: () => void,
    beforeWrite?: () => void,
  ) {
    if (this.#state !== "open") return;
    if (this.#pending.size >= 16) {
      this.#fail();
      return;
    }
    const id = String(++this.#next);
    const value = typeof args === "function" ? args(id) : args;
    const pending: Pending = { type, reply, reject };
    if (type !== "abort" && type !== "compact") this.#watch(pending);
    this.#pending.set(id, pending);
    this.#write({ line: JSON.stringify({ id, type, ...value }) + "\n", id, beforeWrite });
    return id;
  }

  #watch(pending: Pending, remaining = 30000) {
    pending.deadline = (this.#pausedAt ?? this.#clock.now()) + remaining;
    if (this.#pausedAt === undefined)
      pending.timer = this.#clock.setTimeout(() => this.#fail(), remaining);
  }

  pauseReplies() {
    this.#pausedAt = this.#clock.now();
    for (const pending of this.#pending.values()) {
      if (pending.timer !== undefined) this.#clock.clearTimeout(pending.timer);
      pending.timer = undefined;
    }
  }

  resumeReplies() {
    const pausedAt = this.#pausedAt;
    if (pausedAt === undefined) return;
    this.#pausedAt = undefined;
    for (const pending of this.#pending.values()) {
      if (pending.deadline !== undefined)
        this.#watch(pending, Math.max(0, pending.deadline - pausedAt));
    }
  }

  compactionEnded() {
    for (const pending of this.#pending.values()) {
      if (pending.type === "compact" && pending.deadline === undefined) this.#watch(pending);
    }
  }

  cancel(id: string, expires?: number) {
    this.respond(id, { cancelled: true }, expires);
  }

  respond(
    id: string,
    response: { cancelled: true } | { confirmed: boolean } | { value: string },
    expires?: number,
  ) {
    this.#write({
      line: JSON.stringify({ id, type: "extension_ui_response", ...response }) + "\n",
      dialogId: id,
      expires,
    });
  }

  awaitingWrite(dialogId: string) {
    return this.#queue.some((write) => write.dialogId === dialogId);
  }

  #write(write: Write) {
    if (this.#state !== "open") return;
    if (this.#queue.length >= 16) return this.#fail();
    this.#queue.push(write);
    this.#flush();
  }

  #flush() {
    while (!this.#blocked && this.#queue.length) {
      const { line, expires, beforeWrite } = this.#queue.shift()!;
      if (expires !== undefined && this.#clock.now() >= expires) continue;
      if (!this.#input.writable) return this.#fail(true);
      beforeWrite?.();
      if (!this.#input.write(line)) {
        this.#blocked = true;
        this.#input.once("drain", () => {
          this.#clearDrainTimer();
          this.#blocked = false;
          this.#flush();
        });
      }
    }
    if (this.#state === "open" && this.#blocked && this.#drainTimer === undefined)
      this.#drainTimer = this.#clock.setTimeout(() => this.#fail(), 30000);
    if (this.#state === "ending" && !this.#queue.length) {
      this.#state = "closed";
      this.#input.end();
    }
  }

  #clearDrainTimer() {
    if (this.#drainTimer !== undefined) this.#clock.clearTimeout(this.#drainTimer);
    this.#drainTimer = undefined;
  }

  receive(record: Fields): boolean {
    const { id, command } = record;
    if (typeof id !== "string") return false;
    const pending = this.#pending.get(id);
    if (!pending || command !== pending.type || !validReply(pending.type, record)) return false;
    this.discard(id);
    pending.reply(record);
    return true;
  }

  discardWaiting(id: string) {
    if (!this.#queue.some((write) => write.id === id)) return false;
    this.discard(id);
    return true;
  }

  discard(id: string) {
    const pending = this.#pending.get(id);
    this.#pending.delete(id);
    this.#queue = this.#queue.filter((write) => write.id !== id);
    if (pending?.timer !== undefined) this.#clock.clearTimeout(pending.timer);
  }

  #fail(inputEnded = false) {
    this.close();
    this.#failed(inputEnded);
  }

  close(mode: "drain" | "discard" = "discard") {
    this.#state = mode === "drain" ? "ending" : "closed";
    for (const pending of this.#pending.values()) pending.reject?.();
    for (const id of this.#pending.keys()) this.discard(id);
    this.#clearDrainTimer();
    if (mode === "drain") this.#flush();
    else this.#queue = [];
  }

  finishTurn() {
    for (const [id, pending] of this.#pending) {
      if (!pending.reject && pending.type !== "get_commands") this.discard(id);
    }
    if (!this.#pending.size && !this.#queue.length) this.#clearDrainTimer();
  }
}
