import { afterEach, expect, test } from "vite-plus/test";
import { resetSavedSettings, writeSavedSetting } from "../saved-settings";
import { shortcutGroups } from "./groups";
import { type AppCommand, commands } from "./registry";

afterEach(resetSavedSettings);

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

const names = (query: string, which: "all" | "with-keys" | "with-usual-keys" = "all") =>
  shortcutGroups(commands, query, which).flatMap((group) => group.shortcuts.map((one) => one.name));

test("the whole list has every command once, each with a name of its own", () => {
  const groups = shortcutGroups(commands, "", "all");
  expect(groups.map((group) => group.name)).toEqual([
    "General",
    "Window",
    "Terminal",
    "Session",
    "Git",
    "Forge",
    "Appearance",
    "Settings",
    "Other",
  ]);
  const ids = groups.flatMap((group) => group.shortcuts.map(({ command }) => command.id));
  expect(ids.toSorted()).toEqual(commands.map(({ id }) => id).toSorted());
  const all = names("");
  expect(new Set(all).size).toBe(all.length);
});

test("a command that no group knows is under Other with its title", () => {
  const added: AppCommand = {
    id: "made.up",
    title: "Water the plants",
    shortcuts: [],
    available: () => true,
    run: () => {},
  };
  const last = shortcutGroups([...commands, added], "", "all").at(-1)!;
  expect(last.name).toBe("Other");
  expect(last.shortcuts.at(-1)).toMatchObject({ name: "Water the plants", command: added });
});

test("the ways to a session are together in the group Session, also those without a key", () => {
  const session = shortcutGroups(commands, "", "all").find(({ name }) => name === "Session")!;
  expect(session.shortcuts.slice(0, 12).map(({ name }) => name)).toEqual([
    ...Array.from({ length: 9 }, (_, index) => `Go to session ${index + 1}`),
    "Next session",
    "Previous session",
    "Last visited session",
  ]);
  expect(names("ctrl+3")).toEqual(["Go to session 3"]);
  expect(names("ctrl+tab")).toEqual([]);
});

test("the closed tab and the parts of the window are in the group Window, also without a key", () => {
  const shown = shortcutGroups(commands, "", "all").find(({ name }) => name === "Window")!;
  const of = (id: string) => shown.shortcuts.find(({ command }) => command.id === id);
  expect(of("tools.reopen")).toMatchObject({ name: "Bring back the closed tab", keys: "" });
  expect(of("focus.next")).toMatchObject({ name: "Next part of the window", keys: "" });
  expect(of("focus.previous")).toMatchObject({ name: "Previous part of the window", keys: "" });
  expect(of("tools.reopen")?.command.unlisted).toBeUndefined();
  expect(of("focus.next")?.command.unlisted).toBe(true);
});

test("the search finds a command by its words and by any of its keys, as written and as on the caps", () => {
  expect(names("ctrl+k")).toEqual(["Search sessions and commands"]);
  expect(names("CTRL+P")).toEqual(["Go to a file"]);
  expect(names("Ctrl+Shift+PageUp")).toEqual([]);
  expect(names("pageup")).toEqual(["Previous thread", "Previous terminal"]);
  expect(names("pgup terminal")).toEqual(["Previous terminal"]);
  expect(names("terminal PGUP")).toEqual(["Previous terminal"]);
  expect(names("source git download")).toEqual([]);
  expect(names("upstream")).toEqual(["Pull"]);
  expect(names("no such thing")).toEqual([]);
  writeSavedSetting("keyboard.shortcuts", { "git.pull": "Alt+J", "git.pull/2": "Ctrl+Shift+K" });
  expect(names("ctrl+shift+k")).toEqual(["Pull"]);
  expect(names("ctrl+k")).toEqual(["Search sessions and commands"]);
});

test("the sheet has only commands with a key, and the search of Settings also those that came with one", () => {
  expect(names("", "with-keys")).toHaveLength(commands.filter((one) => one.normalShortcut).length);
  writeSavedSetting("keyboard.shortcuts", { "git.pull": "Alt+J", "layout.sidebar": null });
  expect(names("", "with-keys")).toContain("Pull");
  expect(names("", "with-keys")).not.toContain("Sidebar");
  expect(names("", "with-usual-keys")).toContain("Sidebar");
  expect(names("", "with-usual-keys")).not.toContain("Fetch");
});
