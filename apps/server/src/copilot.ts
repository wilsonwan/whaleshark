import { copilotUsage, copilotLimits } from "./copilot-usage.ts";
import { readId } from "./acp-answers.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { isObject } from "./acp-updates.ts";

function offersOff(options: unknown): boolean {
  if (!Array.isArray(options)) return false;
  const values = new Set<string>();
  for (const entry of options) {
    if (!isObject(entry) || typeof entry.name !== "string" || !entry.name.trim()) return false;
    const value = readId(entry.value);
    if (!value || values.has(value)) return false;
    const label = entry.name.trim().toLowerCase();
    if ((label === "on" || label === "off") && label !== value) return false;
    values.add(value);
  }
  return values.has("off");
}

export function copilotPolicy(options: readonly unknown[]): boolean {
  const seen = new Set<string>();
  for (const option of options) {
    if (!isObject(option)) return false;
    const id = readId(option.id);
    if (!id || seen.has(id)) return false;
    seen.add(id);
    if (id === "sandbox" || id === "allow_all") {
      if (option.type !== "select" || option.currentValue !== "off" || !offersOff(option.options))
        return false;
    } else if (option.category === "permissions") return false;
  }
  return seen.has("sandbox") && seen.has("allow_all");
}

export const copilot: AcpHooks = {
  id: "copilot",
  name: "GitHub Copilot CLI",
  program: { file: "copilot" },
  args: ["--acp"],
  minimumVersion: "copilot",
  clientMeta: { "github.com/copilot": { interactive: true } },
  clientAccepted(meta) {
    const report = isObject(meta) ? meta["github.com/copilot"] : undefined;
    return !isObject(report) || report.interactive !== false;
  },
  promptUsage: copilotUsage,
  limitsEnv: { CI: "true" },
  readLimits: copilotLimits,
  commands: true,
  compactCommand: "compact",
  contextUsage: true,
  hiddenCommands: [
    "allow-all",
    "yolo",
    "permissions",
    "reset-allowed-tools",
    "sandbox",
    "add-dir",
    "model",
    "models",
    "plan",
    "autopilot",
    "goal",
    "remote",
    "share",
    "export",
    "collect-debug-logs",
    "delegate",
    "session",
    "sessions",
    "resume",
    "continue",
    "new",
    "clear",
    "reset",
    "fork",
    "branch",
    "rewind",
    "undo",
    "rename",
    "exit",
    "quit",
    "restart",
    "cd",
    "cwd",
    "worktree",
    "move",
    "mcp",
    "agent",
    "agents",
    "subagents",
    "plugin",
    "skills",
    "extension",
    "extensions",
    "config",
    "settings",
  ],
  modes: { "full-access": "app" },
  fullAccessBase: "interactive",
  modeAllowed: (mode, options) => mode === "full-access" && copilotPolicy(options),
};
