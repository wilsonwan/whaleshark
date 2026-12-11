import type { SessionClock } from "../timeline.ts";

/** Why the endpoint refused a request: a row of its checks. */
export type RefusalReason =
  | "host"
  | "origin"
  | "path"
  | "method"
  | "token"
  | "session"
  | "type"
  | "size";

const reasonTexts: Record<RefusalReason, string> = {
  host: "a foreign Host",
  origin: "an Origin header",
  path: "another path",
  method: "another method",
  token: "a token that is not live",
  session: "an MCP session of another token",
  type: "a body that is not JSON",
  size: "a body over 256 KiB",
};

export const refusalLogMs = 60_000;

/** Counts refused requests, and logs at most one line a minute that says how many and why. */
export class Refusals {
  #counts = new Map<RefusalReason, number>();
  #timer: unknown;
  #options: { clock: SessionClock; log: (line: string) => void };

  constructor(options: { clock: SessionClock; log: (line: string) => void }) {
    this.#options = options;
  }

  count(reason: RefusalReason): void {
    this.#counts.set(reason, (this.#counts.get(reason) ?? 0) + 1);
    this.#timer ??= this.#options.clock.setTimeout(() => this.#flush(), refusalLogMs);
  }

  stop(): void {
    this.#options.clock.clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #flush(): void {
    this.#timer = undefined;
    const counts = [...this.#counts];
    this.#counts.clear();
    const total = counts.reduce((sum, [, count]) => sum + count, 0);
    const reasons = counts.map(([reason, count]) => `${count} for ${reasonTexts[reason]}`);
    this.#options.log(
      `The tools endpoint refused ${total} ${total === 1 ? "request" : "requests"} in the last minute: ${reasons.join(", ")}`,
    );
  }
}
