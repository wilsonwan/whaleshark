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
  { page: "general", name: "Colours", terms: "colour mode color theme light dark appearance look" },
  { page: "general", name: "Font", terms: "typeface" },
  { page: "general", name: "Code font", terms: "monospace" },
  { page: "general", name: "Zoom", terms: "UI scale size compact comfortable" },
  { page: "general", name: "Message size", terms: "message text px" },
  { page: "general", name: "Code size", terms: "text px" },
  {
    page: "general",
    name: "At the top",
    terms: "sidebar entries at the top order hide forge bots automations",
  },
  {
    page: "general",
    name: "Same settings on all my devices",
    terms: "sync synchronise share everywhere computers phone",
  },
  ...Object.values(confirmations).map(({ name, terms }) => ({
    page: "general" as const,
    name,
    terms: terms + " confirm question dialog",
  })),
  { page: "notifications", name: "Approval", terms: "alert" },
  { page: "notifications", name: "Question", terms: "alert" },
  { page: "notifications", name: "Finished", terms: "alert done" },
  { page: "notifications", name: "Failed", terms: "alert error" },
  { page: "notifications", name: "Automation failed", terms: "alert error run" },
  {
    page: "notifications",
    name: "Show what is asked",
    terms: "alert question command answer text",
  },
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
  {
    page: "connections",
    name: "Keep running in the background",
    terms: "tray close window sign in startup autostart phone",
  },
  { page: "connections", name: "Removing Whaleshark", terms: "uninstall delete windows linux" },
  { page: "sessions", name: "Agent and model", terms: "default new sessions thinking level" },
  { page: "sessions", name: "Permissions", terms: "default permission mode" },
  {
    page: "sessions",
    name: "Suggest the next message",
    terms: "suggest next prompt composer prediction tab",
  },
  {
    page: "sessions",
    name: "Continue when the limit resets",
    terms: "continue after the limit resets usage",
  },
  {
    page: "sessions",
    name: "Snooze the session until then",
    terms: "snooze until the limit resets usage",
  },
  {
    page: "sessions",
    name: "Written by",
    terms: "title writer titles branch names pull request dictation clean-up model API",
  },
  {
    page: "sessions",
    name: "Model by API key",
    terms:
      "model API title writer connection kind address check OpenAI-compatible Anthropic OpenRouter local",
  },
  { page: "sessions", name: "Keep awake while an agent works", terms: "sleep suspend power" },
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
