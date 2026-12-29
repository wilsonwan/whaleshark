import { expect, test } from "vite-plus/test";
import { acceptsFocus, acceptsNative, overlap, recordedKeys, refusal } from "./choices";
import { matchesShortcut } from "./shortcuts";
import { commands } from "./registry";

test.each([
  "+",
  "a",
  "Shift+B",
  "Ctrl+C",
  "Ctrl+V",
  "Ctrl+Z",
  "Ctrl+Shift+Z",
  "Ctrl+Shift+V",
  "Ctrl+X",
  "Ctrl+A",
  "Ctrl+Y",
  "Ctrl+Enter",
  "Ctrl+Backspace",
  "Alt+Up",
  "Ctrl+Left",
  "Shift+Insert",
])("%s stays available for writing", (keys) => {
  expect(refusal(keys)).toContain("writing");
});
test.each([
  "Alt+Shift+Tab",
  "Alt+Space",
  "Ctrl+Shift+Escape",
  "Ctrl+Q",
  "Ctrl+Shift+W",
  "Ctrl+F4",
  "Ctrl+Tab",
  "Ctrl+Shift+Tab",
  "Ctrl+Shift+=",
  "Ctrl+Shift+I",
  "F12",
  "F2",
  "Shift+F10",
  "Ctrl+0",
  "Ctrl++",
  "Ctrl+=",
  "Ctrl+-",
  "Ctrl+Shift++",
  "F11",
  "Meta+J",
  "Alt+F4",
  "Alt+Tab",
  "Ctrl+W",
  "Ctrl+Alt+Delete",
])("%s is reserved", (keys) => {
  expect(refusal(keys)).toContain("reserved");
});
test("every default can be restored", () => {
  for (const command of commands)
    if (command.shortcut) expect(refusal(command.shortcut), command.id).toBeUndefined();
});
test.each([
  ["л", "KeyK", "Ctrl+K"],
  ["Dead", "BracketLeft", "Ctrl+["],
  ["j", "KeyB", "Ctrl+J"],
  ["+", "Equal", "Ctrl++"],
  ["ArrowLeft", "ArrowLeft", "Ctrl+Left"],
])("record and match %s on the same layout", (key, code, expected) => {
  const event = { key, code, ctrlKey: true, shiftKey: false, altKey: false, metaKey: false };
  expect(recordedKeys(event)).toBe(expected);
  expect(matchesShortcut(event, expected)).toBe(true);
});
test("only commands that can both run at the same focus compete", () => {
  expect(overlap("forge.refresh", "terminal.next")).toBe(false);
  expect(overlap("terminal.new", "terminal.next")).toBe(true);
  expect(overlap("session.new", "forge.refresh")).toBe(true);
});

test("a sign typed with Shift still belongs to the same action unless Shift has its own shortcut", () => {
  const event = {
    key: "/",
    code: "Digit7",
    ctrlKey: true,
    shiftKey: true,
    altKey: false,
    metaKey: false,
  };
  expect(recordedKeys(event, ["Ctrl+/"])).toBe("Ctrl+/");
  expect(recordedKeys(event, ["Ctrl+/", "Ctrl+Shift+/"])).toBe("Ctrl+Shift+/");
});

test("Close terminal works in and outside the terminal, which keeps the other keys without a usual one", () => {
  for (const { id, normalShortcut } of commands) {
    if (normalShortcut) continue;
    expect(acceptsFocus(id, false), id).toBe(true);
    expect(acceptsFocus(id, true), id).toBe(id === "terminal.close");
  }
});

test("a web page gives the app the keys that open the Forge, and not those for what the Forge shows", () => {
  const forge = commands.filter(({ id }) => id.startsWith("forge."));
  for (const place of ["browser", "page"] as const)
    expect(forge.filter(({ id }) => acceptsNative(id, place)).map(({ id }) => id)).toEqual([
      "forge.open",
      "forge.pullRequests",
      "forge.issues",
      "forge.runs",
    ]);
});
