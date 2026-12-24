import { describe, expect, test } from "vite-plus/test";
import { commandForKey, commands } from "./registry";
import { matchesShortcut, shortcutId } from "./shortcuts";

function key(init: Partial<KeyboardEvent> & { key: string; code: string }) {
  return { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...init };
}

describe("the command registry", () => {
  test("no two commands share a shortcut", () => {
    const shortcuts = commands.flatMap((command) =>
      command.shortcut ? [shortcutId(command.shortcut)] : [],
    );
    expect(new Set(shortcuts).size).toBe(shortcuts.length);
  });
});

describe("shortcuts", () => {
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
  test("take a sign that the keyboard gives only with Shift, unless the shortcut with Shift is another", () => {
    const pressed = (press: string, code: string) =>
      commandForKey(key({ key: press, code, ctrlKey: true, shiftKey: true }))?.id;
    expect(pressed("/", "Digit7")).toBe("help.shortcuts");
    expect(pressed("`", "Equal")).toBe("terminal.new");
    expect(pressed("&", "Digit7")).toBeUndefined();
    expect(pressed("B", "KeyB")).toBeUndefined();
  });
});
