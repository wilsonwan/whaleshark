import { planAccount } from "./usage/identity.ts";
import { createHash } from "node:crypto";
import { z } from "zod";
import { maxLimitWindows, type Limits, type LimitWindow } from "@whaleshark/protocol";
import type { ReportedLimits } from "./adapter.ts";
import { nextLimitObservation } from "./usage/limits.ts";
import { isolatedQuery, type ListingOptions } from "./claude-code-models.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";
import { runProgram } from "./agent-versions.ts";
import { tmpdir } from "node:os";

const hour = 3_600_000;
function weekly(id: string, scope: string | null) {
  return { id, label: scope ? "Weekly · " + scope : "Weekly", scope, lengthMs: 7 * 24 * hour };
}
const windows = {
  five_hour: { id: "five-hour", label: "Five hours", scope: null, lengthMs: 5 * hour },
  seven_day: weekly("weekly", null),
  seven_day_opus: weekly("weekly-opus", "Opus"),
  seven_day_sonnet: weekly("weekly-sonnet", "Sonnet"),
  seven_day_oauth_apps: weekly("weekly-oauth-apps", "OAuth apps"),
  seven_day_overage_included: weekly("weekly-overage-included", "Models included in extra usage"),
};

function milliseconds(value: number) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

const iso = z.iso.datetime({ offset: true });

export function claudeResets(rates: unknown, now: number): Pick<Limits, "banked" | "credits"> {
  const result = z
    .object({
      cedar_ember: z.object({
        eligible: z.boolean().optional(),
        grants: z.array(
          z.object({
            clears: z.array(z.string()).nullish(),
            type: z.string().nullish(),
            gives_back_weekly: z.boolean().optional(),
            usable_now: z.boolean(),
            paused: z.boolean().optional(),
            resets_left: z.int().min(0).max(1000),
            ends_at: iso.nullish(),
          }),
        ),
      }),
    })
    .safeParse(rates);
  if (!result.success || result.data.cedar_ember.eligible === false) return { banked: null };
  const program = result.data.cedar_ember;
  const active = program.grants.filter(
    (g) =>
      g.resets_left > 0 && g.usable_now && !g.paused && (!g.ends_at || Date.parse(g.ends_at) > now),
  );
  const banked = active.reduce((sum, g) => sum + g.resets_left, 0);
  if (banked > 1000) return { banked: null };
  const credits: NonNullable<Limits["credits"]> = [];
  for (const grant of active) {
    let kind = grant.gives_back_weekly ? "fable" : grant.type;
    if (!kind && grant.clears?.length) {
      const session = grant.clears.includes("five_hour");
      const weekly = grant.clears.some((window) => /^seven_day(?:_|$)/u.test(window));
      if (weekly) kind = session ? "full" : "weekly";
      else if (session) kind = "session";
    }
    if (kind !== "weekly" && kind !== "session" && kind !== "fable" && kind !== "full")
      return { banked };
    credits.push({
      kind,
      count: grant.resets_left,
      expiresAt: grant.ends_at ? Date.parse(grant.ends_at) : null,
    });
  }
  return { banked, ...(credits.length > 0 && credits.length <= 64 && { credits }) };
}

async function claudePlan(options: ListingOptions, subscription: unknown, email?: string) {
  if (typeof subscription !== "string") return null;
  if (subscription.toLowerCase() !== "max") return subscription;
  const { program, signal, env } = options;
  const status = await runProgram({
    command: program.command,
    args: [...program.args, "auth", "status", "--json"],
    signal,
    env,
    cwd: tmpdir(),
    clock: options.clock ?? systemSessionClock,
    timeoutMs: 3000,
  });
  if (status?.code !== 0) return subscription;
  try {
    const profile = z
      .object({ loggedIn: z.literal(true), planTier: z.string(), email: z.string().optional() })
      .parse(JSON.parse(status.stdout));
    if (email && email !== profile.email) return subscription;
    if (["max_20x", "ultra"].includes(profile.planTier)) return "Ultra";
    if (profile.planTier === "max_5x") return "Max";
  } catch {
    return subscription;
  }
  return subscription;
}

