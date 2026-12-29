import { splitPath } from "../git";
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
  readonly #uniqueByName = new Map<string, string | null>();
  readonly #folders = new Map<string, boolean>();
  readonly #asking = new Set<string>();
  #waiting = new Set<string>();
  #listeners = new Set<() => void>();
  #revision = 0;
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

  snapshot = () => this.#revision;

  #publish() {
    this.#revision++;
    for (const listener of this.#listeners) listener();
  }

  missing(name: string) {
    return this.#found.get(name)?.path === null;
  }

  pathOf(name: string): string | null {
    return this.#found.get(name)?.path ?? null;
  }

  parentOf(path: string) {
    const { name, folder } = splitPath(path);
    if (this.#uniqueByName.get(name) === null) return folder || ".";
  }

  isFolder(path: string) {
    return this.#folders.get(path) === true;
  }

  async wantFolder(path: string, list: () => Promise<Outcome<unknown>>) {
    if (this.#folders.has(path)) return;
    this.#folders.set(path, false);
    if (!(await list()).ok) {
      this.#folders.delete(path);
      return;
    }
    this.#folders.set(path, true);
    this.#publish();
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
        some.forEach((name, i) => {
          const path = reply.value[i] ?? null;
          this.#found.set(name, { path, at });
          if (!path) return;
          const basename = splitPath(path).name;
          const previous = this.#uniqueByName.get(basename);
          this.#uniqueByName.set(
            basename,
            previous === undefined || previous === path ? path : null,
          );
        });
        this.#publish();
      }
    }
    for (const name of names) this.#asking.delete(name);
  }
}
