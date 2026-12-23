import { planAccount } from "./usage/identity.ts";
import { z } from "zod";
import type { AcpCommand, AcpHooks } from "./acp-hooks.ts";
import { isObject } from "./acp-updates.ts";
import { compareVersions, formatVersion, minimumVersions, parseVersion } from "./agent-versions.ts";

const count = z.int().nonnegative();
const snapshot = z.object({
  inputTokens: count,
  outputTokens: count,
  totalTokens: count,
  thoughtTokens: count,
  cachedReadTokens: count,
  cachedWriteTokens: count,
});

export const copilotUsage: NonNullable<AcpHooks["promptUsage"]> = (result, model) => {
  if (!isObject(result)) return;
  const usage = snapshot.safeParse(result.usage).data;
  if (!usage) return;
  const {
    inputTokens,
    outputTokens,
    totalTokens,
    thoughtTokens,
    cachedReadTokens,
    cachedWriteTokens,
  } = usage;
  const input = inputTokens - cachedReadTokens - cachedWriteTokens;
  if (input < 0 || thoughtTokens > outputTokens || inputTokens + outputTokens !== totalTokens)
    return;
  return {
    model: model?.toLowerCase() === "auto" ? null : model,
    input,
    output: outputTokens,
    reasoning: thoughtTokens,
    cacheRead: cachedReadTokens,
    cacheWrite: cachedWriteTokens,
  };
};

const names = {
  chat: "Chat",
  completions: "Completions",
  premium_interactions: "Premium interactions",
};

function percentage(value: unknown) {
  if (!isObject(value) || value.hasQuota !== true || value.isUnlimitedEntitlement !== false)
    return null;
  const { entitlementRequests: limit, remainingPercentage: remaining, usedRequests: used } = value;
  if (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0) return null;
  if (typeof remaining === "number" && remaining >= 0 && remaining <= 100) return 100 - remaining;
  if (typeof used !== "number" || used < 0) return null;
  const percent = (used / limit) * 100;
  return Number.isFinite(percent) ? percent : null;
}

function reset(value: unknown) {
  const iso = z.iso.datetime({ offset: true }).safeParse(value).data;
  const time = iso ? Date.parse(iso) : NaN;
  return Number.isSafeInteger(time) && time >= 0 ? time : null;
}

export async function copilotQuery(
  run: AcpCommand,
  method: "account.getQuota" | "models.list" | "auth.getStatus",
  identity?: (login: string) => void,
) {
  const raw = await run(["--headless", "--stdio"], {
    start: { method: "connect", params: { supportedTaskKinds: ["agent", "client", "shell"] } },
    query: { method, params: {} },
    notification: "account.authChanged",
    anyTime: method === "auth.getStatus",
    acceptsNotification: (params) =>
      method !== "models.list" || !isObject(params) || params.authInfo !== null,
    accepts(result) {
      if (
        !isObject(result) ||
        result.ok !== true ||
        (method === "models.list" && result.authInfo === null) ||
        result.protocolVersion !== 4 ||
        typeof result.version !== "string"
      )
        return false;
      if (isObject(result.authInfo) && typeof result.authInfo.login === "string")
        identity?.(result.authInfo.login);
      const version = parseVersion(result.version);
      return (
        !!version &&
        formatVersion(version) === result.version &&
        compareVersions(version, minimumVersions.copilot) >= 0
      );
    },
  });
  const reply: unknown = JSON.parse(raw);
  return isObject(reply) && isObject(reply.result) ? reply.result : undefined;
}

// The order of `copilot help environment` in 1.0.129.
const tokenVariables = ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"];

/** With a model provider of the person's own, Copilot needs no account on GitHub. */
export const copilotSignedIn: NonNullable<AcpHooks["headlessSignedIn"]> = async (run, env) => {
  if (env.COPILOT_PROVIDER_BASE_URL) return { known: true };
  const status = await copilotQuery(run, "auth.getStatus");
  if (status?.isAuthenticated === true) return { known: true };
  if (status?.isAuthenticated !== false) return { known: undefined };
  const token = tokenVariables.find((name) => env[name]);
  return token
    ? {
        known: undefined,
        note: `There is a token in ${token}, which is not confirmed yet. Send a message to see whether it works.`,
      }
    : { known: false };
};

// GitHub's individual monthly AI credit allowances, December 2026.
export function copilotPlan(quota: unknown) {
  if (
    !isObject(quota) ||
    quota.tokenBasedBilling !== true ||
    quota.hasQuota !== true ||
    quota.isUnlimitedEntitlement !== false
  )
    return null;
  switch (quota.entitlementRequests) {
    case 1500:
      return "Pro";
    case 7000:
      return "Pro+";
    case 20000:
      return "Max";
    default:
      return null;
  }
}

export const copilotLimits: NonNullable<AcpHooks["readLimits"]> = async (run) => {
  let login: string | undefined;
  const quotas = (
    await copilotQuery(run, "account.getQuota", (name) => {
      login = name;
    })
  )?.quotaSnapshots;
  const windows = [];
  if (isObject(quotas))
    for (const [id, label] of Object.entries(names)) {
      if (!Object.hasOwn(quotas, id)) continue;
      const value = quotas[id];
      windows.push({
        id,
        label,
        scope: null,
        lengthMs: null,
        percentUsed: percentage(value),
        resetsAt: isObject(value) ? reset(value.resetDate) : null,
      });
    }
  const account =
    !login && windows.length
      ? await copilotQuery(run, "auth.getStatus").catch(() => undefined)
      : undefined;
  if (account?.isAuthenticated === true && typeof account.login === "string") login = account.login;
  const host = typeof account?.host === "string" ? account.host : "github.com";
  return {
    ...planAccount(login, undefined, host.toLowerCase()),
    plan: isObject(quotas) ? copilotPlan(quotas.premium_interactions) : null,
    banked: null,
    windows,
  };
};
