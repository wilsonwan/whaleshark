import { capsOf } from "../ui/key-caps";
import { isFolderCommand } from "./folder-id";
import { placeIds } from "./choices";
import type { AppCommand } from "./registry";

const groups: readonly { name: string; names: Readonly<Record<string, string>> }[] = [
  {
    name: "General",
    names: {
      "palette.open": "Search sessions and commands",
      "session.new": "New session",
      "settings.open": "Settings",
      "help.shortcuts": "Keyboard shortcuts",
      "settings.connections": "Connections",
      "history.back": "Back",
      "history.forward": "Forward",
      "composer.model": "Agent and model",
      "composer.effort": "Effort and speed",
      "composer.permissions": "Permission mode",
      "session.dictate": "Dictate",
      "session.sendNext": "Send and go to next",
      "session.nextRequest": "Next request",
      "session.sideChat": "Side chat",
      "missions.new": "New project",
      "missions.open": "Projects",
      "schedules.open": "Automations",
      "webhooks.open": "Webhooks",
      "bots.open": "Bots",
      "project.add": "Add a folder",
      "project.github": "Add a repository from GitHub",
    },
  },
  {
    name: "Window",
    names: {
      "layout.sidebar": "Sidebar",
      "layout.tools": "Side panel",
      "tools.reopen": "Bring back the closed tab",
      "focus.next": "Next part of the window",
      "focus.previous": "Previous part of the window",
      "layout.thread": "Chat or thread",
      "thread.previous": "Previous thread",
      "thread.next": "Next thread",
      "thread.resolve": "Resolve a thread, or open it again",
      "layout.bottom": "Terminal",
      "files.show": "Files",
      "files.go": "Go to a file",
      "files.search": "Search in files",
      "git.show": "Git",
      "session.changes": "Changes",
      "session.subagents": "Subagents",
      "browser.show": "Browser",
      "files.refresh": "Refresh the files",
    },
  },
  {
    name: "Terminal",
    names: {
      "terminal.new": "New terminal",
      "terminal.next": "Next terminal",
      "terminal.previous": "Previous terminal",
      "terminal.close": "Close terminal",
    },
  },
  {
    name: "Session",
    names: {
      ...Object.fromEntries(placeIds.map((id, index) => [id, `Go to session ${index + 1}`])),
      "session.next": "Next session",
      "session.previous": "Previous session",
      "session.recent": "Last visited session",
      "session.archive": "Archive the session",
      "session.stop": "Stop the agent",
      "session.switchAgent": "Switch agent",
      "session.restartAgent": "Restart agent",
      "session.compact": "Compact the conversation",
      "session.moveToWorktree": "Move to a worktree",
      "session.cli": "Continue from the command line",
    },
  },
  {
    name: "Git",
    names: {
      "git.commit": "Commit",
      "git.pull": "Pull",
      "git.push": "Push, or put on GitHub",
      "git.fetch": "Fetch",
      "git.refresh": "Refresh Git",
      "git.publish": "Publish",
      "git.refreshPullRequest": "Refresh the pull request",
      "git.openPullRequest": "Open the pull request on GitHub",
      "worktrees.cleanup": "Clean up worktrees",
    },
  },
  {
    name: "Forge",
    names: {
      "forge.search": "Search in the Forge",
      "forge.refresh": "Refresh the Forge",
      "forge.open": "Forge",
      "forge.pullRequests": "Forge: PRs",
      "forge.issues": "Forge: Issues",
      "forge.runs": "Forge: Runs",
      "forge.newIssue": "Forge: New issue",
      "forge.comment": "Forge: Comment",
      "forge.review": "Forge: Review",
      "forge.merge": "Forge: Merge",
      "forge.rerunFailed": "Forge: Rerun failed jobs",
      "forge.start": "Forge: Start session from this",
      "forge.external": "Forge: Open on GitHub",
    },
  },
  {
    name: "Appearance",
    names: {
      "appearance.themes": "Choose a colour theme",
      "appearance.cycle": "Cycle dark, system and light modes",
      "appearance.switch": "Switch between light and dark",
      "appearance.light": "Light mode",
      "appearance.dark": "Dark mode",
      "appearance.system": "System colours",
    },
  },
  {
    name: "Settings",
    names: {
      "settings.shortcuts": "Shortcut settings",
      "settings.projects": "Folder settings",
      "settings.worktrees": "Worktree settings",
      "settings.dictation": "Dictation settings",
      "settings.word-list": "Word list",
      "settings.agents": "Agent settings",
      "settings.agent-tools": "Agent tools",
      "settings.mcp": "MCP servers",
      "settings.about": "About",
    },
  },
  {
    name: "Other",
    names: {
      "help.notes": "What's new",
      "help.report": "Report a problem",
      "update.check": "Check for updates",
      "update.download": "Download and restart",
    },
  },
];

const listed = new Set(groups.flatMap(({ names }) => Object.keys(names)));

export interface Shortcut {
  /** What it does, in the words of the app's own labels. */
  name: string;
  /** Its first key, or nothing. */
  keys: string;
  command: AppCommand;
}

export interface ShortcutGroup {
  name: string;
  shortcuts: readonly Shortcut[];
}

/** Which commands a list has: those with a key, those that also came with one, or every one. */
export type Listed = "with-keys" | "with-usual-keys" | "all";

const isListed = ({ shortcuts, normalShortcut }: AppCommand, which: Listed) =>
  which === "all" || shortcuts.length > 0 || (which === "with-usual-keys" && !!normalShortcut);

const writtenOut = (keys: string) => [keys, capsOf(keys).join("+")];

/** Whether a word searched for is in the keys. A whole shortcut, as "ctrl+p", is no part of others. */
const keysHold = (keys: string, word: string) =>
  /\+.$/.test(word) ? keys === word : keys.includes(word);

/**
 * The commands, by where they belong. One that no group knows is under Other. With a query, only
 * those whose name, title, extra words, keys or group name contain every word of it.
 */
export function shortcutGroups(
  commands: readonly AppCommand[],
  query = "",
  which: Listed = "with-keys",
): ShortcutGroup[] {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const byId = new Map(commands.map((command) => [command.id, command]));
  const unknown = commands
    .filter(({ id }) => !listed.has(id) && !isFolderCommand(id))
    .map(({ id, title }) => [id, title]);
  const folders = commands.filter(({ id }) => isFolderCommand(id));
  const names = Object.fromEntries(folders.map(({ id, title }) => [id, title]));
  return [...groups, { name: "Folder commands", names }]
    .map((group, index) => ({
      name: group.name,
      shortcuts: [
        ...Object.entries(group.names),
        ...(index === groups.length - 1 ? unknown : []),
      ].flatMap(([id, name]) => {
        const command = byId.get(id!);
        if (!command || !isListed(command, which)) return [];
        const keys = command.shortcuts.flatMap(writtenOut).map((one) => one.toLocaleLowerCase());
        const text = [name, command.title, ...(command.words ?? []), group.name]
          .join(" ")
          .toLocaleLowerCase();
        const isFound = words.every(
          (word) => text.includes(word) || keys.some((one) => keysHold(one, word)),
        );
        return isFound ? [{ name: name!, keys: command.shortcut ?? "", command }] : [];
      }),
    }))
    .filter((group) => group.shortcuts.length > 0);
}
