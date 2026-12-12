import type { AgentLimits } from "@whaleshark/protocol";
import type { Agent, SessionSource } from "../sessions/data";
import { failed, ok } from "../sessions/project-actions";

export function mockUsage(
  agents: readonly Agent[],
): Pick<SessionSource, "usageLimits" | "spendReset"> {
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
  return {
    usageLimits: async () => ok({ agents: readings.map((entry) => ({ ...entry })) }),
    async spendReset({ agent }) {
      const listed = agents.find((row) => row.id === agent);
      const entry = readings.find((row) => row.agent === agent);
      if (
        listed?.state !== "ready" ||
        !listed.capabilities.limits ||
        !listed.capabilities.spendReset ||
        entry?.state !== "ok" ||
        !entry.spendReset ||
        !entry.limits?.banked
      )
        return failed("No banked reset is available.", "unsupported");
      entry.limits = {
        ...entry.limits,
        banked: entry.limits.banked - 1,
        windows: entry.limits.windows.map((window) =>
          window.percentUsed === 100 ? { ...window, percentUsed: 0 } : window,
        ),
      };
      entry.readAt = Date.now();
      return ok({ ...entry });
    },
  };
}
