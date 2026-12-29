import type { PermissionMode } from "@whaleshark/protocol";
import { randomBytes } from "node:crypto";
import { readId } from "./acp-answers.ts";
import type { AdapterOpenOptions, AdapterSession, ModelSwitch, ModeSwitch } from "./adapter.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { isObject } from "./acp-updates.ts";
import type { SessionClock } from "./timeline.ts";

export function advertised(result: unknown, method: string) {
  if (!isObject(result) || !Array.isArray(result.authMethods)) return false;
  let found = false;
  for (const entry of result.authMethods) {
    if (!isObject(entry) || readId(entry.id) !== method) continue;
    if (found || (entry.type !== undefined && entry.type !== "agent")) return false;
    found = true;
  }
  return found;
}

export function authentication(hooks: AcpHooks) {
  return { methodId: hooks.authMethod, ...(hooks.authMeta && { _meta: hooks.authMeta }) };
}

export type OpeningInput =
  | { type: "initialize"; result: unknown }
  | { type: "notification"; method: string; params: unknown; early: boolean }
  | { type: "reply"; sessionId: string; result: unknown };

export const refusalReasons = [
  "mode-other",
  "mismatch",
  "late",
  "missing",
  "ended",
  "malformed",
  "differing",
] as const;
export type OpeningRefusal = (typeof refusalReasons)[number];

export interface OpeningHooks {
  args(mode: PermissionMode): readonly string[];
  metadata(id: string, mode: PermissionMode): Record<string, unknown>;
  evidence(
    id: string,
    mode: PermissionMode,
    reported: (policy: string) => void,
    refused?: (reason: OpeningRefusal) => void,
  ): (input: OpeningInput) => "accepted" | "refused" | "waiting" | "ignored" | "signed-out";
}

export class AcpOpening {
  readonly id = randomBytes(24).toString("hex");
  readonly metadata: Record<string, unknown>;
  readonly #judge: ReturnType<OpeningHooks["evidence"]>;
  readonly #clock: SessionClock;
  #resolve: () => void = () => {};
  readonly #done = new Promise<void>((resolve) => (this.#resolve = resolve));
  #deadline = 0;
  #timer?: unknown;
  #state: "waiting" | "accepted" | "refused" | "signed-out" = "waiting";

  #reason?: OpeningRefusal;
  #policy = "no policy";
  #pending: string | undefined;

