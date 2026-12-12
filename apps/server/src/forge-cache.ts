import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { errorCode } from "@whaleshark/protocol";
import type { ForgeRepository } from "./forge.ts";
import { MethodError } from "./method-error.ts";
import type { SessionClock } from "./timeline.ts";

export function repositoryKey({ host, owner, name }: ForgeRepository) {
  return JSON.stringify([host, owner.toLowerCase(), name.toLowerCase()]);
}

interface Entry {
  repository: string;
  value: unknown;
  expires: number;
  bytes: number;
}

export class ForgeCache {
  #clock: SessionClock;
  #login?: string;
  #listeners = new Set<(repository?: string) => void>();

  #bytes = 0;
  #values = new Map<string, Entry>();
  #pending = new Map<string, { repository: string; result: Promise<unknown> }>();

  readonly checkLimit: () => void;

  constructor(clock: SessionClock, checkLimit: () => void = () => {}) {
    this.checkLimit = checkLimit;
    this.#clock = clock;
  }

  onInvalidate(listener: (repository?: string) => void) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  signedInAs(login?: string) {
    if (!login || login !== this.#login) this.invalidate();
    this.#login = login;
  }

  get login() {
    return this.#login;
  }

  invalidate(repository?: ForgeRepository) {
    const id = repository && repositoryKey(repository);
    for (const listener of this.#listeners) listener(id);
    for (const [key, entry] of this.#values) if (!id || entry.repository === id) this.#remove(key);
    for (const [key, entry] of this.#pending)
      if (!id || entry.repository === id) this.#pending.delete(key);
  }

  #remove(key: string) {
    const previous = this.#values.get(key);
    if (previous) {
      this.#bytes -= previous.bytes;
      this.#values.delete(key);
    }
  }

  /** Returns undefined to all callers when a pending read is invalidated. */
  async read<T>(
    repo: ForgeRepository,
    login: string,
    params: readonly unknown[],
    refresh: boolean,
    load: () => Promise<T>,
  ): Promise<T | undefined> {
    if (this.#login !== login) return;
    const repository = repositoryKey(repo);
    const key = JSON.stringify([repository, login, ...params]);
    const pending = this.#pending.get(key);
    if (pending) return pending.result as Promise<T | undefined>;
    const entry = this.#values.get(key);
    if (!refresh && entry && entry.expires > this.#clock.now()) {
      this.#values.delete(key);
      this.#values.set(key, entry);
      return entry.value as T;
    }
    this.#remove(key);
    const result = load()
      .then((value) => {
        if (this.#pending.get(key)?.result !== result) return;
        const [method] = params;
        const ttl =
          method === "forge.choices"
            ? 300_000
            : method === "forge.issues" ||
                method === "forge.pullRequests" ||
                method === "forge.runs" ||
                method === "forge.runBranch"
              ? 30_000
              : 15_000;
        const bytes = Buffer.byteLength(JSON.stringify(value)) + Buffer.byteLength(key);
        this.#values.set(key, { repository, value, expires: this.#clock.now() + ttl, bytes });
        this.#bytes += bytes;
        while (this.#values.size > 200 || this.#bytes > 32 * 1024 * 1024)
          this.#remove(this.#values.keys().next().value!);
        return value;
      })
      .finally(() => {
        if (this.#pending.get(key)?.result === result) this.#pending.delete(key);
      });
    this.#pending.set(key, { repository, result });
    return result;
  }
}

export const restartForgeList = "This list changed. Load it again from the start.";

export class ForgeCursors {
  #key = randomBytes(32);

  #sign(binding: string, payload: string) {
    return createHmac("sha256", this.#key)
      .update(binding)
      .update("\0")
      .update(payload)
      .digest("base64url");
  }

  issue(binding: string, after: string | null, position = 0) {
    if (after === null) return null;
    const payload = Buffer.from(JSON.stringify([after, position])).toString("base64url");
    const cursor = payload + "." + this.#sign(binding, payload);
    if (cursor.length > 512)
      throw new MethodError(
        errorCode.forgeFailed,
        "The forge gave a page address that is too long.",
      );
    return cursor;
  }

  open(binding: string, cursor?: string) {
    if (cursor === undefined) return { after: null, position: 0 };
    const payload = cursor.slice(0, cursor.lastIndexOf("."));
    const expected = Buffer.from(payload + "." + this.#sign(binding, payload));
    const received = Buffer.from(cursor);
    if (received.length !== expected.length || !timingSafeEqual(received, expected))
      throw new MethodError(errorCode.invalidParams, restartForgeList);
    const [after, position] = JSON.parse(Buffer.from(payload, "base64url").toString()) as [
      string,
      number,
    ];
    return { after, position };
  }
}
