import type { AgentLimits } from "@whaleshark/protocol";

export function planForClient(entry: AgentLimits, includeScopedCredits = false): AgentLimits {
  if (includeScopedCredits) return entry;
  if (!entry.limits?.credits?.some((c) => c.kind === "fable")) return entry;
  const limits = { ...entry.limits };
  delete limits.credits;
  return { ...entry, limits };
}
