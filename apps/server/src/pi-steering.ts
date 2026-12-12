import { createHash } from "node:crypto";
import { maxSessionQueue } from "@whaleshark/protocol";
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
}

function fingerprint(text: string) {
  return createHash("sha256").update(text, "utf16le").digest("hex");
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
  #rpc: PiRpc;
  #output: Pick<AdapterOpenOptions, "report" | "log">;
  #images: () => boolean;
  #extension: (name: string) => boolean;
  #resume: () => void;
  constructor(
    rpc: PiRpc,
    output: Pick<AdapterOpenOptions, "report" | "log">,
    images: () => boolean,
    extension: (name: string) => boolean,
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
    this.#send();
  }

  start() {
    this.#started = true;
    this.#send();
  }

  stop() {
    this.#ended = true;
    this.#waiting = [];
    if (this.#current && this.#rpc.discardWaiting(this.#current.id)) this.#current = undefined;
    return !this.#current ? "empty" : this.#current.queued ? "unconfirmed" : "pending";
  }

  #send() {
    if (!this.#started || this.#ended || this.#current) return;
    while (this.#waiting.length) {
      const { key, text, attachments } = this.#waiting.shift()!;
      if (text.startsWith("/") && this.#extension(text.slice(1).split(/\s/, 1)[0]!)) continue;
      try {
        this.#rpc.send(
          "steer",
          (record) => this.#reply(record),
          (id) => {
            const input = piInput(id, "steer", text, attachments, this.#images());
            const message = fingerprint(input.message);
            this.#current = {
              key,
              id,
              message,
              queued: false,
              seen: false,
              inQueue: message === this.#last,
            };
            return input;
          },
        );
        return;
      } catch (error) {
        this.#output.log(
          piError(
            error instanceof Error ? error.message : undefined,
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
      this.#output.log(piError(record.error, "Pi refused the steer."));
      this.#current = undefined;
    } else if (fields(record.data) && record.data.disposition === "handled") this.#taken();
    else {
      current.queued = true;
      if (current.seen) this.#taken();
    }
    if (this.#ended) this.#resume();
    else this.#send();
  }

  #taken() {
    const { key, message } = this.#current!;
    this.#last = message;
    this.#current = undefined;
    this.#output.report({ type: "message-taken", key });
  }

  observe(record: Fields) {
    const current = this.#current;
    if (record.type === "queue_update" && current && Array.isArray(record.steering)) {
      const queue = record.steering as unknown[];
      current.inQueue = queue.length > 0;
      const text = queue[0];
      if (queue.length === 1 && typeof text === "string") current.message = fingerprint(text);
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
      this.#send();
    }
  }
}
