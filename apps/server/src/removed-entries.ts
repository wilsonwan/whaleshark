import { queueRestoreMs, type QuoteLink } from "@whaleshark/protocol";
import type { QueuedEntry } from "./session-store.ts";
import type { SessionClock } from "./timeline.ts";

export interface RemovedEntry {
  entry: QueuedEntry & { text: string };
  quotes?: QuoteLink[];
  attachments: readonly string[];
  before: readonly string[];
  /** The ids of the entries that stood after it, in their order. */
  after: readonly string[];
}

export class RemovedEntries {
  #ids = new Set<string>();
  #entries = new Map<string, RemovedEntry & { at: number; timer: unknown }>();
  #clock: SessionClock;

  constructor(clock: SessionClock) {
    this.#clock = clock;
  }

  get canUndo() {
    return this.#entries.size > 0;
  }

  has(id: string): boolean {
    return this.#ids.has(id);
  }

  add(
    removed: Omit<RemovedEntry, "before" | "after">,
    queue: readonly QueuedEntry[],
    now: number,
  ): void {
    this.#forgetOld(now);
    const order = this.#order(queue);
    const index = order.indexOf(removed.entry.id);
    const before = order.slice(0, index);
    const after = order.slice(index + 1);
    const { id } = removed.entry;
    this.#ids.add(id);
    const timer = this.#clock.setTimeout(() => this.#entries.delete(id), queueRestoreMs + 1);
    this.#entries.set(id, { ...removed, before, after, at: now, timer });
  }

  restore(id: string, queue: readonly QueuedEntry[], now: number) {
    this.#forgetOld(now);
    const removed = this.#entries.get(id);
    if (!removed) return undefined;
    const order = this.#order(queue).filter((other) => other === id || !this.#entries.has(other));
    return {
      entry: removed.entry,
      attachments: removed.attachments,
      quotes: removed.quotes,
      order,
    };
  }

  #order(queue: readonly QueuedEntry[]) {
    let order = queue.map(({ id }) => id);
    for (const { entry, before, after } of [...this.#entries.values()].reverse())
      order = placedBefore(order, entry.id, after, before);
    return order;
  }

  delete(id: string): void {
    this.#ids.delete(id);
    this.#forget(id);
  }

  dispose(): void {
    for (const { timer } of this.#entries.values()) this.#clock.clearTimeout(timer);
  }

  #forget(id: string) {
    this.#clock.clearTimeout(this.#entries.get(id)?.timer);
    this.#entries.delete(id);
  }

  #forgetOld(now: number) {
    for (const [id, { at }] of this.#entries) if (now - at > queueRestoreMs) this.#forget(id);
  }
}

/** If no successor remains, insert after the last surviving predecessor, or at the end for a move. */
export function placedBefore(
  order: readonly string[],
  id: string,
  after: readonly string[],
  before?: readonly string[],
): string[] {
  const others = order.filter((other) => other !== id);
  const next = after.find((other) => others.includes(other));
  if (next !== undefined) return others.toSpliced(others.indexOf(next), 0, id);
  const at = before ? others.findLastIndex((other) => before.includes(other)) + 1 : others.length;
  return others.toSpliced(at, 0, id);
}
