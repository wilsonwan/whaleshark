import { expect, test } from "vite-plus/test";
import { shortcutGroups } from "./groups";
import { commands } from "./registry";

test("every command with a shortcut is in one group, and the sheet's search finds the terminal", () => {
  const all = shortcutGroups(commands).flatMap((group) =>
    group.shortcuts.map(({ command }) => command),
  );
  expect(all.map((command) => command.id).sort()).toEqual(
    commands
      .filter((command) => command.shortcut)
      .map((command) => command.id)
      .sort(),
  );
  const found = shortcutGroups(commands, "terminal");
  expect(found.map((group) => group.name)).toContain("Terminal");
  expect(found.flatMap((group) => group.shortcuts).map((s) => s.command.id)).toContain(
    "terminal.new",
  );
  expect(
    shortcutGroups(commands, "keyboard shortcuts").flatMap((g) =>
      g.shortcuts.map((s) => s.command),
    ),
  ).toEqual([commands.find((command) => command.id === "help.shortcuts")]);
  for (const words of ["another", "background"])
    expect(
      shortcutGroups(commands, words).flatMap((g) => g.shortcuts.map((one) => one.command.id)),
    ).toContain("session.sendNext");
});
