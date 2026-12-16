import { expect, test } from "vite-plus/test";
import { shortcutGroups } from "./groups";
import { commands } from "./registry";

test("every command with a shortcut is in one group, and the sheet's search finds the terminal", () => {
  const all = shortcutGroups(commands).flatMap((group) => group.commands);
  expect(all.map((command) => command.id).sort()).toEqual(
    commands
      .filter((command) => command.shortcut)
      .map((command) => command.id)
      .sort(),
  );
  const found = shortcutGroups(commands, "terminal");
  expect(found.map((group) => group.name)).toContain("Terminal");
  expect(found.flatMap((group) => group.commands).map((c) => c.id)).toContain("terminal.new");
  expect(shortcutGroups(commands, "keyboard shortcuts").flatMap((g) => g.commands)).toEqual([
    commands.find((command) => command.id === "help.shortcuts"),
  ]);
});
