import type { AdapterEvent } from "./adapter.ts";
import type { SessionClock } from "./timeline.ts";

export const maxSubagents = 64;

export function omissionNotice(count: number) {
  return {
    kind: "notice" as const,
    text: count === 1 ? "1 subagent was omitted." : `${count} subagents were omitted.`,
  };
}

export function omittedSubagents(count: number): AdapterEvent {
  return {
    type: "item-added",
    key: "omitted-subagents",
    content: omissionNotice(count),
    omittedSubagents: count,
  };
}

export class SubagentProgress {
  #clock: SessionClock;
  #next = 0;
  #timer: unknown;
  #pending?: () => void;

  constructor(clock: SessionClock) {
    this.#clock = clock;
  }

  update(send: () => void): void {
    this.#pending = send;
    const delay = this.#next - this.#clock.now();
    if (delay <= 0) this.flush();
    else this.#timer ??= this.#clock.setTimeout(() => this.flush(), delay);
  }

  flush(): void {
    if (!this.#pending) return;
    const send = this.#pending;
    this.cancel();
    this.#next = this.#clock.now() + 2_000;
    send();
  }

  cancel(): void {
    this.#clock.clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#pending = undefined;
  }
}
