import type { AgentAdapter } from "./adapter.ts";
import { claudeCodeAdapter, installedClaudeCode } from "./claude-code.ts";
import { codexAdapter, installedCodex } from "./codex.ts";
import { piAdapter } from "./pi.ts";

/** The agents the production server offers. */
export const agents: readonly AgentAdapter[] = [
  claudeCodeAdapter({ locate: installedClaudeCode }),
  codexAdapter({ locate: installedCodex }),
  piAdapter(),
];
