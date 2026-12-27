import { randomUUID } from "node:crypto";
import { maxSessionQueue, startsWithCommand } from "@whaleshark/protocol";
import type { AdapterAttachment, AdapterOpenOptions } from "./adapter.ts";
import { fields, OpenCodeError, type OpenCodeHttp } from "./opencode-http.ts";
import { openCodeInput } from "./opencode-input.ts";

const uncertain = "OpenCode could not confirm delivery of a steered message.";
const owned = /^msg_ws_[0-9a-f]{32}_[1-9]\d{0,15}$/;

async function inbox(http: OpenCodeHttp, session: string) {
  const reply = await http.get(`/session/${session}/inbox`);
  if (!fields(reply) || !Array.isArray(reply.data)) throw new OpenCodeError(uncertain);
  const pending = new Set<string>();
  for (const item of reply.data as unknown[]) {
    if (
      !fields(item) ||
      item.sessionID !== session ||
      typeof item.id !== "string" ||
      item.id.length > 1024
    )
      throw new OpenCodeError(uncertain);
    if (owned.test(item.id)) pending.add(item.id);
  }
  return pending;
}

export async function clearOpenCodeInbox(http: OpenCodeHttp, session: string) {
  const pending = await inbox(http, session);
  if (pending.size > maxSessionQueue) throw new OpenCodeError(uncertain);
  for (const id of pending) await http.empty(`/session/${session}/inbox/${id}`);
  if (pending.size && (await inbox(http, session)).size) throw new OpenCodeError(uncertain);
}

export class OpenCodeSteering {
  #prefix = "msg_ws_" + randomUUID().replaceAll("-", "") + "_";
  #count = 0;
  #pending = new Map<string, { key: string; delivered: boolean; accepted: boolean }>();
  #waiting = 0;
  #submitting?: string;
  #tail = Promise.resolve();
  #closed = false;
  #http: OpenCodeHttp;
  #session: string;
  #sink: AdapterOpenOptions;
  #images: () => Promise<void>;
  #refresh: () => Promise<void> | undefined;
  #command: (text: string) => boolean;
  #failed: (error: unknown) => void;

  constructor(
    http: OpenCodeHttp,
    session: string,
    sink: AdapterOpenOptions,
    images: () => Promise<void>,
    refresh: () => Promise<void> | undefined,
    command: (text: string) => boolean,
    failed: (error: unknown) => void,
  ) {
    this.#http = http;
    this.#session = session;
    this.#sink = sink;
    this.#images = images;
    this.#refresh = refresh;
    this.#command = command;
    this.#failed = failed;
  }

  owns(id: unknown): id is string {
    return (
      typeof id === "string" &&
      id.startsWith(this.#prefix) &&
      owned.test(id) &&
      Number(id.slice(this.#prefix.length)) <= this.#count
    );
  }
  delivered(id: unknown) {
    if (!this.owns(id)) return;
    const entry = this.#pending.get(id);
    if (!entry) return;
    entry.delivered = true;
    this.#flush();
  }
  #flush() {
    for (const [id, entry] of this.#pending) {
      if (!entry.delivered) break;
      this.#pending.delete(id);
      this.#sink.report({ type: "message-taken", key: entry.key });
    }
  }
  #untaken(id: string) {
    const entry = this.#pending.get(id);
    if (!entry) return;
    this.#pending.delete(id);
    this.#sink.report({ type: "message-pending", key: entry.key, pending: false });
    this.#flush();
  }
  add(key: string, text: string, attachments: readonly AdapterAttachment[]) {
    if (this.#closed || this.#pending.size + this.#waiting >= maxSessionQueue) return;
    this.#waiting++;
    this.#tail = this.#tail
      .then(async () => {
        if (this.#closed) return;
        const id = this.#prefix + ++this.#count;
        let body;
        try {
          body = openCodeInput(id, text, attachments, undefined, true);
          if (attachments.some((a) => a.kind === "image")) await this.#images();
        } catch (error) {
          this.#waiting--;
          this.#sink.log(
            error instanceof OpenCodeError
              ? error.message
              : "OpenCode could not read a steered message.",
          );
          return;
        }
        if (this.#closed) return;
        if (startsWithCommand(text)) {
          let refresh;
          while ((refresh = this.#refresh())) await refresh;
        }
        if (this.#closed || this.#command(text)) {
          this.#waiting--;
          return;
        }
        this.#waiting--;
        const entry = { key, delivered: false, accepted: false };
        this.#pending.set(id, entry);
        this.#sink.report({ type: "message-pending", key, pending: true });
        this.#submitting = id;
        try {
          const reply = await this.#http.post(`/session/${this.#session}/prompt`, body);
          const data = fields(reply) ? reply.data : undefined;
          if (
            !fields(data) ||
            data.id !== id ||
            data.sessionID !== this.#session ||
            data.type !== "user" ||
            data.delivery !== "steer"
          )
            throw new OpenCodeError(uncertain);
          entry.accepted = true;
        } catch (error) {
          if (error instanceof OpenCodeError && [400, 403, 409, 413, 422].includes(error.status)) {
            if (!entry.delivered) this.#untaken(id);
            this.#sink.log("OpenCode refused a steered message.");
            return;
          }
          throw error;
        } finally {
          this.#submitting = undefined;
        }
      })
      .catch((error: unknown) => {
        this.#closed = true;
        void this.stop().then(() => this.#failed(error), this.#failed);
      });
  }

  #clearing?: Promise<void>;
  stop() {
    this.#closed = true;
    return (this.#clearing ??= this.#clear());
  }
  async #clear() {
    const path = "/session/" + this.#session;
    // A cancellation sent before the POST reaches the inbox is a no-op. Repeat it after the reply.
    if (this.#submitting) {
      for (const [id, entry] of this.#pending)
        if (!entry.delivered) await this.#http.empty(path + "/inbox/" + id).catch(() => {});
    }
    await this.#tail;
    let failed = false;
    const cancelled: string[] = [];
    for (const [id, entry] of this.#pending) {
      if (entry.delivered) continue;
      let removed = true;
      try {
        await this.#http.empty(path + "/inbox/" + id);
      } catch {
        removed = false;
      }
      // DELETE also succeeds if delivery won the race. A delivered user message is in history.
      try {
        const reply = await this.#http.get(path + "/message/" + id);
        if (
          !fields(reply) ||
          !fields(reply.data) ||
          reply.data.id !== id ||
          (reply.data.sessionID !== undefined && reply.data.sessionID !== this.#session) ||
          reply.data.type !== "user"
        )
          throw new OpenCodeError(uncertain);
        this.delivered(id);
      } catch (error) {
        if (entry.delivered) continue;
        if (removed && entry.accepted && error instanceof OpenCodeError && error.status === 404)
          cancelled.push(id);
        else failed = true;
      }
    }
    if (cancelled.length) {
      const remaining = await inbox(this.#http, this.#session);
      for (const id of cancelled) {
        if (remaining.has(id)) failed = true;
        else if (!this.#pending.get(id)?.delivered) this.#untaken(id);
      }
    }
    for (const [id, entry] of this.#pending) if (!entry.delivered) this.#pending.delete(id);
    this.#flush();
    if (failed) throw new OpenCodeError(uncertain);
  }
}