export async function readClaudeLimits(
  options: ListingOptions,
): Promise<Limits & { observed: number }> {
  const { reply, observed, account } = await isolatedQuery(options, "limits", async (listing) => ({
    reply: await listing.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
      skipBehaviors: true,
    }),
    observed: nextLimitObservation(),
    account: await listing.accountInfo().catch(() => undefined),
  })).catch(() => {
    throw new Error("Claude Code could not read the plan limits");
  });
  if (reply?.rate_limits_available === false)
    throw new Error("Claude Code reports no plan limits for this sign-in");
  const rates = reply?.rate_limits;
  if (
    reply?.rate_limits_available !== true ||
    !rates ||
    typeof rates !== "object" ||
    Array.isArray(rates)
  )
    throw new Error("Claude Code returned an unreadable plan");
  const result: LimitWindow[] = [];
  function add(
    info: ReturnType<typeof weekly>,
    row: { utilization: number | null; resets_at: string | null } | undefined | null,
  ) {
    if (!row || typeof row !== "object" || Array.isArray(row)) return;
    const time = iso.safeParse(row.resets_at);
    result.push({
      ...info,
      percentUsed:
        typeof row.utilization === "number" &&
        Number.isFinite(row.utilization) &&
        row.utilization >= 0
          ? Math.min(100, Math.round(row.utilization * 10) / 10)
          : null,
      resetsAt: time.success ? milliseconds(Date.parse(time.data)) : null,
    });
  }
  for (const key of [
    "five_hour",
    "seven_day",
    "seven_day_opus",
    "seven_day_sonnet",
    "seven_day_oauth_apps",
  ] as const)
    add(windows[key], rates[key]);
  if (Array.isArray(rates.model_scoped))
    for (const row of rates.model_scoped) {
      if (result.length >= maxLimitWindows) break;
      const scope = row?.display_name;
      if (typeof scope !== "string" || !scope) continue;
      const id = "weekly-model-" + createHash("sha256").update(scope).digest("base64url");
      add(weekly(id, scope), row);
    }
  const shares = z
    .object({
      limits: z.array(z.unknown()),
      weekly_scoped_shares: z.array(
        z.object({
          limit_index: z.int().nonnegative(),
          used_percent_of_weekly: z.number().min(0).max(100),
        }),
      ),
    })
    .safeParse(rates);
  if (shares.success) {
    for (const share of shares.data.weekly_scoped_shares) {
      const limit = z
        .object({
          kind: z.literal("weekly_scoped"),
          scope: z.object({ model: z.object({ display_name: z.string() }) }),
        })
        .safeParse(shares.data.limits[share.limit_index]);
      if (!limit.success) continue;
      const window = result.find((w) => w.scope === limit.data.scope.model.display_name);
      if (window) window.weeklyShare = share.used_percent_of_weekly;
    }
  }
  return {
    observed,
    ...planAccount(account?.email, undefined, account?.organization),
    plan: await claudePlan(options, reply.subscription_type, account?.email),
    windows: result,
    ...claudeResets(rates, (options.clock ?? systemSessionClock).now()),
  };
}

export class ClaudeLimits {
  #clock: SessionClock;
  #publish: (limits: ReportedLimits) => void;
  #latest?: () => Limits | null | undefined;
  #blocked?: "assistant" | "rejected";
  #reset: number | null = null;
  #next = 0;
  #timer?: unknown;
  #pending = new Map<string, { window: LimitWindow; order: number }>();

  constructor(
    clock: SessionClock,
    publish: (limits: ReportedLimits) => void,
    latest?: () => Limits | null | undefined,
  ) {
    this.#latest = latest;
    this.#clock = clock;
    this.#publish = publish;
  }

  message(message: Readonly<Record<string, unknown>>) {
    if (message.type === "assistant") {
      if (message.error === "rate_limit") this.#blocked ??= "assistant";
      return;
    }
    const info = message.rate_limit_info;
    if (!info || typeof info !== "object") return;
    const { status, resetsAt, rateLimitType } = info as Record<string, unknown>;
    const reset = typeof resetsAt === "number" ? milliseconds(resetsAt * 1000) : null;
    if (typeof rateLimitType !== "string" || !Object.hasOwn(windows, rateLimitType)) return;
    if (status === "rejected") {
      this.#blocked = "rejected";
      this.#reset = reset;
    }
    if (reset === null) return;
    if (this.#blocked !== "rejected") this.#reset = reset;
    const window = windows[rateLimitType as keyof typeof windows];
    // The SDK gives no unit for event utilisation.
    this.#pending.set(window.id, {
      window: { ...window, percentUsed: null, resetsAt: reset },
      order: nextLimitObservation(),
    });
    if (this.#timer !== undefined) return;
    const delay = this.#next - this.#clock.now();
    if (delay <= 0) this.#flush();
    else this.#timer = this.#clock.setTimeout(() => this.#flush(), delay);
  }

  #flush() {
    this.#timer = undefined;
    this.#next = this.#clock.now() + 10_000;
    const latest = this.#latest?.();
    const observations = new Map([...this.#pending].map(([id, { order }]) => [id, order]));
    const windows = [...this.#pending.values()].map(({ window }) => ({
      ...window,
      percentUsed:
        latest?.windows.find((previous) => previous.id === window.id)?.percentUsed ?? null,
    }));
    this.#publish({ plan: null, banked: null, windows, observations });
    this.#pending.clear();
  }

  stop() {
    return this.#blocked ? { resetsAt: this.#reset } : undefined;
  }

  clearTurn() {
    this.#blocked = undefined;
    this.#reset = null;
  }

  close() {
    this.#clock.clearTimeout(this.#timer);
    this.#pending.clear();
  }
}
