import { acpAdapter } from "./acp.ts";
import type { AgentAdapter } from "./adapter.ts";
import { antigravity } from "./antigravity.ts";
import { claudeCodeAdapter, installedClaudeCode } from "./claude-code.ts";

/** The agents the production server offers. */
export const agents: readonly AgentAdapter[] = [
  claudeCodeAdapter({ locate: installedClaudeCode }),
  acpAdapter(antigravity),
];
