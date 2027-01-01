import {
  modeName,
  permissionModes,
  projectTrusts,
  trustNames,
  type PermissionMode,
  type ProjectTrust,
} from "../permissions";
import {
  newProjectsFolder,
  worktreePreparationFeature,
  type ArchiveAfterMerge,
  type BranchNamingChoice,
  type GitTextStyle,
  type NewSessionAgent,
  type TitleWriter,
} from "@whaleshark/protocol";
import { hasFeature, type MachineSettings, type SettingsChange } from "../sessions";
import type { Setting } from "./setting";

type Key = keyof MachineSettings;
type KeysOf<Value> = {
  [K in Key]-?: NonNullable<MachineSettings[K]> extends Value ? K : never;
}[Key];

const onOff = (value: boolean) => (value ? "On" : "Off");

function flag(id: KeysOf<boolean>, group?: string): Setting<boolean> {
  return {
    id,
    group,
    read: (settings) => settings[id],
    change: (value) => ({ [id]: value }) as unknown as SettingsChange,
    show: onOff,
  };
}

function count(id: KeysOf<number>, group?: string): Setting<number> {
  return {
    id,
    group,
    read: (settings) => settings[id],
    change: (value) => ({ [id]: value }) as unknown as SettingsChange,
    show: String,
  };
}

/** A setting of two named values, shown as a switch. */
function choice<K extends "agentSettingsAccess" | "agentAnswerScope">(
  id: K,
  off: MachineSettings[K],
  on: MachineSettings[K],
): Setting<boolean> {
  return {
    id,
    read: (settings) => (settings[id] === on ? true : settings[id] === off ? false : undefined),
    change: (value) => ({ [id]: value ? on : off }) as unknown as SettingsChange,
    show: onOff,
  };
}

const worktrees = "worktrees";

export const defaultPermissionMode: Setting<string> = {
  id: "defaultPermissionMode",
  read: (settings) => settings.defaultPermissionMode,
  change: (value) => ({ defaultPermissionMode: value as PermissionMode }),
  show: modeName,
};

function sameAgentModelAndLevel(a: TitleWriter | null, b: TitleWriter | null) {
  if (a === "api" || b === "api") return a === b;
  return a?.agent === b?.agent && a?.model === b?.model && a?.thinkingLevel === b?.thinkingLevel;
}

export const titleWriter: Setting<TitleWriter | null> = {
  id: "titleWriter",
  read: (settings) => settings.titleWriter,
  change: (value) => ({ titleWriter: value }),
  same: sameAgentModelAndLevel,
};

export const titleInstructions: Setting<string> = {
  id: "titleInstructions",
  read: (settings) => settings.titleInstructions,
  change: (value) => ({ titleInstructions: value }),
  show: (value) => value || "No instructions",
};

export const newSessionAgent: Setting<NewSessionAgent | null> = {
  id: "newSessionAgent",
  read: (settings) => settings.newSessionAgent,
  change: (value) => ({ newSessionAgent: value }),
  same: (a, b) => sameAgentModelAndLevel(a, b) && a?.fast === b?.fast,
};

export const defaultProjectTrust: Setting<ProjectTrust> = {
  id: "defaultProjectTrust",
  read: (settings) => settings.defaultProjectTrust,
  change: (value) => ({ defaultProjectTrust: value }),
  show: (value) => trustNames[value],
};

export const modeItems = permissionModes.map((mode) => ({ value: mode, label: modeName(mode) }));
export const trustItems = projectTrusts.map((trust) => ({
  value: trust,
  label: trustNames[trust],
}));

export const branchPrefix: Setting<string> = {
  id: "branchPrefix",
  group: worktrees,
  read: (settings) => settings.branchPrefix,
  change: (value) => ({ branchPrefix: value }),
  show: (value) => value || "No word",
};

export const branchNamingItems: readonly { value: BranchNamingChoice; label: string }[] = [
  { value: "prefix", label: "Fixed" },
  { value: "semantic", label: "Semantic" },
  { value: "custom", label: "Custom" },
];

export const branchNaming: Setting<BranchNamingChoice> = {
  id: "branchNaming",
  group: worktrees,
  read: (settings) => settings.branchNaming,
  change: (value) => ({ branchNaming: value }),
  show: (value) => branchNamingItems.find((item) => item.value === value)?.label ?? value,
};

