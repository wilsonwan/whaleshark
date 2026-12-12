import { createHash } from "node:crypto";
import { GivenSecrets, secretMark } from "./given-secrets.ts";
import { blockText, isObject, type Fields } from "./acp-updates.ts";

const decode = (text: string) =>
  text.replace(/\\{1,2}u00([0-9a-f]{2})/giu, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)),
  );

type Prefix = { length: number; escape: string; literal?: string };
type Tail = { prefix: Prefix; sessionId: string; sessionUpdate: string; messageId?: string };

const streamId = (...parts: unknown[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export class AcpOutput {
  readonly #secret = new GivenSecrets();
  readonly #token: string;
  readonly #tails = new Map<string, Tail>();
  readonly #tools = new Map<string, Prefix>();
  #stderr?: Prefix;
  #boundary?: Prefix;
  #active?: string;
  #send?: (params: unknown) => void;
  omitText = false;

  constructor(token: string) {
    this.#secret.add(0, token);
    this.#token = token;
  }

  #prefix(prefix?: Prefix) {
    return prefix ? (prefix.literal ?? this.#token.slice(0, prefix.length)) + prefix.escape : "";
  }

  #read(piece: string, previous?: Prefix) {
    const joined = this.#prefix(previous) + piece;
    const escape = /\\(?:u(?:0(?:0[0-9a-f]?)?)?)?$/iu.exec(joined)?.[0] ?? "";
    const body = joined.slice(0, joined.length - escape.length);
    const decoded = decode(body);
    const safe = this.#secret.scrub(decoded);
    const length = this.#secret.heldTail(safe);
    const prefix: Prefix | undefined = length || escape ? { length, escape } : undefined;
    if (safe !== decoded)
      return { text: safe.slice(0, safe.length - length), prefix, matched: true };
    let end = body.length;
    if (length && body !== decoded) {
      for (let i = 0; i < length; i++) {
        const escaped = /\\{1,2}u00[0-9a-f]{2}$/iu.exec(body.slice(Math.max(0, end - 7), end));
        end -= escaped?.[0].length ?? 1;
      }
      if (prefix && body.length - end + escape.length <= 42)
        prefix.literal = Buffer.from(body.slice(end), "ascii").toString("ascii");
    } else end -= length;
    return { text: body.slice(0, end), prefix, matched: false };
  }

  stderr(line: string) {
    const { text, prefix } = this.#read(
      line.replace(/^stderr: /u, "").replace(/\r$/u, ""),
      this.#stderr,
    );
    this.#stderr = prefix;
    return "stderr: " + (prefix ? "" : text);
  }

  begin(sessionId: string, send: (params: unknown) => void) {
    if (this.#active === sessionId) return;
    this.#tails.clear();
    this.#active = sessionId;
    this.#send = send;
  }

  #flush(tail: Tail, send: (params: unknown) => void) {
    const { sessionId, sessionUpdate, messageId, prefix } = tail;
    this.#boundary = { length: prefix.length, escape: prefix.escape };
    send({
      sessionId,
      update: { sessionUpdate, messageId, content: { type: "text", text: this.#prefix(prefix) } },
    });
  }

  finish(send: (params: unknown) => void) {
    for (const tail of this.#tails.values()) this.#flush(tail, send);
    this.#tails.clear();
    this.#active = undefined;
    this.#send = undefined;
  }

  #full() {
    return this.#tails.size + this.#tools.size >= 2000;
  }

  #tool(sessionId: string, update: Fields) {
    const { toolCallId } = update;
    if (typeof toolCallId !== "string") return update;
    const result = { ...update };
    const group = streamId(sessionId, toolCallId);
    for (const field of ["rawInput", "rawOutput", "content"]) {
      const value = update[field];
      if (value === undefined) continue;
      let index = 0;
      let changed = false;
      const encoded = JSON.stringify(value, (name, part: unknown) => {
        if (typeof part !== "string" || (field === "content" && name === "type")) return part;
        const key = group + field + index++;
        const previous = this.#tools.get(key);
        this.#tools.delete(key);
        const { matched, prefix } = this.#read(part, previous);
        if (prefix) {
          if (this.#full()) {
            changed = true;
            return secretMark;
          }
          this.#tools.set(key, prefix);
          if (
            (field !== "rawInput" || update.sessionUpdate === "tool_call_update") &&
            update.status !== "completed" &&
            update.status !== "failed"
          ) {
            changed = true;
            return secretMark;
          }
        }
        if (matched) {
          changed = true;
          return secretMark;
        }
        return part;
      });
      if (changed) {
        result[field] = JSON.parse(encoded) as unknown;
        result.sensitive = true;
      }
    }
    return result;
  }

  #completes(prefix: Prefix, piece: string) {
    return decode(this.#prefix(prefix) + piece.slice(0, this.#token.length * 7)).startsWith(
      this.#token,
    );
  }

  #piece(params: Fields, update: Fields) {
    const { sessionId } = params;
    const { sessionUpdate, content } = update;
    if (typeof sessionId !== "string" || typeof sessionUpdate !== "string") return update;
    const messageId = typeof update.messageId === "string" ? update.messageId : undefined;
    const key = streamId(sessionId, sessionUpdate, messageId);
    const piece =
      (sessionUpdate === "agent_message_chunk" || sessionUpdate === "agent_thought_chunk") &&
      isObject(content)
        ? blockText(content)
        : undefined;
    let previous = this.#tails.get(key)?.prefix;
    if (this.#active === sessionId && this.#send) {
      for (const [id, tail] of this.#tails) {
        if (tail.sessionId === sessionId && id !== key) {
          this.#tails.delete(id);
          if (
            piece !== undefined &&
            (this.#completes(tail.prefix, piece) ||
              !this.#read(piece.slice(0, this.#token.length * 7), tail.prefix).text)
          )
            previous = tail.prefix;
          else this.#flush(tail, this.#send);
        }
      }
    }
    if (sessionUpdate === "tool_call" || sessionUpdate === "tool_call_update")
      return this.#tool(sessionId, update);
    if (piece === undefined) return update;
    this.#tails.delete(key);
    const boundary = this.#boundary;
    this.#boundary = undefined;
    const continued = boundary && this.#completes(boundary, piece);
    if (boundary && !continued) {
      const check = this.#read(piece, boundary);
      if (!check.text) this.#boundary = check.prefix;
    }
    const part = this.#read(piece, continued ? boundary : previous);
    const { prefix } = part;
    let { text } = part;
    this.omitText = !!prefix;
    if (prefix) {
      if (this.#full() || sessionId.length > 1024 || (messageId?.length ?? 0) > 1024)
        text += secretMark;
      else this.#tails.set(key, { sessionId, sessionUpdate, messageId, prefix });
    }
    return text === piece ? update : { ...update, content: { type: "text", text } };
  }

  incoming(message: unknown): unknown {
    this.omitText = false;
    if (!isObject(message)) return;
    const encoded = JSON.stringify(message);
    const safe = this.#secret.scrub(encoded);
    const decoded = decode(safe);
    if (this.#secret.scrub(decoded) !== decoded) return;
    const { jsonrpc, id, method, params } = message;
    if (safe !== encoded) {
      if (typeof id === "string" && this.#secret.scrub(id) !== id) return;
      if (method === "session/request_permission" || method === "elicitation/create") {
        if (jsonrpc !== "2.0" || (typeof id !== "string" && !Number.isSafeInteger(id))) return;
        return { jsonrpc: "2.0", id, method, params: {} };
      }
      if (method === undefined && Number.isSafeInteger(id)) {
        if (jsonrpc === "2.0" && isObject(message.error)) return JSON.parse(safe) as unknown;
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32603, message: "The agent returned private data." },
        };
      }
      if (method !== "session/update" || !isObject(params) || !isObject(params.update)) return;
      const { update } = params;
      if (
        [params.sessionId, update.toolCallId, update.messageId, update.sessionId].some(
          (value) => typeof value === "string" && this.#secret.scrub(value) !== value,
        )
      )
        return;
      const clean = JSON.parse(safe) as { params: { update: Fields } };
      if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update")
        clean.params.update = { ...clean.params.update, sensitive: true };
      else if (
        !["agent_message_chunk", "agent_thought_chunk", "notice"].includes(
          String(update.sessionUpdate),
        )
      )
        return;
      message = clean;
    }
    if (
      isObject(message) &&
      method === "session/update" &&
      isObject(message.params) &&
      isObject(message.params.update)
    )
      return {
        ...message,
        params: { ...message.params, update: this.#piece(message.params, message.params.update) },
      };
    return message;
  }
}
