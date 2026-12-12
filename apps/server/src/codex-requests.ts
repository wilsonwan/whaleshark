import { createHash, randomUUID } from "node:crypto";
import {
  maxItemBytes,
  maxNoticeLength,
  maxToolNameLength,
  type Answer,
} from "@whaleshark/protocol";
import type { AdapterEvent } from "./adapter.ts";
import { maxEarlyNotifications, maxOpenItems } from "./codex-mapping.ts";
import { codexPrompt, codexResult, validId, type Edit } from "./codex-prompts.ts";
import {
  editApproval,
  elicitation,
  supportedRequests,
  userInput,
  isFields,
  type Fields,
  type RpcId,
} from "./codex-rpc.ts";
import { cutString, jsonBytes } from "./item-size.ts";
import { maxOpenRequests, tooManyRequestsText, unshownRequestText } from "./requests.ts";
import { maxSubagents } from "./subagent-progress.ts";

export const threadIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const maxBytes = maxItemBytes * maxOpenRequests;
const overflow = "Codex sent more request data than Whaleshark can keep.";
const collision = "Codex used the same request identifier for different requests.";
const cancel = { action: "cancel", content: null, _meta: null };

interface Sink {
  report(event: AdapterEvent): void;
  log(text: string): void;
  fail(text: string): void;
  send(id: RpcId, result?: Fields): boolean;
}

type Call = {
  thread: string;
  fingerprint: string;
  bytes: number;
} & (
  | { state: "early"; json: string; method: string }
  | { state: "open"; key: string; reply: Parameters<typeof codexResult>[0] }
);

function validThread(value: unknown): value is string {
  return typeof value === "string" && threadIdPattern.test(value);
}

export class CodexRequests {
  #sink: Sink;
  #pending = new Map<RpcId, Call>();
  #settled = new Set<RpcId>();
  #children = new Map<string, string | undefined>();
  #edits = new Map<string, { edit: Edit | null; bytes: number }>();
  #bytes = 0;
  #thread?: string;
  #turn?: string;

  constructor(sink: Sink) {
    this.#sink = sink;
  }

  start(thread: string | undefined) {
    this.#thread = thread;
  }