export const branchInstructions: Setting<string> = {
  id: "branchInstructions",
  group: worktrees,
  read: (settings) => settings.branchInstructions,
  change: (value) => ({ branchInstructions: value }),
  show: (value) => value || "No instructions",
};

const gitText = "gitText";

export const gitTextStyleItems: readonly { value: GitTextStyle; label: string }[] = [
  { value: "repository", label: "Like this repository" },
  { value: "conventional", label: "Conventional Commits" },
  { value: "custom", label: "Your rules" },
];

export const gitTextStyleName = (style: GitTextStyle) =>
  gitTextStyleItems.find((item) => item.value === style)!.label;

export const gitTextStyle: Setting<GitTextStyle> = {
  id: "gitTextStyle",
  group: gitText,
  read: (settings) => settings.gitTextStyle,
  change: (value) => ({ gitTextStyle: value }),
  show: gitTextStyleName,
};

const maxShownRules = 60;

export const gitTextRules: Setting<string> = {
  id: "gitTextRules",
  group: gitText,
  read: (settings) => settings.gitTextRules,
  change: (value) => ({ gitTextRules: value }),
  show: (value) => {
    const text = value.trim().replaceAll(/\s+/g, " ");
    if (!text) return "No rules";
    return text.length > maxShownRules ? text.slice(0, maxShownRules).trimEnd() + "…" : text;
  },
};

export const pullRequestTemplate: Setting<boolean> = {
  id: "pullRequestTemplate",
  read: (settings) => settings.pullRequestTemplate,
  change: (value) => ({ pullRequestTemplate: value }),
  show: (value) => (value ? "On" : "Off"),
};

export const gitAutoPull = flag("gitAutoPull");

export const dropAgentCredit: Setting<boolean> = {
  id: "dropAgentCredit",
  read: (settings) => settings.dropAgentCredit,
  change: (value) => ({ dropAgentCredit: value }),
  show: (value) => (value ? "On" : "Off"),
};

export const worktreeFolder: Setting<string | null> = {
  id: "worktreeFolder",
  group: worktrees,
  read: (settings) => settings.worktreeFolder,
  change: (value) => ({ worktreeFolder: value }),
  show: (value) => value ?? "Default",
};

export const projectsFolder: Setting<string | null> = {
  id: "projectsFolder",
  read: (settings) => settings.projectsFolder,
  change: (value) => ({ projectsFolder: value }),
  show: (value) => value ?? newProjectsFolder,
};

export const archiveTimes = [
  { value: "off", label: "Off" },
  { value: "now", label: "At once" },
  { value: "day", label: "After a day" },
  { value: "week", label: "After a week" },
] as const;
export const archiveAfterMerge: Setting<ArchiveAfterMerge> = {
  id: "archiveAfterMerge",
  read: (settings) => settings.archiveAfterMerge,
  change: (value) => ({ archiveAfterMerge: value }),
  show: (value) => archiveTimes.find((item) => item.value === value)?.label ?? value,
};

export const worktreeIdleDays = count("worktreeIdleDays", worktrees);
export const prepareWorktrees: Setting<boolean> = {
  ...flag("prepareWorktrees", worktrees),
  supports: (connection) => hasFeature(connection, worktreePreparationFeature),
  read: (settings) => settings.prepareWorktrees ?? false,
};
export const worktreeSweep = flag("worktreeSweep", worktrees);
export const continueAfterLimit = flag("continueAfterLimit");
export const snoozeUntilLimit = flag("snoozeUntilLimit");
export const updateByItself = flag("updateByItself");
export const updateAgents = flag("updateAgents");
export const checkAgentUpdates = flag("checkAgentUpdates");
export const promptSuggestions = flag("promptSuggestions");
export const keepAwake = flag("keepAwake");
export const keepRecord = flag("keepRecord");
export const agentBrowserAccess = flag("agentBrowserAccess");
export const allowPortForwardStreams = flag("allowPortForwardStreams");
export const discoverSessionPorts = flag("discoverSessionPorts");
export const subagentDepth = count("subagentDepth");
export const subagentsRunning = count("subagentsRunning");
export const subagentFailures = count("subagentFailures");
export const agentSettingsAccess = choice("agentSettingsAccess", "default", "widened");
export const agentAnswerScope = choice("agentAnswerScope", "started", "any");
