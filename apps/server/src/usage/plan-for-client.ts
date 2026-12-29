import type { AgentLimits } from "@whaleshark/protocol";

const updateApp =
  "Update this app. Then choose in Usage whether Whaleshark may ask this agent for its plan limits.";

export function planForClient(
  { choice, ...entry }: AgentLimits,
  { includeScopedCredits = false, takesChoice = false } = {},
): AgentLimits {
  const shown: AgentLimits = takesChoice
    ? { ...entry, ...(choice && { choice }) }
    : choice === "open" && !entry.limits
      ? { ...entry, state: "failed", message: updateApp }
      : entry;
  if (includeScopedCredits || !shown.limits?.credits?.some((c) => c.kind === "fable")) return shown;
  const limits = { ...shown.limits };
  delete limits.credits;
  return { ...shown, limits };
}
