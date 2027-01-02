import { wingetAlone } from "./adapter.ts";
import {
  contextTierSchema,
  agentModelSchema,
  type ContextTier,
  type AgentModel,
} from "@whaleshark/protocol";
import type { TextCleaner } from "./clean-text.ts";
import type { Fields } from "./acp-updates.ts";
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

function longContextPrice(base: Fields, longer: Fields) {
  const increases: string[] = [];
  let complete = true;
  for (const [key, label] of [
    ["inputPrice", "input"],
    ["outputPrice", "output"],
    ["cacheReadPrice", "cache read"],
    ["cacheWritePrice", "cache write"],
    ["cacheWrite1hPrice", "1h cache write"],
  ] as const) {
    const from = base[key];
    const to = longer[key];
    if (key.startsWith("cache") && from === undefined && to === undefined) continue;
    if (
      typeof from !== "number" ||
      typeof to !== "number" ||
      !Number.isFinite(from) ||
      !Number.isFinite(to) ||
      from < 0 ||
      to < 0
    ) {
      complete = false;
      continue;
    }
    if (to > from) {
      const ratio = to / from;
      increases.push(Number.isFinite(ratio) ? ratio + "× " + label : label + " costs more");
    }
  }
  if (increases.length) return { extraCost: true, priceNote: increases.join(", ") };
  return { extraCost: complete ? false : null };
}

function reportedWindows(row: Fields, limits: Fields | undefined) {
  const prices =
    isObject(row.billing) && isObject(row.billing.tokenPrices)
      ? row.billing.tokenPrices
      : undefined;
  const longer = prices && isObject(prices.longContext) ? prices.longContext : undefined;
  const advertised =
    Array.isArray(row.supportedContextTiers) && row.supportedContextTiers.includes("long_context");
  if (!longer && !advertised) return;
  const output = limits?.max_output_tokens ?? 0;
  // Copilot reports prompt budgets separately from the output allowance.
  function total(prompt: unknown) {
    if (
      typeof prompt === "number" &&
      Number.isSafeInteger(prompt) &&
      prompt > 0 &&
      typeof output === "number" &&
      Number.isSafeInteger(output) &&
      output >= 0
    )
      return prompt + output;
  }
  const standard = total(prices?.maxPromptTokens ?? limits?.max_prompt_tokens);
  const extended = total(longer?.maxPromptTokens) ?? limits?.max_context_window_tokens;
  if (!standard || typeof extended !== "number" || extended <= standard) return;
  return [
    { id: "default", tokens: standard, extraCost: false },
    {
      id: "long_context",
      tokens: extended,
      ...(prices && longer ? longContextPrice(prices, longer) : { extraCost: null }),
    },
  ];
}

function modelDetails(row: Fields, clean: TextCleaner) {
  const info: Partial<AgentModel> = {};
  const line = (value: unknown, max: number) =>
    typeof value === "string" ? clean.line(value, max) || undefined : undefined;
  const metadata = isObject(row.metadata) ? row.metadata : undefined;
  const date = agentModelSchema.shape.retirementDate.safeParse(
    metadata?.retirementDate ?? metadata?.retirement_date ?? row.retirementDate,
  ).data;
  if (date) info.retirementDate = date;
  const note = line(
    isObject(row.warningText) ? row.warningText.dataRetention : row.retentionNote,
    512,
  );
  if (note) info.retentionNote = note;
  const limits =
    isObject(row.capabilities) && isObject(row.capabilities.limits)
      ? row.capabilities.limits
      : undefined;
  const windows = reportedWindows(row, limits);
  const source = windows ?? row.contextTiers ?? limits?.context_tiers;
  const tiers: ContextTier[] = [];
  if (Array.isArray(source))
    for (const value of source as unknown[]) {
      if (!isObject(value)) continue;
      const tier = contextTierSchema.safeParse({
        id: value.id,
        tokens: value.tokens ?? value.max_context_window_tokens,
        extraCost: typeof value.extraCost === "boolean" ? value.extraCost : null,
        priceNote: line(value.priceNote, 256),
      }).data;
      if (tier && clean.whole(tier.id) === tier.id && !tiers.some((t) => t.id === tier.id))
        tiers.push(tier);
      if (tiers.length === 32) break;
    }
  if (tiers.length) {
    info.contextTiers = tiers;
    const preferred = tiers.find((t) => t.id === (windows ? "default" : row.defaultContextTier));
    if (preferred) info.defaultContextTier = preferred.id;
  }
  return info;
}

export const copilot: AcpHooks = {
  id: "copilot",
  tools: true,
  uniqueServerName: true,
  listToolsOnce: true,
  models: true,
  sessionModelDefaults: true,
  headlessSignedIn: copilotSignedIn,
  async headlessModels(run, clean, inspect) {
    const result = await copilotQuery(run, "models.list");
    return catalog(result?.models, result?.defaultModelId, clean, (row) => {
      const supports = isObject(row.capabilities) ? row.capabilities.supports : undefined;
      const custom = isObject(row.customModel) || row.isCustom === true;
      const levels =
        row.supportedReasoningEfforts ??
        (isObject(supports) ? supports.reasoning_effort : undefined);
      if (
        typeof row.id === "string" &&
        (!Array.isArray(levels) ||
          (levels.length > 0 &&
            (!row.defaultReasoningEffort ||
              (custom && !levels.includes(row.defaultReasoningEffort)))) ||
          (custom && !levels.length))
      )
        inspect.add(row.id);
      return {
        id: row.id,
        levels,
        metadata: modelDetails(row, clean),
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
      windows: { command: "winget install --id GitHub.Copilot --exact " + wingetAlone },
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
