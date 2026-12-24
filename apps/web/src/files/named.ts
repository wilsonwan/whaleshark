import type { Outcome } from "../sessions";

const askAgainAfterMs = 10_000;
export const mostNamesAtOnce = 100;

/**
 * The files of one session's folder that texts name. Names wanted in the same moment are asked for
 * together. A name that meant no file is asked for again when a text wants it later. A server that
 * is too old to say is asked no more on the same connection.
 */
export class NamedFiles {
  readonly #locate: (names: string[]) => Promise<Outcome<readonly (string | null)[]>>;
  readonly #found = new Map<string, { path: string | null; at: number }>();
  readonly #asking = new Set<string>();
  #waiting = new Set<string>();
  #listeners = new Set<() => void>();
  #connection: number | null = null;
  #off = false;

  constructor(locate: (names: string[]) => Promise<Outcome<readonly (string | null)[]>>) {
    this.#locate = locate;
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  pathOf(name: string): string | null {
    return this.#found.get(name)?.path ?? null;
  }

  want(name: string, connection: number) {
    if (connection !== this.#connection) {
      this.#connection = connection;
      this.#off = false;
    }
    if (this.#off || this.#asking.has(name)) return;
    const known = this.#found.get(name);
    if (known && (known.path !== null || Date.now() - known.at < askAgainAfterMs)) return;
    if (this.#waiting.size === 0) queueMicrotask(() => void this.#ask());
    this.#waiting.add(name);
  }

  async #ask() {
    const names = [...this.#waiting];
    const connection = this.#connection;
    this.#waiting = new Set();
    for (const name of names) this.#asking.add(name);
    for (let from = 0; from < names.length && !this.#off; from += mostNamesAtOnce) {
      const some = names.slice(from, from + mostNamesAtOnce);
      const reply = await this.#locate(some);
      if (reply.ok) {
        const at = Date.now();
        some.forEach((name, i) => this.#found.set(name, { path: reply.value[i] ?? null, at }));
        for (const listener of this.#listeners) listener();
      } else if (reply.failure.code === "unknown_method" && connection === this.#connection)
        this.#off = true;
    }
    for (const name of names) this.#asking.delete(name);
  }
}
