import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

const tokenBytes = 32;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

export const callsPerMinute = 60;
export const refillMs = 1000;
export const maxRunningCalls = 4;

/** `take` gives 0 when the call may run, or the whole seconds to wait. */
export class CallBucket {
  #tokens = callsPerMinute;
  #at: number;

  constructor(now: number) {
    this.#at = now;
  }

  take(now: number): number {
    this.#tokens = Math.min(callsPerMinute, this.#tokens + (now - this.#at) / refillMs);
    this.#at = now;
    if (this.#tokens >= 1) {
      this.#tokens -= 1;
      return 0;
    }
    return Math.ceil(((1 - this.#tokens) * refillMs) / 1000);
  }
}

/** Aborting it with a reason answers it with a tool error that gives the reason. */
export interface RunningCall {
  controller: AbortController;
  needsTurn: boolean;
  reason?: string;
  /** Resolves once the call's answer was written or its connection closed. */
  answered?: Promise<void>;
}

export interface McpLink {
  /** Takes only a request that passed every endpoint check. */
  handle(req: IncomingMessage, res: ServerResponse, body: unknown): Promise<void>;
  /** Whether the agent initialised it, which gives it its id. */
  initialised(): boolean;
  close(): Promise<void>;
}

export interface Grant {
  browserDisabled?: "folder" | "computer";
  pending?: boolean;
  listsOnce?: boolean;
  readonly session: string;
  readonly hash: Buffer;
  revoked: boolean;
  readonly bucket: CallBucket;
  readonly running: Set<RunningCall>;
  /** By MCP session id, oldest first. */
  readonly links: Map<string, McpLink>;
}

function hashOf(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

/** Live tokens are kept only as SHA-256 hashes in memory, at most one per session. */
export class TokenStore {
  #byHash = new Map<string, Grant>();
  #bySession = new Map<string, Grant>();

  /**
   * Makes a token for a session that has none: 32 random bytes as base64url, 43 characters. The
   * caller keeps no copy.
   */
  issue(session: string, now: number): { token: string; grant: Grant } {
    const token = randomBytes(tokenBytes).toString("base64url");
    const hash = hashOf(token);
    const grant: Grant = {
      session,
      hash,
      revoked: false,
      bucket: new CallBucket(now),
      running: new Set(),
      links: new Map(),
    };
    this.#byHash.set(hash.toString("hex"), grant);
    this.#bySession.set(session, grant);
    return { token, grant };
  }

  /** The grant of a live token, compared in constant time, or undefined for any other text. */
  find(presented: string): Grant | undefined {
    if (!tokenPattern.test(presented)) return undefined;
    const hash = hashOf(presented);
    const grant = this.#byHash.get(hash.toString("hex"));
    return grant !== undefined && timingSafeEqual(grant.hash, hash) ? grant : undefined;
  }

  contains(text: string): boolean {
    for (const [run] of text.matchAll(/[A-Za-z0-9_-]{43,}/g)) {
      for (let end = 43; end <= run.length; end++) {
        if (this.find(run.slice(end - 43, end))) return true;
      }
    }
    return false;
  }

  ofSession(session: string): Grant | undefined {
    return this.#bySession.get(session);
  }

  remove(grant: Grant): void {
    grant.revoked = true;
    const key = grant.hash.toString("hex");
    if (this.#byHash.get(key) === grant) this.#byHash.delete(key);
    if (this.#bySession.get(grant.session) === grant) this.#bySession.delete(grant.session);
  }

  /** Hex SHA-256 hashes. */
  contents(): string[] {
    return [...this.#byHash.keys()];
  }

  all(): Grant[] {
    return [...this.#byHash.values()];
  }
}
