import { planAccount } from "./usage/identity.ts";
import { createHash } from "node:crypto";
import type { SDKControlGetUsageResponse } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { maxLimitWindows, type Limits, type LimitWindow } from "@whaleshark/protocol";
import type { ReportedLimits } from "./adapter.ts";
import { nextLimitObservation, startsNewWindow } from "./usage/limits.ts";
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

function percentUsed(utilization: number | null, precise?: number | null) {
  // The display value can still be below 100 when the SDK reports a blocked account.
  if (typeof utilization === "number" && Number.isFinite(utilization) && utilization >= 100)
    return 100;
  const value =
    typeof precise === "number" && precise >= 0 && precise <= 100 ? precise : utilization;
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value * 10) / 10
    : null;
}

const iso = z.iso.datetime({ offset: true });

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
    row: NonNullable<SDKControlGetUsageResponse["rate_limits"]>["five_hour"],
  ) {
    if (!row || typeof row !== "object" || Array.isArray(row)) return;
    const time = iso.safeParse(row.resets_at);
    result.push({
      ...info,
      percentUsed: percentUsed(row.utilization, row.utilization_precise),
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
    banked: null,
  };
}

export class ClaudeLimits {
  #clock: SessionClock;
  #publish: (limits: ReportedLimits) => void;
  #latest?: () => Limits | null | undefined;
  #assistantBlocked = false;
  #rejection?: { window: string; resetsAt: number | null };
  #retryResets = new Map<string, number>();
  #reset: number | null = null;
  #fiveHourReset: number | null = null;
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
      if (message.error === "rate_limit") this.#assistantBlocked = true;
      return;
    }
    if (message.subtype === "api_retry") {
      const limit = message.usage_limit;
      if (!limit || typeof limit !== "object") return;
      const { resets_at, rate_limit_type } = limit as Record<string, unknown>;
      if (
        typeof resets_at !== "number" ||
        (rate_limit_type !== undefined &&
          (typeof rate_limit_type !== "string" || !Object.hasOwn(windows, rate_limit_type)))
      )
        return;
      const reset = milliseconds(resets_at * 1000);
      if (reset === null) return;
      if (rate_limit_type) this.#retryResets.set(rate_limit_type, reset);
      this.#reset = reset;
      if (!rate_limit_type || rate_limit_type === "five_hour") this.#fiveHourReset = reset;
      return;
    }
    const info = message.rate_limit_info;
    if (!info || typeof info !== "object") return;
    const { status, resetsAt, rateLimitType } = info as Record<string, unknown>;
    if (typeof rateLimitType !== "string" || !Object.hasOwn(windows, rateLimitType)) return;
    const reset = typeof resetsAt === "number" ? milliseconds(resetsAt * 1000) : null;
    if (status === "rejected") this.#rejection = { window: rateLimitType, resetsAt: reset };
    if (reset === null) return;
    this.#reset = reset;
    if (rateLimitType === "five_hour") this.#fiveHourReset = reset;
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
    const now = this.#clock.now();
    this.#next = now + 10_000;
    const latest = this.#latest?.();
    const observations = new Map([...this.#pending].map(([id, { order }]) => [id, order]));
    const windows = [...this.#pending.values()].map(({ window }) => {
      const previous = latest?.windows.find((item) => item.id === window.id);
      if (!previous || startsNewWindow(previous, window, now)) return window;
      return { ...window, percentUsed: previous.percentUsed };
    });
    this.#publish({ plan: null, banked: null, windows, observations });
    this.#pending.clear();
  }

  stop(fiveHourReached = false) {
    if (this.#rejection) {
      const { window, resetsAt } = this.#rejection;
      return { resetsAt: resetsAt ?? this.#retryResets.get(window) ?? null };
    }
    if (fiveHourReached) return { resetsAt: this.#fiveHourReset };
    return this.#assistantBlocked ? { resetsAt: this.#reset } : undefined;
  }

  clearTurn() {
    this.#assistantBlocked = false;
    this.#rejection = undefined;
    this.#retryResets.clear();
    this.#reset = null;
    this.#fiveHourReset = null;
  }

  close() {
    this.#clock.clearTimeout(this.#timer);
    this.#pending.clear();
  }
}
