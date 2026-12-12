import { createHash } from "node:crypto";
import { GivenSecrets, secretMark } from "./given-secrets.ts";
import { blockText, isObject, type Fields } from "./acp-updates.ts";

const decode = (text: string) =>
  text.replace(/\\{1,2}u00([0-9a-f]{2})/giu, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)),
  );

type Tail = { text: string; sessionId: string; sessionUpdate: string; messageId?: string };

export class AcpOutput {
  readonly #secret = new GivenSecrets();
  readonly #tails = new Map<string, Tail>();
  #stderr = "";

  constructor(token: string) {
    this.#secret.add(0, token);
  }

  stderr(line: string) {
    const combined = this.#stderr + decode(line.replace(/^stderr: /u, "").replace(/\r$/u, ""));
    const safe = this.#secret.scrub(combined);
    const held = this.#secret.heldTail(safe);
    this.#stderr = held ? Buffer.from(safe.slice(-held), "ascii").toString("ascii") : "";
    return "stderr: " + safe.slice(0, safe.length - held);
  }

  finish(send: (params: unknown) => void) {
    for (const { sessionId, sessionUpdate, messageId, text } of this.#tails.values())
      send({ sessionId, update: { sessionUpdate, messageId, content: { type: "text", text } } });
    this.#tails.clear();
  }

  #piece(params: Fields, update: Fields) {
    const { sessionId } = params;
    const { sessionUpdate, content } = update;
    if (
      typeof sessionId !== "string" ||
      (sessionUpdate !== "agent_message_chunk" && sessionUpdate !== "agent_thought_chunk") ||
      !isObject(content)
    )
      return update;
    const piece = blockText(content);
    if (piece === undefined) return update;
    const messageId = typeof update.messageId === "string" ? update.messageId : undefined;
    const key = createHash("sha256")
      .update(JSON.stringify([sessionId, sessionUpdate, messageId]))
      .digest("hex");
    const combined = (this.#tails.get(key)?.text ?? "") + piece;
    this.#tails.delete(key);
    const safe = this.#secret.scrub(combined);
    const held = this.#secret.heldTail(safe);
    let text = safe.slice(0, safe.length - held);
    if (held) {
      if (this.#tails.size >= 2000 || sessionId.length > 1024 || (messageId?.length ?? 0) > 1024)
        text += secretMark;
      else
        this.#tails.set(key, {
          sessionId,
          sessionUpdate,
          messageId,
          text: Buffer.from(safe.slice(-held), "ascii").toString("ascii"),
        });
    }
    return text === piece ? update : { ...update, content: { type: "text", text } };
  }

  incoming(message: unknown): unknown {
    if (!isObject(message)) return;
    const encoded = JSON.stringify(message);
    const safe = this.#secret.scrub(encoded);
    const decoded = decode(safe);
    if (this.#secret.scrub(decoded) !== decoded) return;
    const { jsonrpc, id, method, params } = message;
    if (safe !== encoded) {
      if (typeof id === "string" && this.#secret.scrub(id) !== id) return;
      if (method === "session/request_permission" || method === "elicitation/create")
        return { jsonrpc, id, method, params: {} };
      if (method === undefined && id !== undefined) {
        if (isObject(message.error)) return JSON.parse(safe) as unknown;
        return {
          jsonrpc,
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
