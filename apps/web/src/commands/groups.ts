import type { Command } from "./registry";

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
    },
  },
  {
    name: "Window",
    names: {
      "layout.sidebar": "Sidebar",
      "layout.tools": "Side panel",
      "layout.thread": "Chat or thread",
      "thread.previous": "Previous thread",
      "thread.next": "Next thread",
      "thread.resolve": "Resolve a thread, or open it again",
      "layout.bottom": "Terminal",
      "files.show": "Files",
      "files.go": "Go to a file",
      "files.search": "Search in files",
      "git.show": "Git",
    },
  },
  {
    name: "Terminal",
    names: {
      "terminal.new": "New terminal",
      "terminal.next": "Next terminal",
      "terminal.previous": "Previous terminal",
    },
  },
  {
    name: "Forge",
    names: { "forge.search": "Search in the Forge", "forge.refresh": "Refresh the Forge" },
  },
];

export interface Shortcut {
  /** What it does, in the words of the app's own labels. */
  name: string;
  keys: string;
  command: Command;
}

export interface ShortcutGroup {
  name: string;
  shortcuts: readonly Shortcut[];
}

/**
 * The commands with a shortcut, by where they belong. With a query, only those whose name, title,
 * extra words, keys or group name contain every word of it.
 */
export function shortcutGroups(
  commands: readonly Command[],
  query = "",
  includeUnbound = false,
): ShortcutGroup[] {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const byId = new Map(commands.map((command) => [command.id, command]));
  return groups
    .map((group) => ({
      name: group.name,
      shortcuts: Object.entries(group.names).flatMap(([id, name]) => {
        const command = byId.get(id);
        const keys = command?.shortcut ?? "";
        if (!command || (!keys && !(includeUnbound && command.normalShortcut))) return [];
        const text = [name, command.title, ...(command.words ?? []), keys, group.name]
          .join(" ")
          .toLocaleLowerCase();
        return words.every((word) => text.includes(word)) ? [{ name, keys, command }] : [];
      }),
    }))
    .filter((group) => group.shortcuts.length > 0);
}
