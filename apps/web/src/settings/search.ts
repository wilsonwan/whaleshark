import { commands, shortcutGroups } from "../commands";
import type { DesktopPlatform } from "../desktop";
import { openSettings, type SettingsPage } from "../shell/overlays";
import { confirmations } from "./confirmations";
import { existsOn, pagesOn, type Systems } from "./pages";

/** A single setting that Settings search finds, by the name its row shows. */
export interface SettingsItem {
  page: SettingsPage;
  name: string;
  /** Other words people may search it by. */
  terms?: string;
  needsDeliveryChoice?: boolean;
  needsMergeArchive?: boolean;
  needsBrowserAccess?: boolean;
  needsServerDiscovery?: boolean;
  needsServerForwarding?: boolean;
  needsTitleInstructions?: boolean;
  needsWindowsShell?: boolean;
  needsAutoPull?: boolean;
  /** The systems whose desktop app has it, when that is not every app and browser with the page. */
  systems?: Systems;
  /** The page it leads to, when that is not its row on `page`. */
  opens?: SettingsPage;
}

const everyDesktop: Systems = ["windows", "linux", "macos"];

export const settingsItems: readonly SettingsItem[] = [
  {
    page: "browser",
    name: "Search engine",
    terms: "browser web address duckduckgo google bing brave kagi ecosia custom url",
    systems: everyDesktop,
  },
  { page: "general", name: "Colours", terms: "colour mode color theme light dark appearance look" },
  { page: "general", name: "Light theme", terms: "make your own import export colours" },
  { page: "general", name: "Dark theme", terms: "make your own import export colours" },
  { page: "general", name: "Font", terms: "typeface" },
  { page: "general", name: "Code font", terms: "monospace" },
  { page: "general", name: "Zoom", terms: "UI scale size compact comfortable" },
  { page: "general", name: "Message size", terms: "message text px" },
  {
    page: "general",
    name: "Session summary",
    terms: "look card contents arrange order details branch usage context to-do",
  },
  { page: "general", name: "Code size", terms: "text px" },
  {
    page: "general",
    name: "Panel movement",
    terms:
      "animation animate motion speed duration slow fast transition slide sidebar pane folded none",
  },
  {
    page: "general",
    name: "Added and removed lines",
    terms:
      "changes diff colours colors red green blue orange colour blind color blindness contrast",
  },
  {
    page: "general",
    name: "How files start",
    terms: "changes diff files pull request automatic open unfolded folded collapsed expanded",
  },
  {
    page: "general",
    name: "What to show",
    terms: "conversations session mode minimal balanced full progress tool calls",
  },
  {
    page: "general",
    name: "Fold earlier reports",
    terms: "conversations subagents watched pull requests updates",
  },
  { page: "general", name: "Expand reasoning", terms: "conversations session thinking summaries" },
  {
    page: "general",
    name: "Open file links in",
    terms: "conversations answers files dialog side pane viewer",
  },
  {
    page: "general",
    name: "Open commit and pull request links in",
    terms: "conversations github git browser answers PRs",
  },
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
  {
    page: "general",
    name: "Keep running in the background",
    systems: ["linux"],
    terms: "system tray background close window notifications quit",
  },
  ...Object.values(confirmations).map(({ name, terms }) => ({
    page: "general" as const,
    name,
    terms: terms + " confirm question dialog",
  })),
  {
    page: "general",
    name: "Quit with Ctrl+Q",
    terms: "close exit leave app window shortcut hold keys press twice at once by mistake",
    systems: ["linux", "windows"],
  },
  {
    page: "notifications",
    name: "Notifications on this computer",
    terms: "alert all turn off mute",
  },
  { page: "notifications", name: "An agent asks for approval", terms: "alert sound trust secret" },
  { page: "notifications", name: "An agent has a question", terms: "alert sound" },
  {
    page: "notifications",
    name: "An agent finishes",
    terms: "alert sound finished done project coordinator",
  },
  { page: "notifications", name: "An agent fails", terms: "alert sound failed error" },
  { page: "notifications", name: "An automation fails", terms: "alert sound failed error run" },
  {
    page: "notifications",
    name: "Show what is asked",
    terms: "alert question command answer text",
  },
  {
    page: "notifications",
    name: "Count sessions that need you on the app's icon",
    terms: "badge",
    systems: ["linux"],
  },
  { page: "notifications", name: "Send a test", terms: "try notification alert" },
  { page: "projects", name: "Default folder trust", terms: "trust project" },
  { page: "worktrees", name: "Folder", terms: "worktree folder path place" },
  {
    page: "worktrees",
    name: "Branch names",
    terms: "branch name prefix fixed word semantic custom kind of work",
  },
  { page: "worktrees", name: "Your rules", terms: "branch name instructions custom rules" },
  { page: "worktrees", name: "Prepare worktrees while typing", terms: "checkout before send" },
  { page: "worktrees", name: "Fetch first", terms: "fetch before creating a worktree newest" },
  { page: "worktrees", name: "Clean up now", terms: "worktree cleanup remove delete" },
  { page: "worktrees", name: "Suggest worktrees not used for", terms: "propose idle days" },
  {
    page: "worktrees",
    name: "Remove merged ones by itself",
    terms: "remove merged worktrees automatically cleanup",
  },
  {
    page: "commits",
    name: "Style",
    terms:
      "commit message pull request title description conventional commits like this repository your rules ticket",
  },
  {
    page: "commits",
    name: "Your rules",
    terms: "commit message pull request title description instructions custom ticket",
  },
  {
    page: "commits",
    name: "Use the repository's template",
    terms: "pull request template description form",
  },
  {
    page: "commits",
    name: "Keep the default branch up to date",
    terms: "automatic git pull remote clean idle",
    needsAutoPull: true,
  },
  {
    page: "commits",
    name: "Leave out agent credit",
    terms: "co-author co-authored-by attribution merge squash commit message pull request",
  },
  {
    page: "windows",
    name: "Run the server in",
    terms: "windows linux wsl native local this computer restart",
  },
  {
    page: "windows",
    name: "Keep running in the background",
    terms: "windows wsl tray close window sign in startup autostart phone",
  },
  {
    page: "windows",
    name: "Uninstall Whaleshark",
    terms: "removing remove delete windows linux wsl",
  },
  {
    page: "windows",
    name: "Agent browser access",
    terms: "screenshot picture local pages",
    needsBrowserAccess: true,
  },
  {
    page: "sessions",
    name: "Agent browser access",
    terms: "screenshot picture local pages",
    needsBrowserAccess: true,
  },
  {
    page: "windows",
    name: "Allow port forwarding",
    terms: "windows wsl browser open pages dev server",
  },
  {
    page: "windows",
    name: "Find local servers",
    terms: "browser discover program page localhost listening ports",
    needsServerDiscovery: true,
  },
  {
    page: "sessions",
    name: "Find local servers",
    terms: "browser discover program page localhost listening ports",
    needsServerDiscovery: true,
  },
  {
    page: "sessions",
    name: "Allow port forwarding",
    terms: "browser open pages dev server",
    needsServerDiscovery: true,
    needsServerForwarding: true,
  },
  { page: "sessions", name: "Agent and model", terms: "default new sessions thinking level" },
  { page: "sessions", name: "Permissions", terms: "default permission mode" },
  {
    page: "sessions",
    name: "Suggest the next message",
    terms: "suggest next prompt composer prediction tab",
  },
  {
    page: "sessions",
    name: "Messages while the agent works",
    needsDeliveryChoice: true,
    terms: "send enter return wait for the end tell it at once queue steer",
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
    name: "Snooze choices",
    terms: "remind later this evening tomorrow times menu put away",
  },
  {
    page: "sessions",
    name: "Written by",
    terms: "title writer titles branch names pull request dictation clean-up model API",
  },
  {
    page: "sessions",
    name: "Shell",
    terms: "terminals powershell git bash project commands worktree setup",
    needsWindowsShell: true,
  },
  {
    page: "sessions",
    name: "Title instructions",
    terms: "session titles language new title",
    needsTitleInstructions: true,
  },
  {
    page: "sessions",
    name: "Model by API key",
    terms:
      "model API title writer connection kind address check OpenAI-compatible Anthropic OpenRouter local",
  },
  { page: "sessions", name: "Update by itself", terms: "server automatic newer version" },
  {
    page: "sessions",
    name: "Archive a session after its pull request was merged",
    terms: "automatic merge inactive days without activity keep sessions closes without merging",
    needsMergeArchive: true,
  },
  { page: "sessions", name: "Keep awake while an agent works", terms: "sleep suspend power" },
  { page: "agent-tools", name: "Levels deep", terms: "subagent maximum nesting depth" },
  { page: "agent-tools", name: "At once, in a session", terms: "subagent maximum running limit" },
  { page: "agent-tools", name: "Stop after failed starts in a row", terms: "subagent limit" },
  {
    page: "agent-tools",
    name: "Suggest changes to protected settings",
    terms: "agents propose access",
  },
  {
    page: "agent-tools",
    name: "Answer questions from other sessions",
    terms: "agents ordinary access",
  },
  {
    page: "diagnostics",
    name: "Keep a record of what happened",
    terms: "slow errors log telemetry performance delete turn off",
  },
  {
    page: "diagnostics",
    name: "Send the record to a receiver",
    terms: "opentelemetry otlp telemetry export collector address key off",
  },
  {
    page: "diagnostics",
    name: "Save to a file",
    terms: "diagnostics export slow errors log telemetry performance report",
  },
  { page: "about", name: "Version", terms: "app update copy system" },
  {
    page: "about",
    name: "Check for updates",
    terms: "update automatic release",
    systems: everyDesktop,
  },
  { page: "about", name: "Check now", terms: "update updates status", systems: everyDesktop },
  { page: "about", name: "What's new", terms: "whats release notes changes changelog" },
  { page: "about", name: "Connections", terms: "server versions connected" },
  { page: "about", name: "Getting started", terms: "help first steps setup" },
  { page: "hub", opens: "hub-tailscale", name: "Tailscale", terms: "sign in out network" },
  {
    page: "hub",
    opens: "hub-computers",
    name: "Computers on the hub",
    terms: "work on other computers reach ssh devices approve let in phone",
  },
  { page: "hub", opens: "hub-notices", name: "Notices", terms: "send notifications" },
  { page: "hub", opens: "hub-privacy", name: "What the hub can see", terms: "privacy" },
  { page: "hub", opens: "hub-guests", name: "Guest links", terms: "share watch browser visitor" },
  { page: "about", name: "Diagnostics", terms: "logs troubleshooting" },
  { page: "about", name: "Report a problem", terms: "help bug issue github feedback" },
  { page: "about", name: "Copy details for a bug report", terms: "report issue system" },
  { page: "about", name: "Open logs folder", terms: "log", systems: everyDesktop },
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

/** Without its last e, "archive" is also found in "archiving". */
const stem = (word: string) => (word.length > 4 ? word.replace(/e$/, "") : word);

/**
  The items that exist on the system and whose name or other words hold every word of the query, in
  their listed order. The system is undefined in a browser.
*/
export function findSettings(
  query: string,
  system: DesktopPlatform | undefined,
  deliveryChoice = true,
  mergeArchive = true,
  servers: { discovery: boolean; forwarding: boolean; browserAccess?: boolean } = {
    discovery: true,
    forwarding: false,
  },
  titleInstructions = true,
  windowsShell = false,
  autoPull = true,
): SettingsItem[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const pages = new Set(pagesOn(system).map((page) => page.id));
  return settingsItems.filter((item) => {
    if (item.needsMergeArchive && !mergeArchive) return false;
    if (
      item.needsServerDiscovery &&
      (!servers.discovery || (item.page === "windows") !== (system === "windows"))
    )
      return false;
    if (
      item.needsBrowserAccess &&
      (servers.browserAccess === false || (item.page === "windows") !== (system === "windows"))
    )
      return false;
    if (item.needsServerForwarding && !servers.forwarding) return false;
    if (item.needsWindowsShell && !windowsShell) return false;
    if (item.needsAutoPull && !autoPull) return false;
    if (item.needsTitleInstructions && !titleInstructions) return false;
    if (item.needsDeliveryChoice && !deliveryChoice) return false;
    if (!pages.has(item.page) || !existsOn(item.systems, system)) return false;
    const text = `${item.name} ${item.terms ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(stem(word)));
  });
}

/** The rows of the Keyboard shortcuts page whose names, other words or keys match. */
export const findShortcuts = (query: string): SettingsItem[] =>
  query.trim()
    ? shortcutGroups(commands, query, "with-usual-keys").flatMap((group) =>
        group.shortcuts.map(({ name }) => ({ page: "shortcuts" as const, name })),
      )
    : [];
