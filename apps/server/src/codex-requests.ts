import { createHash, randomUUID } from "node:crypto";
import {
  maxItemBytes,
  maxNoticeLength,
  maxToolNameLength,
  type Answer,
} from "@whaleshark/protocol";
import type { AdapterEvent } from "./adapter.ts";
import { maxEarlyNotifications, maxOpenItems } from "./codex-mapping-limits.ts";
import type { TextCleaner } from "./clean-text.ts";
import {
  codexPrompt,
  codexResult,
  elicitationAccepted,
  elicitationCancelled,
  mcpToolCall,
  validId,
  type Edit,
} from "./codex-prompts.ts";
import {
  editApproval,
  elicitation,
  elicitationFields,
  supportedRequests,
  userInput,
  isFields,
  type Fields,
  type RpcId,
} from "./codex-rpc.ts";
import type { FolderOffer, OfferFolder } from "./folder-approvals.ts";
import { jsonBytes } from "./item-size.ts";
import { maxOpenRequests, tooManyRequestsText, unshownRequestText } from "./requests.ts";
import { SessionApprovals } from "./session-approval.ts";
import { maxSubagents } from "./subagent-progress.ts";

export const threadIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const maxBytes = maxItemBytes * maxOpenRequests;
const overflow = "Codex sent more request data than Whaleshark can keep.";
const collision = "Codex used the same request identifier for different requests.";

interface Sink {
  clean: TextCleaner;
  report(event: AdapterEvent): void;
  log(text: string): void;
  fail(text: string): void;
  send(id: RpcId, result?: Fields): boolean;
  /** Whether the tool asks the person itself, so that Codex may call it. */
  asksPerson?(tool: string): boolean;
  mayRemember?(): boolean;
  offerFolder?: OfferFolder;
  accountKey?(): string | undefined;
  readAccount?(): Promise<string | undefined>;
}

type Call = {
  thread: string;
  fingerprint: string;
  bytes: number;
} & (
  | { state: "early"; json: string; method: string; secret: boolean }
  | {
      state: "open";
      key: string;
      editKey?: string;
      reply: Parameters<typeof codexResult>[0];
      remember?: () => void;
      folder?: FolderOffer;
      delivered?: (folder: FolderOffer) => void;
    }
);

export function validThread(value: unknown): value is string {
  return typeof value === "string" && threadIdPattern.test(value);
}

export class CodexRequests {
  #sink: Sink;
  readonly #approvals = new SessionApprovals();
  #pending = new Map<RpcId, Call>();
  #settled = new Map<RpcId, string | null>();
  #children = new Map<string, string | undefined>();
  #edits = new Map<string, { edit: Edit | null; bytes: number }>();
  #steps = new Set<string>();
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

  clearApprovals() {
    this.#approvals.clear();
  }

  end(completed = false) {
    this.#approvals.finish(completed);
    this.#thread = undefined;
    this.#turn = undefined;
    this.#pending.clear();
    this.#children.clear();
    this.#edits.clear();
    this.#steps.clear();
    this.#bytes = 0;
  }

  withdrawAll(completed = false) {
    for (const [id, call] of this.#pending) if (call.state === "open") this.#withdraw(id, call);
    this.end(completed);
  }

  complete(completed: boolean) {
    for (const [id, call] of this.#pending) {
      if (call.state === "early") {
        this.#remove(id, call);
        this.#send(id, call.method === elicitation ? elicitationCancelled : undefined);
      }
    }
    this.withdrawAll(completed);
  }

  active(thread: string, turn: string): boolean {
    return (thread === this.#thread ? this.#turn : this.#children.get(thread)) === turn;
  }

  /** Whether Codex left a step of this turn's conversation to Whaleshark, so its own check did not. */
  handled(item: string): boolean {
    return this.#steps.has(item);
  }

  get retainedBytes() {
    return this.#bytes;
  }

  #send(id: RpcId, result?: Fields) {
    this.#settled.set(id, null);
    if (!result)
      this.#sink.log("Whaleshark refused an unsupported, invalid or inactive Codex request.");
    if (this.#sink.send(id, result)) return true;
    this.#sink.fail("Codex did not read its answers.");
    return false;
  }

  #notice(text: string) {
    this.#sink.report({
      type: "item-added",
      key: randomUUID(),
      content: { kind: "notice", text: this.#sink.clean.cut(text, maxNoticeLength) },
    });
  }

