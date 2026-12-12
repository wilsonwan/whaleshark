import type { AgentAdapter } from "./adapter.ts";
import { claudeCodeAdapter, installedClaudeCode } from "./claude-code.ts";
import { installedOpenCode, openCodeAdapter } from "./opencode.ts";

/** The agents the production server offers. */
export const agents: readonly AgentAdapter[] = [
  claudeCodeAdapter({ locate: installedClaudeCode }),
  openCodeAdapter({ locate: installedOpenCode }),
];
