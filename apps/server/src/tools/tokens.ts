import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

const tokenBytes = 32;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

export const callsPerMinute = 60;
export const refillMs = 1000;
export const maxRunningCalls = 4;

/**
 * At most 60 calls a minute: a bucket of 60 that refills one a second. `take` gives 0 when the
 * call may run, or the whole seconds to wait.
 */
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

/** A tool call that runs. Aborting it with a reason answers it with a tool error that gives the reason. */
export interface RunningCall {
  controller: AbortController;
  needsTurn: boolean;
  reason?: string;
  /** Resolves once the call's answer was written or its connection closed. */
  answered?: Promise<void>;
}

/** An MCP session made with a token. */
export interface McpLink {
  /** Hands a request that passed every check to the MCP library. */
  handle(req: IncomingMessage, res: ServerResponse, body: unknown): Promise<void>;
  /** Whether the agent initialised it, which gives it its id. */
  initialised(): boolean;
  /** Ends the MCP session and its streams. */
  close(): Promise<void>;
}

/** What a live token gives: its session, its limits, its running calls and its MCP sessions. */
export interface Grant {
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

/**
 * The live tokens, kept only as SHA-256 hashes in memory, at most one per session: one per open
 * adapter session, so never more than the sessions the server holds.
 */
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

  ofSession(session: string): Grant | undefined {
    return this.#bySession.get(session);
  }

  /** Makes the grant's token unknown. */
  remove(grant: Grant): void {
    grant.revoked = true;
    const key = grant.hash.toString("hex");
    if (this.#byHash.get(key) === grant) this.#byHash.delete(key);
    if (this.#bySession.get(grant.session) === grant) this.#bySession.delete(grant.session);
  }

  /** What the store holds, as it holds it: the hashes, in hex. */
  contents(): string[] {
    return [...this.#byHash.keys()];
  }

  all(): Grant[] {
    return [...this.#byHash.values()];
  }
}
