import { createHash } from "node:crypto";
import { maxSessionQueue, startsWithCommand } from "@whaleshark/protocol";
import type { AdapterAttachment, AdapterOpenOptions } from "./adapter.ts";
import { piInput } from "./pi-input.ts";
import { fields, type Fields, type PiRpc } from "./pi-rpc.ts";
import { piError } from "./pi-turn.ts";

interface Entry {
  key: string;
  text: string;
  attachments: readonly AdapterAttachment[];
}
interface Delivery {
  key: string;
  id: string;
  message: string;
  queued: boolean;
  seen: boolean;
  inQueue: boolean;
  identified: boolean;
}

function fingerprint(text: string) {
  return createHash("sha256").update(text, "utf16le").digest("hex");
}

function contains(queue: unknown[], message: string) {
  return queue.some((text) => typeof text === "string" && fingerprint(text) === message);
}

function userText(content: unknown) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return;
  let text = "";
  for (const block of content as unknown[]) {
    if (!fields(block)) return;
    if (block.type === "text" && typeof block.text === "string") text += block.text;
    else if (block.type !== "image") return;
  }
  return text;
}

export class PiSteering {
  #waiting: Entry[] = [];
  #current?: Delivery;
  #started = false;
  #ended = false;
  #initial = true;
  #last?: string;
  #queueLength = 0;
  #rpc: PiRpc;
  #output: Pick<AdapterOpenOptions, "report" | "log" | "clean">;
  #images: () => boolean | undefined;
  #extension: (name: string, command: boolean) => boolean | undefined;
  #resume: () => void;
  constructor(
    rpc: PiRpc,
    output: Pick<AdapterOpenOptions, "report" | "log" | "clean">,
    images: () => boolean | undefined,
    extension: (name: string, command: boolean) => boolean | undefined,
    resume: () => void,
  ) {
    this.#rpc = rpc;
    this.#output = output;
    this.#images = images;
    this.#extension = extension;
    this.#resume = resume;
  }

  add(entry: Entry) {
    if (this.#ended || this.#waiting.length + Number(!!this.#current) >= maxSessionQueue) return;
    this.#waiting.push(entry);
    this.flush();
  }

  start() {
    this.#started = true;
    this.flush();
  }

  stop() {
    this.#ended = true;
    this.#waiting = [];
    if (this.#current && this.#rpc.discardWaiting(this.#current.id)) this.#current = undefined;
    return !this.#current ? "empty" : this.#current.queued ? "unconfirmed" : "pending";
  }

  cleared(data: unknown) {
    const current = this.#current;
    if (!current) return true;
    if (
      !current.queued ||
      !fields(data) ||
      !Array.isArray(data.steering) ||
      !contains(data.steering, current.message)
    )
      return false;
    this.#release();
    return true;
  }

  #release() {
    const { key } = this.#current!;
    this.#current = undefined;
    this.#output.report({ type: "message-pending", key, pending: false });
  }

  flush() {
    if (!this.#started || this.#ended || this.#current) return;
    while (this.#waiting.length) {
      const { key, text, attachments } = this.#waiting[0]!;
      const images = this.#images();
      const trimmed = text.trimStart();
      const extension =
        trimmed.startsWith("/") &&
        this.#extension(trimmed.slice(1).split(/\s/, 1)[0]!, startsWithCommand(text));
      if (images === undefined || extension === undefined) return;
      this.#waiting.shift();
      if (extension) continue;
      try {
        this.#rpc.send(
          "steer",
          (record) => this.#reply(record),
          (id) => {
            const input = piInput(id, "steer", text, attachments, images);
            const message = fingerprint(input.message);
            this.#current = {
              key,
              id,
              message,
              queued: false,
              seen: false,
              identified: false,
              inQueue: message === this.#last,
            };
            return input;
          },
          undefined,
          () => this.#output.report({ type: "message-pending", key, pending: true }),
        );
        return;
      } catch (error) {
        this.#output.log(
          piError(
            error instanceof Error ? error.message : undefined,
            this.#output.clean,
            "Pi could not take the steer.",
          ),
        );
      }
    }
  }

  #reply(record: Fields) {
    const current = this.#current;
    if (!current) return;
    if (!record.success) {
      this.#output.log(piError(record.error, this.#output.clean, "Pi refused the steer."));
      this.#release();
    } else if (fields(record.data) && record.data.disposition === "handled") this.#taken();
    else {
      current.queued = true;
      if (current.seen) this.#taken();
    }
    if (this.#ended) this.#resume();
    else this.flush();
  }

  #taken() {
    const { key, message } = this.#current!;
    this.#last = message;
    this.#current = undefined;
    this.#output.report({ type: "message-taken", key });
  }

  observe(record: Fields) {
    const current = this.#current;
    if (record.type === "queue_update" && Array.isArray(record.steering)) {
      const queue = record.steering as unknown[];
      const appended = queue.length === this.#queueLength + 1 ? queue.at(-1) : undefined;
      this.#queueLength = queue.length;
      if (!current) return;
      current.inQueue = contains(queue, current.message);
      if (!current.identified && !current.inQueue && typeof appended === "string") {
        current.message = fingerprint(appended);
        current.inQueue = true;
      }
      if (current.inQueue) {
        current.identified = true;
        current.seen = false;
      }
    }
    if (record.type === "message_update" || record.type === "tool_execution_start")
      this.#initial = false;
    if (record.type !== "message_start" || !fields(record.message)) return;
    const initial = this.#initial;
    this.#initial = false;
    if (initial || !current || current.inQueue || record.message.role !== "user") return;
    const text = userText(record.message.content);
    if (text === undefined || fingerprint(text) !== current.message) return;
    current.seen = true;
    if (current.queued) {
      this.#taken();
      this.flush();
    }
  }
}