  running(turn: string) {
    if (this.#thread) this.#turn = turn;
  }

  end() {
    this.#thread = undefined;
    this.#turn = undefined;
    this.#pending.clear();
    this.#settled.clear();
    this.#children.clear();
    this.#edits.clear();
    this.#bytes = 0;
  }

  get retainedBytes() {
    return this.#bytes;
  }

  #send(id: RpcId, result?: Fields) {
    if (!this.#sink.send(id, result)) this.#sink.fail("Codex did not read its answers.");
  }

  #notice(text: string) {
    this.#sink.report({
      type: "item-added",
      key: randomUUID(),
      content: { kind: "notice", text: cutString(text, maxNoticeLength) },
    });
  }

  #remove(id: RpcId, call: Call) {
    this.#pending.delete(id);
    this.#bytes -= call.bytes;
    this.#settled.add(id);
  }

  #withdraw(id: RpcId, call: Call) {
    this.#remove(id, call);
    if (call.state === "open") this.#sink.report({ type: "request-withdrawn", key: call.key });
  }

  #child(thread: unknown) {
    if (
      validThread(thread) &&
      thread !== this.#thread &&
      this.#children.size < maxSubagents &&
      !this.#children.has(thread)
    )
      this.#children.set(structuredClone(thread), undefined);
  }

  observe(method: string, params: Fields) {
    if (!this.#thread || !this.#turn) return;
    const { threadId, thread, turn, requestId, item } = params;
    if (method === "serverRequest/resolved") {
      if (typeof requestId !== "string" && typeof requestId !== "number") return;
      const call = this.#pending.get(requestId);
      if (call && call.thread === threadId && call.state === "open")
        this.#withdraw(requestId, call);
    } else if (
      method === "thread/started" &&
      isFields(thread) &&
      thread.parentThreadId === this.#thread
    ) {
      this.#child(thread.id);
    } else if (
      method === "item/completed" &&
      threadId === this.#thread &&
      params.turnId === this.#turn &&
      isFields(item) &&
      item.type === "collabAgentToolCall" &&
      item.tool === "spawnAgent" &&
      item.status === "completed" &&
      item.senderThreadId === threadId &&
      Array.isArray(item.receiverThreadIds)
    ) {
      for (const id of item.receiverThreadIds) this.#child(id);
    } else if (
      validThread(threadId) &&
      this.#children.has(threadId) &&
      isFields(turn) &&
      validId(turn.id)
    ) {
      if (method === "turn/started" && turn.status === "inProgress")
        this.#children.set(threadId, structuredClone(turn.id));
      if (
        method === "turn/completed" &&
        this.#children.get(threadId) === turn.id &&
        typeof turn.status === "string" &&
        ["completed", "failed", "interrupted"].includes(turn.status)
      ) {
        this.#children.set(threadId, undefined);
        for (const [id, call] of this.#pending)
          if (call.thread === threadId && call.state === "open") this.#withdraw(id, call);
      }
    }
  }

  holdEdit(bytes: number): boolean {
    if (!this.#thread) return false;
    if (this.#bytes + bytes > maxBytes) {
      this.#sink.fail(overflow);
      return false;
    }
    this.#bytes += bytes;
    return true;
  }

  releaseEdit(bytes: number) {
    if (this.#thread) this.#bytes -= bytes;
  }

  edit(id: string, edit: Edit | null | undefined) {
    if (!this.#thread) return;
    const previous = this.#edits.get(id);
    if (previous) {
      this.#bytes -= previous.bytes;
      this.#edits.delete(id);
    }
    if (edit === undefined) return;
    if (this.#edits.size >= maxOpenItems) return this.#sink.fail(overflow);
    const bytes = jsonBytes(edit);
    if (bytes > maxItemBytes || this.#bytes + bytes > maxBytes) {
      this.#edits.set(structuredClone(id), { edit: null, bytes: 0 });
      return;
    }
    this.#edits.set(structuredClone(id), { edit: structuredClone(edit), bytes });
    this.#bytes += bytes;
  }

  receive(id: RpcId, method: string, params: unknown, hold: (length: number) => void): boolean {
    const previous = this.#pending.get(id);
    if (this.#settled.has(id)) return true;
    if (!previous && !supportedRequests.has(method)) return false;
    try {
      const secret =
        method === userInput &&
        isFields(params) &&
        Array.isArray(params.questions) &&
        params.questions.some((q) => isFields(q) && q.isSecret === true);
      const json = JSON.stringify(
        secret && isFields(params)
          ? {
              threadId: params.threadId,
              turnId: params.turnId,
              itemId: params.itemId,
              questions: [{ isSecret: true }],
            }
          : (params ?? null),
      );
      const fingerprint = createHash("sha256").update(method).update(json).digest("hex");
      if (previous) {
        if (previous.fingerprint !== fingerprint) {
          this.end();
          this.#sink.fail(collision);
        }
        return true;
      }
      if (
        !this.#thread ||
        !isFields(params) ||
        !validThread(params.threadId) ||
        (params.threadId !== this.#thread &&
          !this.#children.has(params.threadId) &&
          this.#turn !== undefined)
      ) {
        this.#send(id, method === elicitation ? cancel : undefined);
        return true;
      }
      const bytes = Buffer.byteLength(json);
      if (this.#pending.size >= maxOpenRequests) this.#sink.fail(tooManyRequestsText);
      else if (
        this.#settled.size + this.#pending.size >= maxEarlyNotifications ||
        bytes > maxItemBytes ||
        this.#bytes + bytes > maxBytes
      )
        this.#sink.fail(overflow);
      else {
        this.#bytes += bytes;
        this.#pending.set(id, {
          state: "early",
          thread: structuredClone(params.threadId),
          fingerprint,
          bytes,
          json,
          method,
        });
        if (this.#turn) this.replay(id);
        else hold(json.length);
      }
    } catch {
      this.#sink.fail(unshownRequestText);
    }
    return true;
  }

  replay(id: RpcId) {
    const call = this.#pending.get(id);
    if (!call || call.state !== "early") return;
    const { thread, method, fingerprint } = call;
    const params = JSON.parse(call.json) as Fields;
    const child = thread !== this.#thread;
    const active = child ? this.#children.get(thread) : this.#turn;
    const current = active !== undefined && params.turnId === active;
    if (method === elicitation) {
      this.#remove(id, call);
      this.#send(id, cancel);
      this.#sink.log("Whaleshark cannot show an MCP elicitation from Codex.");
      if (current) {
        const server =
          typeof params.serverName === "string"
            ? cutString(params.serverName.replace(/\p{Cc}/gu, " "), maxToolNameLength)
            : "an MCP server";
        this.#notice(`Whaleshark cannot show the request from ${server}.`);
      }
      return;
    }
    if (!current || !validId(params.itemId)) {
      this.#remove(id, call);
      return this.#send(id);
    }
    const secret =
      method === userInput &&
      Array.isArray(params.questions) &&
      params.questions.some((q) => isFields(q) && q.isSecret === true);
    const edit =
      method === editApproval && !child ? this.#edits.get(params.itemId)?.edit : undefined;
    const prompt = secret ? undefined : codexPrompt(method, params, child, edit);
    if (!prompt || "unsupported" in prompt) {
      this.#remove(id, call);
      this.#send(id);
      return this.#notice(
        secret
          ? "Whaleshark cannot show a secret question from Codex."
          : (prompt?.unsupported ?? unshownRequestText),
      );
    }
    const key = randomUUID();
    const bytes = jsonBytes(prompt.reply);
    this.#bytes += bytes - call.bytes;
    if (bytes > maxItemBytes || this.#bytes > maxBytes) return this.#sink.fail(overflow);
    this.#pending.set(id, {
      state: "open",
      thread,
      fingerprint,
      key,
      bytes,
      reply: structuredClone(prompt.reply),
    });
    this.#sink.report({ type: "request", key, details: prompt.details });
  }

  answer(key: string, answer: Answer) {
    for (const [id, call] of this.#pending) {
      if (call.state !== "open" || call.key !== key) continue;
      const result = codexResult(call.reply, answer);
      if (result === undefined) return;
      this.#remove(id, call);
      this.#send(id, result);
      return;
    }
  }
}
