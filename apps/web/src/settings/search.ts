import { openSettings, type SettingsPage } from "../shell/overlays";
import { confirmations } from "./confirmations";

/** A single setting that Settings search finds, by the name its row shows. */
export interface SettingsItem {
  page: SettingsPage;
  name: string;
  /** Other words people may search it by. */
  terms?: string;
  /** The page it leads to, when that is not its row on `page`. */
  opens?: SettingsPage;
}

export const settingsItems: readonly SettingsItem[] = [
  { page: "general", name: "Colour mode", terms: "color theme light dark appearance" },
  { page: "general", name: "UI scale", terms: "zoom size" },
  { page: "general", name: "Font" },
  { page: "general", name: "Message text", terms: "size" },
  { page: "general", name: "Code font", terms: "monospace" },
  { page: "general", name: "Code size" },
  { page: "general", name: "Group sessions by", terms: "sidebar" },
  { page: "general", name: "Icon in session lists", terms: "sidebar" },
  ...Object.values(confirmations).map(({ name }) => ({
    page: "general" as const,
    name,
    terms: "confirm question dialog",
  })),
  { page: "notifications", name: "Approval", terms: "alert" },
  { page: "notifications", name: "Question", terms: "alert" },
  { page: "notifications", name: "Finished", terms: "alert done" },
  { page: "notifications", name: "Failed", terms: "alert error" },
  { page: "notifications", name: "Automation failed", terms: "alert error run" },
  { page: "notifications", name: "Count sessions that need you on the app's icon", terms: "badge" },
  { page: "notifications", name: "Test notification" },
  { page: "projects", name: "Default project trust", terms: "trust" },
  { page: "worktrees", name: "Worktree folder" },
  { page: "worktrees", name: "Fetch before creating a worktree" },
  { page: "worktrees", name: "Branch names" },
  { page: "worktrees", name: "Branch name prefix" },
  { page: "worktrees", name: "Branch name instructions" },
  { page: "worktrees", name: "Worktree cleanup", terms: "clean up" },
  { page: "worktrees", name: "Propose worktrees not used for", terms: "idle days" },
  { page: "worktrees", name: "Remove merged worktrees automatically" },
  { page: "connections", name: "Allow port forwarding from Windows" },
  { page: "agents", name: "Agent and model", terms: "default new sessions thinking level" },
  {
    page: "agents",
    name: "Title writer",
    terms: "branch name pull request dictation clean-up model API",
  },
  {
    page: "agents",
    name: "Model API",
    terms:
      "title writer connection kind address key check model OpenAI-compatible Anthropic OpenRouter local",
  },
  { page: "sessions", name: "Default permission mode", terms: "mode" },
  { page: "sessions", name: "Keep awake while an agent works", terms: "sleep suspend power" },
  { page: "sessions", name: "Continue after the limit resets", terms: "usage" },
  { page: "sessions", name: "Snooze until the limit resets", terms: "usage" },
  { page: "sessions", name: "Suggest next prompt", terms: "composer prediction tab" },
  { page: "agent-tools", name: "Maximum nesting depth", terms: "subagent" },
  { page: "agent-tools", name: "Maximum running at once per session", terms: "subagent" },
  { page: "agent-tools", name: "Stop after this many failed starts in a row", terms: "subagent" },
  { page: "agent-tools", name: "Let agents propose changes to protected settings" },
  { page: "agent-tools", name: "Let agents answer ordinary questions from other sessions" },
  { page: "about", name: "Version", terms: "app update copy system" },
  { page: "about", name: "Check for updates", terms: "update automatic release" },
  { page: "about", name: "Check now", terms: "update updates status" },
  { page: "about", name: "What's new", terms: "whats release notes changes changelog" },
  { page: "about", name: "Connections", terms: "server versions connected" },
  { page: "about", name: "Getting started", terms: "help first steps setup" },
  { page: "about", name: "Report a problem", terms: "help bug issue github feedback" },
  { page: "about", name: "Copy details for a bug report", terms: "report issue system" },
  { page: "about", name: "Open logs folder", terms: "log" },
  { page: "about", name: "Source code", terms: "project github repository" },
  {
    page: "about",
    name: "Licence",
    terms: "license mit legal copyright",
    opens: "licence",
  },
  {
    page: "about",
    name: "Open source licences",
    terms: "legal licenses third party notices copyright credits",
    opens: "licences",
  },
];

export function openSetting({ page, name, opens }: SettingsItem) {
  if (opens) openSettings(opens);
  else openSettings(page, name);
}

/** The items whose name or other words hold every word of the query, in their listed order. */
export function findSettings(query: string): SettingsItem[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return settingsItems.filter((item) => {
    const text = `${item.name} ${item.terms ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
