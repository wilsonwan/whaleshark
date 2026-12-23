import { agentFieldsFeature, androidAppName, type AgentPreferences } from "@whaleshark/protocol";

/** Whether the client is an Android app from before it sent back the fields it does not know. */
export function leavesOutVariables(client: {
  app?: string;
  features?: readonly string[];
}): boolean {
  return client.app === androidAppName && !client.features?.includes(agentFieldsFeature);
}

/** The preferences to save, with the variables that each agent has now. */
export function keepVariables(now: AgentPreferences, next: AgentPreferences): AgentPreferences {
  const kept = { ...next };
  for (const [agent, { env }] of Object.entries(now))
    if (env) kept[agent] = { ...next[agent], env };
  return kept;
}
