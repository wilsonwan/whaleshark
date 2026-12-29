import { catalog } from "./acp-catalog.ts";
import { copilotSkills } from "./skills/folders.ts";
import { copilotLimits, copilotQuery, copilotSignedIn, copilotUsage } from "./copilot-usage.ts";
import { readId } from "./acp-answers.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { isObject } from "./acp-updates.ts";
import { toolSearchTitle } from "./tool-words.ts";

const prefix = "https://agentclientprotocol.com/protocol/session-modes#";
export const agentMode = prefix + "agent";
export function copilotModeName(id: unknown) {
  if (id === agentMode) return "Agent";
  if (id === prefix + "plan") return "Plan";
  if (id === prefix + "autopilot") return "Autopilot";
  return "unknown";
}

export function copilotPermission(options: readonly unknown[]) {
  const matches = options.filter((option) => isObject(option) && option.id === "allow_all");
  const [option] = matches;
  const value = matches.length === 1 && isObject(option) ? option.currentValue : undefined;
  return value === "auto" || value === "off" || value === "on" ? value : "unknown";
}

export function copilotPolicy(options: readonly unknown[]): boolean {
  const seen = new Set<string>();
  for (const option of options) {
    if (!isObject(option)) return false;
    const id = readId(option.id);
    if (!id || seen.has(id)) return false;
    seen.add(id);
    if (id === "mode" && (option.type !== "select" || option.category !== "mode")) return false;
    if (id !== "allow_all") continue;
    if (option.type !== "select" || !Array.isArray(option.options)) return false;
    const values = new Set<string>();
    for (const entry of option.options) {
      if (!isObject(entry) || typeof entry.name !== "string" || !entry.name.trim()) return false;
      const value = readId(entry.value);
      if (!value || values.has(value)) return false;
      const label = entry.name.trim().toLowerCase();
      if ((label === "on" || label === "off") && label !== value) return false;
      values.add(value);
    }
    if (!values.has("off")) return false;
  }
  return copilotPermission(options) !== "unknown";
}

/** Whether a text is one absolute path. A name with a space counts when it ends in an extension. */
function isOnePath(text: string): boolean {
  if (!/^(?:\/|[a-z]:[\\/]|\\\\)/iu.test(text) || /[\r\n]/u.test(text)) return false;
  const folders = text.split(/[\\/]/u);
  const name = folders.pop()!;
  return (
    folders.every((folder) => folder === folder.trim()) &&
    (!/\s/u.test(name) || /^\S[^.]*\.[^\s.]+$/u.test(name))
  );
}

/** The CLI sends these as if the model had written them, each as one whole chunk. */
function programSays(chunk: string) {
  if (chunk === "Error: No response was returned. Send your message again to retry.")
    return "no-answer";
  const info = /^Info: (.+)$/su.exec(chunk)?.[1];
  if (info === undefined) return undefined;
  return info === "Operation cancelled by user" || isOnePath(info) ? "aside" : undefined;
}

export const copilot: AcpHooks = {
  id: "copilot",
  tools: true,
  uniqueServerName: true,
  listToolsOnce: true,
  models: true,
  sessionModelDefaults: true,
  headlessSignedIn: copilotSignedIn,
  async headlessModels(run, clean) {
    const result = await copilotQuery(run, "models.list");
    return catalog(result?.models, undefined, clean, (row) => {
      const supports = isObject(row.capabilities) ? row.capabilities.supports : undefined;
      return {
        id: row.id,
        levels:
          row.supportedReasoningEfforts ??
          (isObject(supports) ? supports.reasoning_effort : undefined),
        defaultLevel: row.defaultReasoningEffort,
      };
    });
  },
  name: "GitHub Copilot CLI",
  setup: {
    install: {
      command: "curl -fsSL https://gh.io/copilot-install | bash",
      docs: "https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli",
      update: ["update"],
      env: { PREFIX: "", VERSION: "" },
    },
    signIn: { args: ["login", "--device-code"] },
  },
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
  skills: copilotSkills,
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
  modes: { ask: agentMode, auto: agentMode, "full-access": agentMode },
  permissionOption: { id: "allow_all", values: { ask: "off", auto: "auto", "full-access": "on" } },
  modeAllowed: (_, options) => copilotPolicy(options),
  referenceOnPrompt: true,
  programSays,
  tool: ({ title, input, output, text }, mapped) =>
    title === toolSearchTitle && mapped.kind === "search"
      ? {
          kind: "other",
          name: title,
          summary: null,
          input: input.json,
          output: text ?? output.json,
          outputTruncated: mapped.outputTruncated,
        }
      : undefined,
};
