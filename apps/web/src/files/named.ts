import { splitPath } from "../git";
import type { Failure, Outcome } from "../sessions";

const askAgainAfterMs = 10_000;
export const mostNamesAtOnce = 100;

const isUnanswered = ({ code }: Failure) =>
  code === undefined || code === "not_connected" || code === "connection_lost";

export interface LocatorState {
  connection: number | null;
  support?: Promise<boolean>;
}

/**
 * The files named in one answer. Names wanted in the same moment are asked for
 * together. A name that meant no file is asked for again when a text wants it later. Each new
 * connection is asked about every name again, and what was found stays until it answers. A server
 * that is too old to say is asked no more on the same connection.
 */
export class NamedFiles {
  readonly #locate: (names: string[]) => Promise<Outcome<readonly (string | null)[]>>;
  readonly #found = new Map<string, { path: string | null; at: number; connection: number }>();
  readonly #uniqueByName = new Map<string, string | null>();
  readonly #folders = new Map<string, { exists: boolean; connection: number }>();
  readonly #asking = new Map<string, number>();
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

  missingOn(name: string, connection: number | null) {
    return this.missing(name) && this.#found.get(name)?.connection === connection;
  }

  pathOf(name: string): string | null {
    return this.#found.get(name)?.path ?? null;
  }

  parentOf(path: string) {
    const { name, folder } = splitPath(path);
    if (this.#uniqueByName.get(name) === null) return folder || ".";
  }

  isFolder(path: string) {
    return this.#folders.get(path)?.exists === true;
  }

  async wantFolder(path: string, connection: number, list: () => Promise<Outcome<unknown>>) {
    const known = this.#folders.get(path);
    if (known?.connection === connection) return;
    const asked = { exists: known?.exists ?? false, connection };
    this.#folders.set(path, asked);
    const reply = await list();
    if (this.#server.connection !== connection || this.#folders.get(path) !== asked) return;
    if (reply.ok) asked.exists = true;
    else if (known && isUnanswered(reply.failure)) this.#folders.set(path, known);
    else this.#folders.delete(path);
    this.#publish();
  }

  #forget() {
    this.#found.clear();
    this.#uniqueByName.clear();
    this.#folders.clear();
    this.#publish();
  }

  #compareNames() {
    this.#uniqueByName.clear();
    for (const { path } of this.#found.values()) {
      if (!path) continue;
      const { name } = splitPath(path);
      const other = this.#uniqueByName.get(name);
      this.#uniqueByName.set(name, other === undefined || other === path ? path : null);
    }
  }

  want(name: string, connection: number) {
    if (connection !== this.#server.connection) {
      this.#server.connection = connection;
      delete this.#server.support;
    }
    if (this.#asking.get(name) === connection) return;
    const known = this.#found.get(name);
    if (
      known?.connection === connection &&
      (known.path !== null || Date.now() - known.at < askAgainAfterMs)
    )
      return;
    if (this.#waiting.size === 0) queueMicrotask(() => void this.#ask());
    this.#waiting.add(name);
  }

  async #ask() {
    const names = [...this.#waiting];
    const connection = this.#server.connection!;
    const isCurrent = () => this.#server.connection === connection;
    this.#waiting = new Set();
    for (const name of names) this.#asking.set(name, connection);
    for (let from = 0; from < names.length; from += mostNamesAtOnce) {
      const some = names.slice(from, from + mostNamesAtOnce);
      if (this.#server.support && !(await this.#server.support)) {
        if (isCurrent()) this.#forget();
        break;
      }
      if (!isCurrent()) break;
      const pending = this.#locate(some);
      this.#server.support ??= pending.then(
        (reply) => reply.ok || reply.failure.code !== "unknown_method",
      );
      const reply = await pending;
      if (!isCurrent()) break;
      if (reply.ok) {
        const at = Date.now();
        some.forEach((name, i) =>
          this.#found.set(name, { path: reply.value[i] ?? null, at, connection }),
        );
        this.#compareNames();
        this.#publish();
      } else if (reply.failure.code === "unknown_method") {
        this.#forget();
        break;
      }
    }
    for (const name of names) if (this.#asking.get(name) === connection) this.#asking.delete(name);
  }
}
