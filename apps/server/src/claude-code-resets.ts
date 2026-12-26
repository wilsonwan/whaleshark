import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import type { Limits } from "@whaleshark/protocol";
import type { AgentEnvironment } from "./agent-environment.ts";

type Credit = NonNullable<Limits["credits"]>[number];
type Kind = Credit["kind"];

const origin = "https://api.anthropic.com";
const readTimeoutMs = 10_000;
const redeemTimeoutMs = 30_000;
const maxReplyBytes = 256 * 1024;
const maxHandles = 64;
const grantId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u);
const iso = z.iso.datetime({ offset: true });

export const signInAgainText = "Sign in to Claude Code again to see and use its resets.";
export const chooseAgainText = "This reset is no longer offered. Refresh usage and choose again.";

export type ClaudeSignIn =
  | { state: "ready"; token: string; organization: string; key: string }
  | { state: "signed-out" }
  | { state: "unsupported" };

export interface SignInSource {
  env: AgentEnvironment;
  platform: NodeJS.Platform;
  now: number;
  read: (path: string) => Promise<string>;
}

function anthropicBaseUrl(value: string | undefined) {
  if (!value) return true;
  try {
    return new URL(value).hostname === "api.anthropic.com";
  } catch {
    return false;
  }
}

/** Reads the claude.ai sign-in that Claude Code keeps on this machine, without refreshing it. */
export async function claudeSignIn({
  env,
  platform,
  now,
  read,
}: SignInSource): Promise<ClaudeSignIn> {
  if (
    platform === "darwin" ||
    env.ANTHROPIC_API_KEY ||
    env.ANTHROPIC_AUTH_TOKEN ||
    env.CLAUDE_CODE_OAUTH_TOKEN ||
    !anthropicBaseUrl(env.ANTHROPIC_BASE_URL)
  )
    return { state: "unsupported" };
  const home = env.HOME && isAbsolute(env.HOME) ? env.HOME : homedir();
  const configured = env.CLAUDE_CONFIG_DIR && isAbsolute(env.CLAUDE_CONFIG_DIR);
  const folder = configured ? env.CLAUDE_CONFIG_DIR! : join(home, ".claude");
  const json = async (path: string) => {
    try {
      return JSON.parse(await read(path)) as unknown;
    } catch {
      return undefined;
    }
  };
  const credentials = z
    .object({
      claudeAiOauth: z.object({ accessToken: z.string().min(1), expiresAt: z.number().optional() }),
    })
    .safeParse(await json(join(folder, ".credentials.json")));
  const account = z
    .object({
      oauthAccount: z.object({
        organizationUuid: z.string().regex(/^[A-Za-z0-9-]{1,64}$/u),
        accountUuid: z.string().optional(),
      }),
    })
    .safeParse(await json(join(configured ? folder : home, ".claude.json")));
  if (!credentials.success || !account.success) return { state: "signed-out" };
  const { accessToken, expiresAt } = credentials.data.claudeAiOauth;
  if (expiresAt !== undefined && expiresAt <= now) return { state: "signed-out" };
  const { organizationUuid, accountUuid } = account.data.oauthAccount;
  return {
    state: "ready",
    token: accessToken,
    organization: organizationUuid,
    key: createHash("sha256")
      .update(organizationUuid + "\0" + (accountUuid ?? ""))
      .digest("hex"),
  };
}

export interface Grant {
  id: string;
  kind: Kind;
  count: number;
  expiresAt: number | null;
}

/** The grants of a reply to `/api/oauth/usage` that can be used now, or none when it has none. */
export function claudeGrants(reply: unknown, now: number): Grant[] {
  const result = z
    .object({
      cedar_ember: z.object({
        eligible: z.boolean().optional(),
        grants: z
          .array(
            z.object({
              id: z.unknown(),
              clears: z.array(z.string()).nullish(),
              type: z.string().nullish(),
              gives_back_weekly: z.boolean().optional(),
              usable_now: z.boolean(),
              paused: z.boolean().optional(),
              resets_left: z.int().min(0).max(1000),
              ends_at: iso.nullish(),
            }),
          )
          .max(64),
      }),
    })
    .safeParse(reply);
  if (!result.success || result.data.cedar_ember.eligible === false) return [];
  const grants: Grant[] = [];
  for (const grant of result.data.cedar_ember.grants) {
    const id = grantId.safeParse(grant.id);
    const expiresAt = grant.ends_at ? Date.parse(grant.ends_at) : null;
    if (!id.success || grant.resets_left === 0 || !grant.usable_now || grant.paused) continue;
    if (expiresAt !== null && expiresAt <= now) continue;
    const kind = grantKind(grant);
    if (kind) grants.push({ id: id.data, kind, count: grant.resets_left, expiresAt });
  }
  return grants;
}

function grantKind(grant: {
  gives_back_weekly?: boolean;
  type?: string | null;
  clears?: string[] | null;
}): Kind | undefined {
  if (grant.gives_back_weekly) return "fable";
  if (grant.type === "session" || grant.type === "weekly" || grant.type === "full")
    return grant.type;
  if (grant.type || !grant.clears?.length) return undefined;
  const session = grant.clears.includes("five_hour");
  const weekly = grant.clears.some((window) => /^seven_day(?:_|$)/u.test(window));
  if (weekly) return session ? "full" : "weekly";
  return session ? "session" : undefined;
}

async function boundedJson(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxReplyBytes) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    return undefined;
  }
}

/** Anthropic reports no resets to a client that does not name itself as Claude Code. */
function claudeCodeUserAgent(version: string | undefined) {
  return version && /^[0-9A-Za-z.+-]{1,32}$/u.test(version)
    ? `claude-cli/${version} (external, cli)`
    : undefined;
}

