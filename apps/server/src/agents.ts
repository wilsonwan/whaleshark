import { acpAdapter } from "./acp.ts";
import type { AgentAdapter } from "./adapter.ts";
import { antigravity } from "./antigravity.ts";
import { claudeCodeAdapter, installedClaudeCode } from "./claude-code.ts";
import { codexAdapter, installedCodex } from "./codex.ts";

/** The agents the production server offers. */
export const agents: readonly AgentAdapter[] = [
  claudeCodeAdapter({ locate: installedClaudeCode }),
  codexAdapter({ locate: installedCodex }),
  acpAdapter(antigravity),
];
