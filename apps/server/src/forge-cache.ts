import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { errorCode } from "@whaleshark/protocol";
import type { ForgeRepository } from "./forge.ts";
import { untilAborted } from "./forge-run.ts";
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

type Invalidate = (repository?: string, reason?: MethodError) => void;

interface Pending {
  repository: string;
  result: Promise<unknown>;
  controller: AbortController;
  readers: number;
}

export class ForgeCache {
  #clock: SessionClock;
  #login?: string;
  #listeners = new Set<Invalidate>();

  #bytes = 0;
  #values = new Map<string, Entry>();
  #pending = new Map<string, Pending>();
  #limit = new AbortController();

  readonly checkLimit: () => void;

  constructor(clock: SessionClock, checkLimit: () => void = () => {}) {
    this.checkLimit = checkLimit;
    this.#clock = clock;
  }

  onInvalidate(listener: Invalidate) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  signedInAs(login?: string, reason?: MethodError) {
    if (!login || login !== this.#login) this.invalidate(undefined, reason);
    this.#login = login;
  }

  get login() {
    return this.#login;
  }

  get rateLimitSignal() {
    return this.#limit.signal;
  }

  rateLimited(reason: MethodError) {
    this.#limit.abort(reason);
    this.#limit = new AbortController();
  }

  invalidate(repository?: ForgeRepository, reason?: MethodError) {
    const id = repository && repositoryKey(repository);
    for (const listener of this.#listeners) listener(id, reason);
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

  async #join<T>(key: string, pending: Pending, signal?: AbortSignal): Promise<T | undefined> {
    const result = pending.result as Promise<T | undefined>;
    pending.readers++;
    try {
      return await (signal ? untilAborted(result, signal) : result);
    } finally {
      if (!--pending.readers && signal?.aborted) {
        if (this.#pending.get(key) === pending) this.#pending.delete(key);
        pending.controller.abort(signal.reason);
      }
    }
  }

  /** Returns undefined to all callers when a pending read is invalidated. */
  async read<T>(
    repo: ForgeRepository,
    login: string,
    params: readonly unknown[],
    refresh: boolean,
    load: (shared: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T | undefined> {
    if (this.#login !== login) return;
    const repository = repositoryKey(repo);
    const key = JSON.stringify([repository, login, ...params]);
    const pending = this.#pending.get(key);
    if (pending) return this.#join<T>(key, pending, signal);
    const entry = this.#values.get(key);
    if (!refresh && entry && entry.expires > this.#clock.now()) {
      this.#values.delete(key);
      this.#values.set(key, entry);
      return entry.value as T;
    }
    this.#remove(key);
    const controller = new AbortController();
    const result = load(controller.signal)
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
    const reading = { repository, result, controller, readers: 0 };
    this.#pending.set(key, reading);
    return this.#join<T>(key, reading, signal);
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