  #remove(id: RpcId, call: Call) {
    this.#pending.delete(id);
    this.#bytes -= call.bytes;
    this.#settled.set(id, call.fingerprint);
  }

  #withdraw(id: RpcId, call: Call) {
    this.#remove(id, call);
    if (call.state === "open") this.#sink.report({ type: "request-withdrawn", key: call.key });
  }

  child(thread: string) {
    if (
      this.#turn &&
      validThread(thread) &&
      thread !== this.#thread &&
      this.#children.size < maxSubagents &&
      !this.#children.has(thread)
    )
      this.#children.set(structuredClone(thread), undefined);
  }

  paired(thread: string, turn: string) {
    if (!this.#turn || this.#children.get(thread) !== undefined) return;
    this.child(thread);
    if (this.#children.has(thread)) this.#children.set(thread, turn);
  }

  forgetChild(thread: string) {
    if (!this.#children.has(thread)) return;
    this.#endChild(thread);
    this.#children.delete(thread);
  }

  #endChild(thread: string) {
    this.#children.set(thread, undefined);
    for (const [id, call] of this.#pending)
      if (call.thread === thread && call.state === "open") this.#withdraw(id, call);
    for (const [key, entry] of this.#edits) {
      if (!key.startsWith(thread + ":")) continue;
      this.#bytes -= entry.bytes;
      this.#edits.delete(key);
    }
  }

  observe(method: string, params: Fields) {
    if (!this.#thread || !this.#turn) return;
    const { threadId, turn, requestId } = params;
    if (method === "serverRequest/resolved") {
      if (typeof requestId !== "string" && typeof requestId !== "number") return;
      const call = this.#pending.get(requestId);
      if (
        call &&
        call.thread === threadId &&
        (call.state === "open" || call.method === elicitation)
      )
        this.#withdraw(requestId, call);
    } else if (validThread(threadId) && this.#children.has(threadId)) {
      if (method === "thread/closed") {
        this.forgetChild(threadId);
        return;
      }
      if (!isFields(turn) || !validId(turn.id)) return;
      const previous = this.#children.get(threadId);
      if (method === "turn/started" && turn.status === "inProgress" && previous !== turn.id) {
        if (previous) this.#endChild(threadId);
        this.#children.set(threadId, structuredClone(turn.id));
      }
      if (
        method === "turn/completed" &&
        previous === turn.id &&
        typeof turn.status === "string" &&
        ["completed", "failed", "interrupted"].includes(turn.status)
      )
        this.#endChild(threadId);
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

  edit(item: string, edit: Edit | null | undefined, thread = this.#thread, start = false) {
    if (!this.#thread || !thread) return;
    const id = thread + ":" + item;
    for (const [rpcId, call] of this.#pending) {
      if (call.state !== "open" || call.editKey !== id) continue;
      this.#withdraw(rpcId, call);
      if (edit !== undefined) this.#send(rpcId);
    }
    const previous = this.#edits.get(id);
    if (previous) {
      if (start) edit = null;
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
    const settled = this.#settled.get(id);
    if (settled === null) return true;
    if (!previous && !supportedRequests.has(method)) return false;
    try {
      const secret =
        method === userInput &&
        isFields(params) &&
        Array.isArray(params.questions) &&
        params.questions.some(
          (q) => isFields(q) && q.isSecret !== undefined && q.isSecret !== false,
        );
      const json = JSON.stringify(
        secret && isFields(params)
          ? {
              threadId: params.threadId,
              turnId: params.turnId,
              itemId: params.itemId,
            }
          : (params ?? null),
      );
      const fingerprint = createHash("sha256").update(method).update(json).digest("hex");
      if (settled !== undefined) {
        if (settled !== fingerprint) this.#send(id);
        return true;
      }
      if (previous) {
        if (previous.fingerprint !== fingerprint) {
          this.end();
          this.#sink.fail(collision);
        }
        return true;
      }
      if (this.#settled.size + this.#pending.size >= maxEarlyNotifications) {
        this.#sink.fail(overflow);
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
        this.#send(id, method === elicitation ? elicitationCancelled : undefined);
        return true;
      }
      const bytes = Buffer.byteLength(json);
      if (this.#pending.size >= maxOpenRequests) this.#sink.fail(tooManyRequestsText);
      else if (bytes > maxItemBytes || this.#bytes + bytes > maxBytes) this.#sink.fail(overflow);
      else {
        this.#bytes += bytes;
        this.#pending.set(id, {
          state: "early",
          secret,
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

  replay(id: RpcId, checked?: { account?: string }) {
    const call = this.#pending.get(id);
    if (!call || call.state !== "early") return;
    const { thread, method, fingerprint, secret } = call;
    const params =
      method === elicitation ? elicitationFields(call.json) : (JSON.parse(call.json) as Fields);
    const child = thread !== this.#thread;
    const current = validId(params.turnId) && this.active(thread, params.turnId);
    if (method === elicitation) {
      const asked = mcpToolCall(params);
      if (!current) {
        this.#remove(id, call);
        return this.#cancelElicitation(id);
      }
      if (asked?.server === "whaleshark" && this.#sink.asksPerson?.(asked.tool)) {
        this.#remove(id, call);
        return this.#send(id, elicitationAccepted);
      }
    } else if (!current || !validId(params.itemId)) {
      this.#remove(id, call);
      return this.#send(id);
    } else if (!child) this.#steps.add(params.itemId);
    const editKey = method === editApproval ? thread + ":" + params.itemId : undefined;
    const edit = editKey ? this.#edits.get(editKey)?.edit : undefined;
    const prompt = secret
      ? undefined
      : codexPrompt(method, params, child, this.#sink.clean, edit, this.#sink.mayRemember?.());
    if (!prompt || "unsupported" in prompt) {
      this.#remove(id, call);
      if (method === elicitation) {
        this.#cancelElicitation(id);
        const server =
          typeof params.serverName === "string"
            ? this.#sink.clean.line(params.serverName, maxToolNameLength)
            : "an MCP server";
        return this.#notice(`Whaleshark cannot show the request from ${server}.`);
      }
      this.#send(id);
      return this.#notice(
        secret
          ? "Whaleshark cannot show a secret question from Codex."
          : (prompt?.unsupported ?? unshownRequestText),
      );
    }
    const sessionKey = "sessionKey" in prompt.reply ? prompt.reply.sessionKey : undefined;
    const turn = this.#approvals.folderTurn();
    const rule = prompt.folderRule;
    if (
      rule &&
      !checked &&
      this.#sink.offerFolder &&
      this.#sink.readAccount &&
      !this.#approvals.allows(sessionKey)
    ) {
      void this.#sink
        .readAccount()
        .then((account) => {
          if (this.#pending.get(id) === call)
            this.replay(id, { account: turn.current() ? account : undefined });
        })
        .catch(() => this.#sink.fail(unshownRequestText));
      return;
    }
    const account = checked ? checked.account : rule && this.#sink.accountKey?.();
    const folder =
      rule && account && prompt.details.kind === "approval"
        ? this.#sink.offerFolder?.(
            { ...rule, key: JSON.stringify([account, rule.key]) },
            prompt.details,
            () =>
              turn.current() &&
              this.#sink.mayRemember?.() !== false &&
              account === this.#sink.accountKey?.(),
          )
        : undefined;
    if (this.#approvals.allows(sessionKey, folder)) {
      this.#remove(id, call);
      return this.#send(id, codexResult(prompt.reply, { kind: "approval", choice: "allow-once" }));
    }
    const key = randomUUID();
    if (folder && prompt.details.kind === "approval") prompt.details.folderChoice = folder.choice;
    const bytes = jsonBytes(prompt.reply) + (folder && rule ? jsonBytes(rule) : 0);
    this.#bytes += bytes - call.bytes;
    if (bytes > maxItemBytes || this.#bytes > maxBytes) return this.#sink.fail(overflow);
    this.#pending.set(id, {
      state: "open",
      thread,
      fingerprint,
      key,
      editKey,
      bytes,
      reply: structuredClone(prompt.reply),
      ...(folder && { folder, delivered: turn.delivered }),
      ...(sessionKey && { remember: this.#approvals.onSuccess(sessionKey) }),
    });
    this.#sink.report({
      type: "request",
      key,
      details: prompt.details,
      ...(folder && { folderEligible: () => this.#pending.has(id) && folder.valid() }),
      ...prompt.context,
    });
  }

  #cancelElicitation(id: RpcId) {
    this.#send(id, elicitationCancelled);
    this.#sink.log("Whaleshark cannot show an MCP elicitation from Codex.");
  }

  answer(key: string, answer: Answer) {
    for (const [id, call] of this.#pending) {
      if (call.state !== "open" || call.key !== key) continue;
      if (answer.kind === "approval" && answer.choice === "allow-folder") {
        if (!call.folder?.valid()) return;
        this.#remove(id, call);
        if (this.#send(id, elicitationAccepted)) call.delivered?.(call.folder);
        return;
      }
      const result = codexResult(call.reply, answer);
      if (result === undefined) return;
      this.#remove(id, call);
      if (this.#send(id, result) && answer.kind === "approval" && answer.choice === "allow-session")
        call.remember?.();
      return;
    }
  }
}
