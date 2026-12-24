import { describe, expect, test } from "vite-plus/test";
import { commandForKey, commandMatches, commands } from "./registry";
import { matchesShortcut, parseShortcut, shortcutId } from "./shortcuts";

const issueCommands: ReadonlyArray<readonly [title: string, shortcut: string | undefined]> = [
  ["Command palette", "Ctrl+K"],
  ["Open settings", "Ctrl+,"],
  ["Open keyboard shortcuts in Settings", undefined],
  ["Open projects", undefined],
  ["Open worktree settings", undefined],
  ["Open about", undefined],
  ["Show keyboard shortcuts", "Ctrl+/"],
  ["What's new", undefined],
  ["Report a problem", undefined],
  ["Check for updates", undefined],
  ["Download and restart", undefined],
  ["Add project", undefined],
  ["Add project from GitHub", undefined],
  ["Open automations", undefined],
  ["Open bots", undefined],
  ["New session", "Ctrl+N"],
  ["Next request", undefined],
  ["Open connections", "Ctrl+Shift+M"],
  ["Hide or show the sidebar", "Ctrl+B"],
  ["Side panel", "Ctrl+Alt+B"],
  ["Terminal", "Ctrl+`"],
  ["New terminal", "Ctrl+Shift+`"],
  ["Close terminal", undefined],
  ["Next terminal", "Ctrl+PageDown"],
  ["Previous terminal", "Ctrl+PageUp"],
  ["Go back", "Alt+Left"],
  ["Go forward", "Alt+Right"],
  ["Switch between light and dark", undefined],
  ["Use light mode", undefined],
  ["Use dark mode", undefined],
  ["Use the system colour scheme", undefined],
  ["Move to worktree…", undefined],
  ["Show changes", undefined],
  ["Show subagents", undefined],
  ["Side chat", "Ctrl+Shift+S"],
  ["Archive this session", undefined],
  ["Stop the agent", undefined],
  ["Switch agent…", undefined],
  ["Compact the conversation", undefined],
  ["Dictate", "Ctrl+Shift+D"],
  ["Open dictation settings", undefined],
  ["Open word list", undefined],
  ["Open agent settings", undefined],
  ["Open MCP servers", undefined],
  ["Open agent tools", undefined],
  ["Show browser", undefined],
  ["Show files", "Ctrl+Shift+E"],
  ["Go to file", "Ctrl+P"],
  ["Search in files", "Ctrl+Shift+F"],
  ["Files: Refresh", undefined],
  ["Show Git", "Ctrl+Shift+G"],
  ["Git: Refresh", undefined],
  ["Git: Fetch", undefined],
  ["Git: Pull", undefined],
  ["Git: Push", undefined],
  ["Git: Commit", undefined],
  ["Git: Publish", undefined],
  ["Git: Refresh pull request", undefined],
  ["Git: Open pull request on GitHub", undefined],
  ["Clean up worktrees…", undefined],
  ["Forge", undefined],
  ["Forge: PRs", undefined],
  ["Forge: Issues", undefined],
  ["Forge: Runs", undefined],
  ["Forge: Search", "Ctrl+F"],
  ["Forge: Refresh", "F5"],
  ["Forge: Open on GitHub", undefined],
  ["Forge: New issue", undefined],
  ["Forge: Comment", undefined],
  ["Forge: Review", undefined],
  ["Forge: Merge", undefined],
  ["Forge: Rerun failed jobs", undefined],
  ["Forge: Start session from this", undefined],
];

function key(init: Partial<KeyboardEvent> & { key: string; code: string }) {
  return { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...init };
}

