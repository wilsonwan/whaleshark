import { createHash } from "node:crypto";
import { GivenSecrets, secretMark } from "./given-secrets.ts";
import { blockText, isObject, type Fields } from "./acp-updates.ts";
import {
  decodeEscapes as decode,
  shortestHiddenStart,
  SplitToken,
  type TokenTail,
} from "./split-token.ts";

const maxToolTails = 2000;

type Prefix = { length: number; escape: string; literal?: string };
type Source = { sessionUpdate: string; messageId?: string; length: number };
type Tail = { prefix: Prefix; sessionId: string; sources: Source[] };

const streamId = (...parts: unknown[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export class AcpOutput {
  readonly #secret = new GivenSecrets();
  readonly #token: string;
  readonly #tails = new Map<string, Tail>();
  readonly #split: SplitToken;
  readonly #tools = new Map<string, TokenTail[]>();
  #lastTool: TokenTail[] = [];
  #stderr: TokenTail[] = [];
  #boundary?: Prefix;
  #active?: string;
  #send?: (params: unknown) => void;
  omitText = false;

  constructor(token: string) {
    this.#secret.add(0, token);
    this.#token = token;
    this.#split = new SplitToken(token);
  }

  #prefix(prefix?: Prefix) {
    return prefix ? (prefix.literal ?? this.#token.slice(0, prefix.length)) + prefix.escape : "";
  }

  #read(piece: string, previous?: Prefix, live = false) {
    const joined = this.#prefix(previous) + piece;
    const escape = /\\(?:u(?:0(?:0[0-9a-f]?)?)?)?$/iu.exec(joined)?.[0] ?? "";
    const body = joined.slice(0, joined.length - escape.length);
    const decoded = decode(body);
    const safe = this.#secret.scrub(decoded);
    const length = this.#secret.heldTail(safe);
    const prefix: Prefix | undefined = length || escape ? { length, escape } : undefined;
    if (safe !== decoded) {
      const start = safe.indexOf(secretMark);
      let text = safe.slice(0, safe.length - length);
      let released = start;
      if (live && body !== decoded && start > 0) {
        released = 0;
        for (let i = 0; i < start; i++)
          released +=
            /^\\{1,2}u00[0-9a-f]{2}/iu.exec(body.slice(released, released + 7))?.[0].length ?? 1;
        text = body.slice(0, released) + text.slice(start);
      }
      return { text, prefix, matched: true, released };
    }
    let end = body.length;
    if (length && body !== decoded) {
      for (let i = 0; i < length; i++) {
        const escaped = /\\{1,2}u00[0-9a-f]{2}$/iu.exec(body.slice(Math.max(0, end - 7), end));
        end -= escaped?.[0].length ?? 1;
      }
      if (prefix && (live || body.length - end + escape.length <= 42))
        prefix.literal = Buffer.from(body.slice(end), "ascii").toString("ascii");
    } else end -= length;
    return { text: body.slice(0, end), prefix, matched: false, released: end };
  }

  stderr(line: string) {
    const piece = line.replace(/^stderr: /u, "").replace(/\r$/u, "");
    const decoded = decode(piece);
    const safe = this.#secret.scrub(decoded);
    const text = safe === decoded ? piece : safe;
    const { tails, hide } = this.#split.read(text, this.#stderr);
    this.#stderr = tails;
    if (tails.some(({ length }) => length >= shortestHiddenStart)) return "stderr: ";
    return "stderr: " + (hide ? secretMark : text);
  }

  begin(sessionId: string, send: (params: unknown) => void) {
    if (this.#active === sessionId) return;
    this.#tails.clear();
    this.#active = sessionId;
    this.#send = send;
  }

  #release(tail: Tail, count: number, send: (params: unknown) => void) {
    const text = this.#prefix(tail.prefix);
    let start = 0;
    while (tail.sources.length && start < count) {
      const source = tail.sources[0]!;
      const { sessionUpdate, messageId } = source;
      const end = Math.min(count, start + source.length);
      send({
        sessionId: tail.sessionId,
        update: {
          sessionUpdate,
          messageId,
          content: { type: "text", text: text.slice(start, end) },
        },
      });
      source.length -= end - start;
      if (!source.length) tail.sources.shift();
      start = end;
    }
    return start;
  }

  #flush(tail: Tail, send: (params: unknown) => void) {
    const { prefix } = tail;
    this.#boundary = { length: prefix.length, escape: prefix.escape };
    this.#release(tail, this.#prefix(prefix).length, send);
  }

  finish(send: (params: unknown) => void) {
    for (const tail of this.#tails.values()) this.#flush(tail, send);
    this.#tails.clear();
    this.#active = undefined;
    this.#send = undefined;
  }

  #full() {
    return this.#tails.size >= 2000;
  }

  #remember(key: string, tails: TokenTail[]) {
    this.#tools.delete(key);
    if (!tails.length) return;
    if (this.#tools.size >= maxToolTails) this.#tools.delete(this.#tools.keys().next().value!);
    this.#tools.set(key, tails);
  }

  #tool(sessionId: string, update: Fields) {
    const { toolCallId } = update;
    if (typeof toolCallId !== "string") return update;
    const result = { ...update };
    const group = streamId(sessionId, toolCallId);
    const completed = update.status === "completed" || update.status === "failed";
    const nextGroup = completed ? streamId(sessionId) : group;
    const boundary = this.#prefix(this.#boundary);
    const before = [...this.#lastTool, ...this.#split.read(boundary, []).tails];
    const seen = new Map<string, TokenTail>();
    let last: TokenTail[] | undefined;
    for (const field of ["rawInput", "rawOutput", "content"]) {
      const value = update[field];
      if (value === undefined) continue;
      let index = 0;
      let changed = false;
      const encoded = JSON.stringify(value, (name, part: unknown) => {
        if (typeof part !== "string" || (field === "content" && name === "type")) return part;
        const slot = field + index++;
        const key = group + slot;
        const next = nextGroup + slot;
        const { tails, hide } = this.#split.read(part, [
          ...before,
          ...(last ?? []),
          ...(this.#tools.get(key) ?? []),
          ...(this.#tools.get(next) ?? []),
        ]);
        this.#tools.delete(key);
        this.#remember(next, tails);
        for (const tail of tails) seen.set(tail.length + tail.escape, tail);
        if (!last || name !== "type") last = tails;
        if (hide) {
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
    if (last) this.#lastTool = [...seen.values()];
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
    const send = this.#active === sessionId ? this.#send : undefined;
    const key = send ? streamId(sessionId) : streamId(sessionId, sessionUpdate, messageId);
    const piece =
      (sessionUpdate === "agent_message_chunk" || sessionUpdate === "agent_thought_chunk") &&
      isObject(content)
        ? blockText(content)
        : undefined;
    const previous = this.#tails.get(key);
    if (previous && send && piece === undefined) {
      this.#tails.delete(key);
      this.#flush(previous, send);
    }
    if (sessionUpdate === "tool_call" || sessionUpdate === "tool_call_update")
      return this.#tool(sessionId, update);
    if (piece === undefined) return update;
    this.#tails.delete(key);
    const boundary = this.#boundary;
    this.#boundary = undefined;
    const afterTool = this.#split.follow(piece, this.#lastTool);
    if (afterTool.hide) {
      this.#lastTool = this.#split.read(piece, this.#lastTool).tails;
      return { ...update, content: { type: "text", text: secretMark } };
    }
    this.#lastTool = afterTool.tails;
    const continued = boundary && this.#completes(boundary, piece);
    if (boundary && !continued) {
      const check = this.#read(piece, boundary);
      if (!check.text) this.#boundary = check.prefix;
    }
    const part = this.#read(piece, continued ? boundary : previous?.prefix, !!send);
    const { prefix } = part;
    let { text } = part;
    const sources = previous?.sources ?? [];
    const last = sources.at(-1);
    if (last && last.messageId === messageId && last.sessionUpdate === sessionUpdate) sources.pop();
    if (previous && send && !continued && sources.length) {
      text = text.slice(this.#release(previous, part.released, send));
    }
    this.omitText = !!prefix;
    if (prefix) {
      if (this.#full() || sessionId.length > 1024 || (messageId?.length ?? 0) > 1024)
        text += secretMark;
      else {
        if (part.matched || continued) sources.length = 0;
        const held = sources.reduce((total, source) => total + source.length, 0);
        const length = this.#prefix(prefix).length - held;
        if (length) sources.push({ sessionUpdate, messageId, length });
        this.#tails.set(key, { sessionId, prefix, sources });
      }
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
