import { acpAdapter } from "./acp.ts";
import type { AgentAdapter } from "./adapter.ts";
import { antigravity } from "./antigravity.ts";
import { claudeCodeAdapter, installedClaudeCode } from "./claude-code.ts";
import { ClaudeResets } from "./claude-code-resets.ts";
import { codexAdapter, installedCodex } from "./codex.ts";
import { grok } from "./grok.ts";
import { copilot } from "./copilot.ts";
import { installedOpenCode, openCodeAdapter } from "./opencode.ts";
import { piAdapter } from "./pi.ts";

export const agents: readonly AgentAdapter[] = [
  claudeCodeAdapter({ locate: installedClaudeCode, resets: new ClaudeResets() }),
  codexAdapter({ locate: installedCodex }),
  acpAdapter(antigravity),
  piAdapter(),
  openCodeAdapter({ locate: installedOpenCode }),
  acpAdapter(copilot),
  acpAdapter(grok),
];