describe("the command registry", () => {
  test("holds every command of the issue, in order, with its shortcut", () => {
    expect(commands.map((command) => [command.title, command.shortcut])).toEqual(issueCommands);
  });

  test("no two commands share a shortcut", () => {
    const shortcuts = commands.flatMap((command) =>
      command.shortcut ? [shortcutId(command.shortcut)] : [],
    );
    expect(new Set(shortcuts).size).toBe(shortcuts.length);
  });

  test("no two commands share an id", () => {
    const ids = commands.map((command) => command.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("shortcuts", () => {
  test("are parsed with their modifiers", () => {
    expect(parseShortcut("Ctrl+Alt+B")).toEqual({ ctrl: true, alt: true, shift: false, key: "b" });
    expect(parseShortcut("Ctrl+,")).toEqual({ ctrl: true, alt: false, shift: false, key: "," });
    expect(parseShortcut("Alt+Left")).toEqual({
      ctrl: false,
      alt: true,
      shift: false,
      key: "arrowleft",
    });
    expect(() => parseShortcut("Hyper+K")).toThrow();
  });

  test("match the exact modifiers", () => {
    expect(matchesShortcut(key({ key: "b", code: "KeyB", ctrlKey: true }), "Ctrl+B")).toBe(true);
    expect(matchesShortcut(key({ key: "B", code: "KeyB", ctrlKey: true }), "Ctrl+B")).toBe(true);
    expect(
      matchesShortcut(key({ key: "b", code: "KeyB", ctrlKey: true, altKey: true }), "Ctrl+B"),
    ).toBe(false);
    expect(
      matchesShortcut(key({ key: "b", code: "KeyB", ctrlKey: true, shiftKey: true }), "Ctrl+B"),
    ).toBe(false);
    expect(matchesShortcut(key({ key: "b", code: "KeyB" }), "Ctrl+B")).toBe(false);
  });

  test("match the key's character before its position", () => {
    // On a Dvorak layout the key at the position of B types X.
    expect(matchesShortcut(key({ key: "x", code: "KeyB", ctrlKey: true }), "Ctrl+B")).toBe(false);
  });

  test("match the key's position when it types no plain character", () => {
    expect(matchesShortcut(key({ key: "Dead", code: "Backquote", ctrlKey: true }), "Ctrl+`")).toBe(
      true,
    );
    expect(matchesShortcut(key({ key: "л", code: "KeyK", ctrlKey: true }), "Ctrl+K")).toBe(true);
  });

  test("find the command a key press belongs to", () => {
    expect(commandForKey(key({ key: "b", code: "KeyB", ctrlKey: true, altKey: true }))?.id).toBe(
      "layout.tools",
    );
    expect(commandForKey(key({ key: "j", code: "KeyJ", ctrlKey: true }))).toBeUndefined();
    expect(commandForKey(key({ key: "ArrowLeft", code: "ArrowLeft", altKey: true }))?.id).toBe(
      "history.back",
    );
    expect(commandForKey(key({ key: "ArrowRight", code: "ArrowRight", altKey: true }))?.id).toBe(
      "history.forward",
    );
    expect(commandForKey(key({ key: "ArrowLeft", code: "ArrowLeft" }))).toBeUndefined();
  });

  test("take a sign that the keyboard gives only with Shift, unless the shortcut with Shift is another", () => {
    const pressed = (press: string, code: string) =>
      commandForKey(key({ key: press, code, ctrlKey: true, shiftKey: true }))?.id;
    expect(pressed("/", "Digit7")).toBe("help.shortcuts");
    expect(pressed("`", "Equal")).toBe("terminal.new");
    expect(pressed("&", "Digit7")).toBeUndefined();
    expect(pressed("B", "KeyB")).toBeUndefined();
  });
});

describe("matching in the palette", () => {
  const sidebar = commands.find((command) => command.title === "Hide or show the sidebar")!;

  test("every word typed must appear, in any order, ignoring case", () => {
    expect(commandMatches(sidebar, "")).toBe(true);
    expect(commandMatches(sidebar, "SIDE tog")).toBe(true);
    expect(commandMatches(sidebar, "left sidebar")).toBe(true);
    expect(commandMatches(sidebar, "sidebar dark")).toBe(false);
  });
});
