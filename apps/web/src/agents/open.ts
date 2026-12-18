import { openSettings } from "../shell/overlays";

const prefix = "agent:";

/** The name Settings finds an agent's row by. */
export function agentSettingName(agent: string): string {
  return prefix + agent;
}

/** The agent a setting name points at, or null for any other setting. */
export function agentOfSetting(name: string | undefined): string | null {
  return name?.startsWith(prefix) ? name.slice(prefix.length) : null;
}

/** Opens Settings on the agents page with the agent's row shown and opened. */
export function openAgentSettings(agent: string) {
  openSettings("agents", agentSettingName(agent));
}
