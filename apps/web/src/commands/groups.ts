import type { Command } from "./registry";

const groupNames: Record<string, string> = {
  palette: "General",
  settings: "General",
  help: "General",
  session: "Sessions",
  layout: "Window",
  history: "Window",
  terminal: "Terminal",
  files: "Files and Git",
  git: "Files and Git",
  forge: "Forge",
};

export interface ShortcutGroup {
  name: string;
  commands: readonly Command[];
}

/**
 * The commands with a shortcut, grouped by what they act on, in registry order. With a query,
 * only those whose title, extra words or group name contain every word of it.
 */
export function shortcutGroups(commands: readonly Command[], query = ""): ShortcutGroup[] {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const groups = new Map<string, Command[]>();
  for (const command of commands) {
    if (!command.shortcut) continue;
    const name = groupNames[command.id.split(".")[0]!] ?? "Other";
    const text = [command.title, ...(command.words ?? []), name].join(" ").toLocaleLowerCase();
    if (!words.every((word) => text.includes(word))) continue;
    groups.set(name, [...(groups.get(name) ?? []), command]);
  }
  return [...groups].map(([name, commands]) => ({ name, commands }));
}
