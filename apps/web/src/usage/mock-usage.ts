import { banked } from "./usage";
import type { AgentLimits, UsageSource } from "@whaleshark/protocol";
import { type Agent, type SessionSource, failed, ok } from "../sessions";

export const sampleUsageSources: readonly UsageSource[] = [
  { agent: "sample-ready", name: "Sample agent", history: true, limits: true },
  { agent: "sample-careful", name: "Sample agent, no auto mode", history: true, limits: true },
  { agent: "sample-unknown", name: "Sample agent, state unknown", history: true, limits: false },
];

export function mockUsage(
  agents: readonly Agent[],
  {
    sources = sampleUsageSources,
    answers,
    ownName,
  }: {
    sources?: readonly UsageSource[];
    answers: () => Readonly<Record<string, boolean>> | undefined;
    ownName: (agent: string) => string | undefined;
  },
): Pick<SessionSource, "usageLimits" | "usageSources" | "spendReset"> {
  const now = Date.now();
  const empty = { limits: null, message: null, readAt: null, spendReset: false };
  const readings: AgentLimits[] = [
    {
      ...empty,
      agent: "sample-signed-out",
      state: "failed",
      message: "Sign in to read plan limits.",
    },
    { ...empty, agent: "sample-careful", state: "waiting" },
    { ...empty, agent: "sample-missing", state: "missing" },
    {
      agent: "sample-ready",
      state: "ok",
      readAt: now,
      spendReset: true,
      message: null,
      limits: {
        plan: "Sample plan",
        banked: 2,
        windows: [
          {
            id: "session",
            label: "Session",
            scope: "All models",
            percentUsed: 100,
            resetsAt: now + 240_000,
            lengthMs: 18_000_000,
          },
          {
            id: "weekly",
            label: "Weekly",
            scope: null,
            percentUsed: 42.5,
            resetsAt: now + 86_400_000,
            lengthMs: 604_800_000,
          },
          {
            id: "extra",
            label: "Extra usage",
            scope: null,
            percentUsed: null,
            resetsAt: null,
            lengthMs: null,
          },
        ],
      },
    },
  ];
  function answered(entry: AgentLimits): AgentLimits {
    const { agent } = entry;
    const answer = answers()?.[agent];
    const isAsked = answers() && sources.some((row) => row.agent === agent && row.limits);
    if (answer || !isAsked) return { ...entry };
    return { ...empty, agent, state: "missing", choice: answer === false ? "no" : "open" };
  }
  return {
    usageSources: async () =>
      ok(sources.map((row) => ({ ...row, name: ownName(row.agent) ?? row.name }))),
    usageLimits: async () => ok({ agents: readings.map(answered) }),
    async spendReset({ agent }) {
      const listed = agents.find((row) => row.id === agent);
      const entry = readings.find((row) => row.agent === agent);
      const balance = listed && banked(listed, entry);
      if (!balance || !entry?.limits) return failed("No banked reset is available.", "unsupported");
      entry.limits = {
        ...entry.limits,
        banked: balance - 1,
        windows: entry.limits.windows.map((window) =>
          window.percentUsed === 100 ? { ...window, percentUsed: 0 } : window,
        ),
      };
      entry.readAt = Date.now();
      return ok({ ...entry });
    },
  };
}