export type RedeemOutcome =
  | "reset"
  | "already_used"
  | "not_limited"
  | "ineligible"
  | "cooldown"
  | "unavailable";

const outcomeText: Record<Exclude<RedeemOutcome, "reset">, string> = {
  already_used: "Anthropic says this reset was already used.",
  not_limited: "Anthropic says Claude Code is not limited now, so there is nothing to reset.",
  ineligible: "Anthropic says this account cannot use this reset now.",
  cooldown: "Anthropic asks to wait before using another reset.",
  unavailable: "Anthropic could not use the reset right now. Trying again is safe.",
};

export interface ClaudeResetsOptions {
  fetch?: typeof fetch;
  platform?: NodeJS.Platform;
  readFile?: (path: string) => Promise<string>;
  now?: () => number;
}

/**
 * Reads and redeems Claude Code's limit resets with the sign-in Claude Code keeps on this machine.
 * The token goes only to `api.anthropic.com`. Clients get opaque handles, which this instance
 * honours only for the sign-in they were read under.
 */
export class ClaudeResets {
  #fetch: typeof fetch;
  #platform: NodeJS.Platform;
  #read: (path: string) => Promise<string>;
  #now: () => number;
  #secret = randomBytes(32);
  #handles = new Map<string, { grant: string; signIn: string }>();
  #requests = new Map<string, string>();

  constructor(options: ClaudeResetsOptions = {}) {
    this.#fetch = options.fetch ?? fetch;
    this.#platform = options.platform ?? process.platform;
    this.#read = options.readFile ?? ((path) => readFile(path, "utf8"));
    this.#now = options.now ?? Date.now;
  }

  get supported() {
    return this.#platform !== "darwin";
  }

  #signIn(env: AgentEnvironment) {
    return claudeSignIn({ env, platform: this.#platform, now: this.#now(), read: this.#read });
  }

  async #request(
    signIn: Extract<ClaudeSignIn, { state: "ready" }>,
    path: string,
    signal: AbortSignal,
    timeoutMs: number,
    userAgent: string,
    body?: unknown,
  ) {
    const response = await this.#fetch(origin + path, {
      method: body === undefined ? "GET" : "POST",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      headers: {
        authorization: "Bearer " + signIn.token,
        "anthropic-beta": "oauth-2025-04-20",
        "user-agent": userAgent,
        accept: "application/json",
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: response.status, ok: response.ok, reply: await boundedJson(response) };
  }

  /** The resets the account can use now, each with a handle; none when they cannot be read. */
  async read(
    env: AgentEnvironment,
    signal: AbortSignal,
    claudeVersion: string | undefined,
  ): Promise<Credit[]> {
    try {
      const userAgent = claudeCodeUserAgent(claudeVersion);
      const signIn = await this.#signIn(env);
      if (signIn.state !== "ready" || !userAgent) return [];
      const { ok, reply } = await this.#request(
        signIn,
        "/api/oauth/usage?cedar_ember=1&skip_spend=1",
        signal,
        readTimeoutMs,
        userAgent,
      );
      if (!ok) return [];
      return claudeGrants(reply, this.#now()).map(({ id, ...grant }) => ({
        ...grant,
        handle: this.#handle(signIn.key, id),
      }));
    } catch {
      return [];
    }
  }

  #handle(signIn: string, grant: string) {
    const handle = createHmac("sha256", this.#secret)
      .update(signIn + "\0" + grant)
      .digest("base64url")
      .slice(0, 32);
    this.#handles.delete(handle);
    this.#handles.set(handle, { grant, signIn });
    for (const old of this.#handles.keys()) {
      if (this.#handles.size <= maxHandles) break;
      this.#handles.delete(old);
      this.#requests.delete(old);
    }
    return handle;
  }

  /** Redeems one reset of the grant behind `handle`. Rejects with a message for people. */
  async redeem(
    env: AgentEnvironment,
    signal: AbortSignal,
    handle: string,
    claudeVersion: string | undefined,
    confirmation?: string,
  ): Promise<void> {
    const userAgent = claudeCodeUserAgent(claudeVersion);
    if (!userAgent) throw new Error("Whaleshark could not read the installed Claude Code version.");
    const signIn = await this.#signIn(env);
    if (signIn.state === "unsupported")
      throw new Error("Claude Code resets need a claude.ai sign-in on this connection.");
    if (signIn.state === "signed-out") throw new Error(signInAgainText);
    const target = this.#handles.get(handle);
    if (!target || target.signIn !== signIn.key) throw new Error(chooseAgainText);
    const requestId = this.#requests.get(handle) ?? confirmation ?? randomUUID();
    this.#requests.set(handle, requestId);
    let answer;
    try {
      answer = await this.#request(
        signIn,
        `/api/organizations/${encodeURIComponent(signIn.organization)}/reset_rate_limits`,
        signal,
        redeemTimeoutMs,
        userAgent,
        { program: "cedar_ember", grant_id: target.grant, request_id: requestId },
      );
    } catch {
      throw new Error(
        "Anthropic did not answer. Refresh usage to check the balance; trying again is safe.",
      );
    }
    if (answer.status === 401 || answer.status === 403) throw new Error(signInAgainText);
    if (answer.status === 429) throw new Error("Anthropic asks to try again later.");
    const result = z
      .object({
        result: z.enum([
          "reset",
          "already_used",
          "not_limited",
          "ineligible",
          "cooldown",
          "unavailable",
        ]),
      })
      .safeParse(answer.reply);
    if (!answer.ok || !result.success)
      throw new Error(
        "Anthropic did not confirm the reset. Refresh usage to check the balance; trying again is safe.",
      );
    const outcome = result.data.result;
    if (outcome !== "unavailable") this.#requests.delete(handle);
    if (outcome !== "reset") throw new Error(outcomeText[outcome]);
  }
}
