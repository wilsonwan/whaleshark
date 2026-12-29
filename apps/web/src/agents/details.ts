import type { AgentDetail, AgentDetails, AgentLook } from "@whaleshark/protocol";
import type { MachineSettings } from "../sessions";
import { isOff, withSetup, type AgentChoices } from "./preferences";

type Settings = Pick<MachineSettings, "agentPreferences" | "agentDetails"> | null | undefined;

function withDetail(details: AgentDetails | undefined, agent: string, detail: AgentDetail) {
  const { [agent]: _before, ...others } = details ?? {};
  const kept = Object.entries(detail).filter(([, value]) => value !== undefined);
  return kept.length > 0 ? { ...others, [agent]: Object.fromEntries(kept) as AgentDetail } : others;
}

/** The details with another name or colour for one agent. Undefined takes the person's away. */
export function withLook(
  details: AgentDetails | undefined,
  agent: string,
  look: { [field in keyof AgentLook]: AgentLook[field] | undefined },
): AgentDetails {
  return withDetail(details, agent, { ...details?.[agent], ...look } as AgentDetail);
}

/** Whether the person took the agent out of the list on the computer with these settings. */
export function isRemoved(settings: Settings, agent: string): boolean {
  return (
    settings?.agentDetails?.[agent]?.removed === true && isOff(settings.agentPreferences, agent)
  );
}

/**
 * The choices with an agent turned on or off, or removed, which is off too. Turned on or off, it
 * is no removed one any more, also where an older app had turned a removed one on.
 */
export function turned(
  settings: AgentChoices | null | undefined,
  agent: string,
  to: "on" | "off" | "removed",
): AgentChoices {
  const { agentPreferences } = withSetup(settings ?? undefined, agent, (setup) => ({
    ...setup,
    off: to === "on" ? undefined : true,
  }));
  const details = settings?.agentDetails;
  const { removed: before, ...look } = details?.[agent] ?? {};
  const changesDetails = details && (to === "removed" || before);
  return {
    agentPreferences,
    ...(changesDetails && {
      agentDetails: withDetail(details, agent, {
        ...look,
        ...(to === "removed" && { removed: true }),
      }),
    }),
    changed: {
      agentPreferences: [`${agent}/off`],
      ...(changesDetails && { agentDetails: [agent] }),
    },
  };
}
