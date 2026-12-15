import { join } from "node:path";
import { limitsSchema, type AgentLimits } from "@whaleshark/protocol";
import { z } from "zod";
import { readBounded } from "../bundle/manifest.ts";

const record = z.object({
  account: limitsSchema.shape.account.unwrap().shape.key,
  recordedAt: z.int().positive(),
  credits: limitsSchema.shape.credits.unwrap(),
});

export function withRecordedResets(entry: AgentLimits, dataDir: string, now: number): AgentLimits {
  const { limits } = entry;
  if (entry.agent !== "claudecode" || !limits?.account || limits.banked !== null || limits.credits)
    return entry;
  try {
    const saved = record.parse(
      JSON.parse(readBounded(join(dataDir, "claude-reset-record.json"), 16384).toString("utf8")),
    );
    if (saved.account !== limits.account.key || saved.recordedAt > now) return entry;
    const credits = saved.credits.filter((c) => c.expiresAt !== null && c.expiresAt > now);
    if (!credits.length) return entry;
    return { ...entry, limits: { ...limits, credits, creditsRecordedAt: saved.recordedAt } };
  } catch {
    return entry;
  }
}

export function planForClient(
  entry: AgentLimits,
  dataDir: string,
  now: number,
  includeScopedCredits = false,
): AgentLimits {
  if (includeScopedCredits) return withRecordedResets(entry, dataDir, now);
  if (!entry.limits?.credits?.some((c) => c.kind === "fable")) return entry;
  const limits = { ...entry.limits };
  delete limits.credits;
  delete limits.creditsRecordedAt;
  return { ...entry, limits };
}