  constructor(hooks: OpeningHooks, clock: SessionClock, mode: PermissionMode) {
    this.metadata = hooks.metadata(this.id, mode);
    this.#judge = hooks.evidence(
      this.id,
      mode,
      (policy) => {
        this.#policy = policy;
      },
      (reason) => {
        this.#reason ??= reason;
      },
    );
    this.#clock = clock;
  }

  get late() {
    return this.#clock.now() > this.#deadline;
  }

  get remaining() {
    return Math.max(0, this.#deadline - this.#clock.now());
  }

  get policy() {
    return this.#policy;
  }

  get reason() {
    return this.#reason;
  }

  get state() {
    return this.#state;
  }

  begin(limit: number, expire: () => void) {
    this.#deadline = this.#clock.now() + limit;
    this.#timer = this.#clock.setTimeout(() => {
      this.refuse("missing");
      expire();
    }, limit + 1);
  }

  refuse(reason: OpeningRefusal = "malformed") {
    this.#reason ??= reason;
    this.#state = "refused";
    this.finish();
  }

  finish() {
    if (this.#timer !== undefined) this.#clock.clearTimeout(this.#timer);
    this.#resolve();
  }

  observe(input: OpeningInput) {
    const verdict = this.#judge(input);
    if (verdict === "ignored") return false;
    if (this.#state === "refused" || this.#state === "signed-out") return true;
    if (
      input.type !== "initialize" &&
      ((input.type === "notification" && input.early) || (this.#state === "waiting" && this.late))
    ) {
      this.#reason = input.type === "notification" && input.early ? "mismatch" : "late";
      this.refuse();
    } else if (verdict !== "waiting") {
      this.#state = verdict;
      this.finish();
    }
    if (input.type === "notification" && this.#state !== "refused")
      this.#pending = JSON.stringify({
        jsonrpc: "2.0",
        method: input.method,
        params: input.params,
      });
    return true;
  }

  confirmedEvent() {
    if (this.state !== "accepted") return;
    const event = this.#pending;
    this.#pending = undefined;
    return event;
  }

  async wait() {
    await this.#done;
  }
}

type Launch = AdapterSession & { prepare(): Promise<Error | undefined> };

export function launchSession(
  open: AdapterOpenOptions,
  create: (options: AdapterOpenOptions) => Launch,
): AdapterSession {
  let reference = open.reference;
  let tools = open.tools;
  let mode = open.mode;
  let { model, thinkingLevel } = open;
  let changing: Promise<ModelSwitch> | undefined;
  let closing = false;
  let switching: Promise<ModeSwitch> | undefined;
  let replacing = false;
  let running: Promise<void> | undefined;
  let finish: (() => void) | undefined;
  const launch = () =>
    create({
      ...open,
      tools,
      mode,
      model,
      thinkingLevel,
      reference,
      report(event) {
        if (event.type === "reference") reference = event.reference;
        if (event.type === "turn-ended" || event.type === "exited") {
          finish?.();
          running = undefined;
          if (event.type === "exited" && replacing && !closing) return;
        }
        open.report(event);
      },
    });
  let current = launch();
  let started = false;
  const failed = { outcome: "failed", text: "The session could not change its mode." } as const;
  async function replace(next: PermissionMode): Promise<ModeSwitch> {
    if (changing) await changing;
    if (running) await running;
    if (closing || current.closing || !reference) return failed;
    replacing = true;
    await current.close();
    if (closing) return failed;
    mode = next;
    tools = open.renewTools?.();
    current = launch();
    const error = await current.prepare();
    if (closing) return failed;
    if (!error && !current.closing) return { outcome: "switched" };
    await current.close();
    if (closing) return failed;
    closing = true;
    const text = error?.message ?? failed.text;
    open.report({ type: "exited", code: null, signal: null, notice: text });
    return { outcome: "failed", text };
  }
  return {
    replacesProcessOnModeChange: true,
    get closing() {
      return closing || (!replacing && current.closing);
    },
    async startTurn(text, attachments, messageStart, restartContext) {
      if (switching) {
        const result = await switching;
        if (result.outcome !== "switched") throw new Error(result.text);
      }
      if (closing) return;
      started = true;
      running = new Promise<void>((resolve) => {
        finish = resolve;
      });
      try {
        await current.startTurn(text, attachments, messageStart, restartContext);
      } catch (error) {
        finish?.();
        running = undefined;
        throw error;
      }
    },
    interrupt: () => current.interrupt(),
    compact: () => current.compact(),
    answer: (key, answer) => current.answer(key, answer),
    steer: (key, text, attachments) => current.steer(key, text, attachments),
    async setModel(next, level) {
      if (switching) {
        const result = await switching;
        if (result.outcome !== "switched") return result;
      }
      if (closing || current.closing || changing) return failed;
      changing = current.setModel(next, level);
      try {
        const result = await changing;
        if (result.outcome === "switched") {
          model = next;
          thinkingLevel = level;
        }
        return result;
      } finally {
        changing = undefined;
      }
    },
    async setMode(next): Promise<ModeSwitch> {
      if (closing || switching || current.closing) return failed;
      if (next === mode) return { outcome: "switched" };
      if (!started) {
        const result = await current.setMode(next);
        if (result.outcome === "switched") mode = next;
        return result;
      }
      switching = replace(next);
      try {
        return await switching;
      } finally {
        switching = undefined;
        replacing = false;
      }
    },
    close() {
      closing = true;
      return current.close();
    },
  };
}
