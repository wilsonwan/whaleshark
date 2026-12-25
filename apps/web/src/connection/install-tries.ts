const minute = 60_000;
/** How long an install that failed rests before it is tried again. Doubles up to `longest`. */
export const installPauses = { first: 5 * minute, longest: 60 * minute, afterLoss: 10_000 };

/** When an install that did not work may start again by itself, for each connection. */
export class InstallTries {
  #tries = new Map<string, { count: number; due: number }>();

  begin(id: string) {
    this.#tries.set(id, { count: (this.#tries.get(id)?.count ?? 0) + 1, due: Infinity });
  }
  end(id: string) {
    const tried = this.#tries.get(id);
    if (!tried) return;
    const { first, longest } = installPauses;
    tried.due = Date.now() + Math.min(first * 2 ** (tried.count - 1), longest);
  }
  lost(id: string) {
    const tried = this.#tries.get(id);
    if (tried) tried.due = Math.min(tried.due, Date.now() + installPauses.afterLoss);
  }
  forget(id: string) {
    this.#tries.delete(id);
  }
  has(id: string) {
    return this.#tries.has(id);
  }
  /** Milliseconds until the next one. Infinite while nothing should start by itself. */
  rest(id: string) {
    return Math.max(0, (this.#tries.get(id)?.due ?? 0) - Date.now());
  }
}
