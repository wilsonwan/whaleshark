import type { Outcome } from "../sessions";

const askAgainAfterMs = 10_000;
export const mostNamesAtOnce = 100;

export interface LocatorState {
  connection: number | null;
  support?: Promise<boolean>;
}

/**
 * The files named in one answer. Names wanted in the same moment are asked for
 * together. A name that meant no file is asked for again when a text wants it later. A server that
 * is too old to say is asked no more on the same connection.
 */
export class NamedFiles {
  readonly #locate: (names: string[]) => Promise<Outcome<readonly (string | null)[]>>;
  readonly #found = new Map<string, { path: string | null; at: number }>();
  readonly #asking = new Set<string>();
  #waiting = new Set<string>();
  #listeners = new Set<() => void>();
  readonly #server: LocatorState;

  constructor(
    locate: (names: string[]) => Promise<Outcome<readonly (string | null)[]>>,
    server: LocatorState = { connection: null },
  ) {
    this.#server = server;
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
    if (connection !== this.#server.connection) {
      this.#server.connection = connection;
      delete this.#server.support;
    }
    if (this.#asking.has(name)) return;
    const known = this.#found.get(name);
    if (known && (known.path !== null || Date.now() - known.at < askAgainAfterMs)) return;
    if (this.#waiting.size === 0) queueMicrotask(() => void this.#ask());
    this.#waiting.add(name);
  }

  async #ask() {
    const names = [...this.#waiting];
    this.#waiting = new Set();
    for (const name of names) this.#asking.add(name);
    for (let from = 0; from < names.length; from += mostNamesAtOnce) {
      const some = names.slice(from, from + mostNamesAtOnce);
      if (this.#server.support && !(await this.#server.support)) break;
      const pending = this.#locate(some);
      this.#server.support ??= pending.then(
        (reply) => reply.ok || reply.failure.code !== "unknown_method",
      );
      const reply = await pending;
      if (reply.ok) {
        const at = Date.now();
        some.forEach((name, i) => this.#found.set(name, { path: reply.value[i] ?? null, at }));
        for (const listener of this.#listeners) listener();
      }
    }
    for (const name of names) this.#asking.delete(name);
  }
}
