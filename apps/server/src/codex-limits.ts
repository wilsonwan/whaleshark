import { planAccount } from "./usage/identity.ts";
import { createHash, randomUUID } from "node:crypto";
import { maxLimitText, maxLimitWindows, type Limits, type LimitWindow } from "@whaleshark/protocol";
import type { AdapterOpenOptions, CheckOptions } from "./adapter.ts";
import type { CodexOptions } from "./codex.ts";
import { isolatedCodex, requestTimeoutMs } from "./codex-models.ts";
import { isFields, type Fields } from "./codex-rpc.ts";
import type { TextCleaner } from "./clean-text.ts";
import type { SessionClock } from "./timeline.ts";
import { resolveReset } from "./usage/continuations.ts";
import { nextLimitObservation, normaliseLimits, startsNewWindow } from "./usage/limits.ts";

function display(value: unknown, clean: TextCleaner) {
  return typeof value === "string" && value.trim()
    ? structuredClone(clean.line(value, maxLimitText))
    : null;
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function windowsOf(snapshot: Fields, clean: TextCleaner, fallback = "codex") {
  const key = snapshot.limitId ?? fallback;
  if (typeof key !== "string" || !key) return [];
  const suffix =
    key === "codex" ? "" : "-" + createHash("sha256").update(key, "utf16le").digest("base64url");
  const scope = display(snapshot.limitName, clean) ?? (suffix ? display(key, clean) : null);
  const windows: LimitWindow[] = [];
  for (const kind of ["primary", "secondary"] as const) {
    const data = snapshot[kind];
    if (!isFields(data)) continue;
    const { usedPercent, resetsAt, windowDurationMins } = data;
    const percent =
      typeof usedPercent === "number" && Number.isFinite(usedPercent) && usedPercent >= 0
        ? usedPercent
        : null;
    const reset = count(resetsAt) && count(resetsAt * 1000) ? resetsAt * 1000 : null;
    const length =
      count(windowDurationMins) && windowDurationMins >= 1 && windowDurationMins <= 400 * 1440
        ? windowDurationMins * 60_000
        : null;
    if (percent === null && reset === null && length === null) continue;
    windows.push({
      id: kind + suffix,
      label: kind === "primary" ? "Primary" : "Secondary",
      scope,
      percentUsed: percent,
      resetsAt: reset,
      lengthMs: length,
    });
  }
  return windows;
}

export function codexLimits(reply: unknown, clean: TextCleaner): Limits {
  if (
    !isFields(reply) ||
    !isFields(reply.rateLimits) ||
    (reply.rateLimitsByLimitId != null && !isFields(reply.rateLimitsByLimitId))
  )
    throw new Error("Codex returned an unreadable plan");
  const windows = new Map<string, LimitWindow>();
  let plan = display(reply.rateLimits.planType, clean);
  function include(snapshot: Fields, key?: string) {
    plan ??= display(snapshot.planType, clean);
    for (const window of windowsOf(snapshot, clean, key)) {
      if (windows.size === maxLimitWindows) break;
      if (!windows.has(window.id)) windows.set(window.id, window);
    }
  }
  include(reply.rateLimits);
  const named = reply.rateLimitsByLimitId;
  if (named) {
    for (const key in named) {
      if (windows.size === maxLimitWindows) break;
      const snapshot = named[key];
      if (Object.hasOwn(named, key) && isFields(snapshot)) include(snapshot, key);
    }
  }
  if (!windows.size) throw new Error("Codex reported no usable plan windows");
  const available = isFields(reply.rateLimitResetCredits)
    ? reply.rateLimitResetCredits.availableCount
    : null;
  const details = isFields(reply.rateLimitResetCredits)
    ? reply.rateLimitResetCredits.credits
    : null;
  const credits = Array.isArray(details)
    ? details
        .filter((c: unknown) => isFields(c) && c.status === "available")
        .map((c: Fields) => ({
          kind: "full" as const,
          count: 1,
          expiresAt: count(c.expiresAt) && count(c.expiresAt * 1000) ? c.expiresAt * 1000 : null,
        }))
    : [];
  return {
    ...(credits.length && credits.length === available ? { credits } : {}),
    plan,
    windows: [...windows.values()],
    banked: count(available) && available <= 1000 ? available : null,
  };
}

export function codexAccount(locate: CodexOptions["locate"], clock: SessionClock) {
  async function request(check: CheckOptions, method: string, params: Fields, accountKey?: string) {
    const program = locate(check.env);
    if (!program) throw new Error("Codex is unavailable");
    return isolatedCodex(program, check, clock, "limits", async (rpc) => {
      if (accountKey) {
        const status = await rpc.request(
          "account/rateLimits/read",
          { excludeResetCreditDetails: false },
          requestTimeoutMs,
        );
        const profile = await rpc.request("account/read", { refreshToken: false }, 2500);
        const email =
          isFields(profile) && isFields(profile.account) ? profile.account.email : undefined;
        if (
          !isFields(status) ||
          planAccount(email, status.accountId).account?.key !== accountKey ||
          !codexLimits(status, check.clean).banked
        )
          throw new Error("The reset is no longer available for this account.");
      }
      let observed = 0;
      const reply = await rpc.request(method, params, requestTimeoutMs, () => {
        observed = nextLimitObservation();
      });
      const info =
        method === "account/rateLimits/read"
          ? await rpc.request("account/read", { refreshToken: false }, 2500).catch(() => null)
          : null;
      const profile = isFields(info) && isFields(info.account) ? info.account : null;
      return {
        reply,
        observed,
        ...planAccount(profile?.email, isFields(reply) ? reply.accountId : undefined),
      };
    });
  }
  return {
    async readLimits(check: CheckOptions) {
      const { reply, observed, account } = await request(check, "account/rateLimits/read", {
        excludeResetCreditDetails: false,
      }).catch(() => {
        throw new Error("Codex could not read the plan limits");
      });
      return { ...codexLimits(reply, check.clean), observed, ...(account && { account }) };
    },
    async spendReset(
      check: CheckOptions,
      accountKey?: string,
      _handle?: string,
      requestId?: string,
    ) {
      const { reply } = await request(
        check,
        "account/rateLimitResetCredit/consume",
        {
          idempotencyKey: requestId ?? randomUUID(),
        },
        accountKey,
      ).catch(() => {
        throw new Error("Codex did not confirm spending a banked reset");
      });
      const outcome = isFields(reply) ? reply.outcome : undefined;
      if (outcome === "reset" || outcome === "alreadyRedeemed") return;
      if (outcome === "noCredit") throw new Error("Codex has no banked resets available");
      if (outcome === "nothingToReset") throw new Error("No Codex window is eligible for a reset");
      throw new Error("Codex did not confirm spending a banked reset");
    },
  };
}

function fill(
  window: LimitWindow,
  previous: LimitWindow | undefined,
  now: number,
  published?: LimitWindow,
): LimitWindow {
  const reset = startsNewWindow(previous?.resetsAt != null ? previous : published, window, now);
  return {
    ...window,
    scope: window.scope ?? previous?.scope ?? null,
    percentUsed: window.percentUsed ?? (reset ? null : (previous?.percentUsed ?? null)),
    resetsAt: window.resetsAt ?? previous?.resetsAt ?? null,
    lengthMs: window.lengthMs ?? previous?.lengthMs ?? null,
  };
}

export class CodexLimits {
  #clock: SessionClock;
  #sink: Pick<AdapterOpenOptions, "report" | "latestLimits" | "clean">;
  #pending = new Map<string, { window: LimitWindow; order: number; published?: LimitWindow }>();
  #timer?: unknown;
  #next = 0;

  constructor(
    clock: SessionClock,
    sink: Pick<AdapterOpenOptions, "report" | "latestLimits" | "clean">,
  ) {
    this.#clock = clock;
    this.#sink = sink;
  }

  update(params: unknown) {
    if (!isFields(params) || !isFields(params.rateLimits)) return;
    const windows = windowsOf(params.rateLimits, this.#sink.clean);
    if (!windows.length) return;
    const latest = this.#sink.latestLimits?.();
    for (const window of windows) {
      if (this.#pending.size === maxLimitWindows && !this.#pending.has(window.id)) continue;
      const published = latest?.windows.find((w) => w.id === window.id);
      const pending = this.#pending.get(window.id);
      this.#pending.set(window.id, {
        window: fill(
          window,
          pending?.published === published ? pending?.window : undefined,
          this.#clock.now(),
          published,
        ),
        order: nextLimitObservation(),
        published,
      });
    }
    if (this.#timer !== undefined) return;
    const delay = this.#next - this.#clock.now();
    if (delay <= 0) this.#flush(display(params.rateLimits.planType, this.#sink.clean));
    else this.#timer = this.#clock.setTimeout(() => this.#flush(null), delay);
  }

  #flush(plan: string | null) {
    this.#timer = undefined;
    this.#next = this.#clock.now() + 10_000;
    const latest = this.#sink.latestLimits?.();
    const observations = new Map<string, number>();
    const windows: LimitWindow[] = [];
    for (const [id, { window, order }] of this.#pending) {
      const old = latest?.windows.find((candidate) => candidate.id === id);
      observations.set(id, order);
      windows.push(fill(window, old, this.#clock.now()));
    }
    this.#pending.clear();
    this.#sink.report({ type: "limits", limits: { plan, banked: null, windows, observations } });
  }

  pendingReset() {
    if (!this.#pending.size) return null;
    const latest = this.#sink.latestLimits?.();
    const windows = new Map(latest?.windows.map((window) => [window.id, window]));
    for (const [id, { window, published }] of this.#pending) {
      if (windows.get(id) === published)
        windows.set(id, fill(window, published, this.#clock.now()));
    }
    const reading = normaliseLimits(
      { plan: null, banked: null, windows: [...windows.values()] },
      () => {},
    );
    return resolveReset("codex", null, this.#clock.now(), reading);
  }

  close() {
    this.#clock.clearTimeout(this.#timer);
    this.#pending.clear();
  }
}
