import { randomBytes } from "node:crypto";
import { readId } from "./acp-answers.ts";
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
  "mode-auto",
  "mode-other",
  "mismatch",
  "late",
  "missing",
  "malformed",
  "differing",
] as const;
export type OpeningRefusal = (typeof refusalReasons)[number];

export interface OpeningHooks {
  metadata(id: string): Record<string, unknown>;
  evidence(
    id: string,
    refused?: (reason: OpeningRefusal) => void,
  ): (
    input: OpeningInput,
  ) => "accepted" | "refused" | "waiting" | "wait-without-writing" | "ignored" | "signed-out";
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
  #silent = false;
  #pending: string | undefined;

  constructor(hooks: OpeningHooks, clock: SessionClock) {
    this.metadata = hooks.metadata(this.id);
    this.#judge = hooks.evidence(this.id, (reason) => {
      if (!this.#reason || this.#reason === "mode-auto") this.#reason = reason;
    });
    this.#clock = clock;
  }

  get canWrite() {
    return !this.#silent && this.#state !== "refused";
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
    if (!this.#reason || this.#reason === "mode-auto") this.#reason = reason;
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
      ((input.type === "notification" && input.early) ||
        (this.#state === "waiting" && this.#clock.now() > this.#deadline))
    ) {
      this.#reason = input.type === "notification" && input.early ? "mismatch" : "late";
      this.refuse();
    } else if (verdict === "wait-without-writing") {
      this.#silent = true;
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
