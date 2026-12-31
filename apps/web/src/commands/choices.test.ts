import { applies, parseRule, ruleText, type Context } from "./conditions";
import { expect, test } from "vite-plus/test";
import {
  acceptsFocus,
  acceptsNative,
  goesToSession,
  overlap,
  placeIds,
  recordedKeys,
  refusal,
} from "./choices";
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
test("any command can have Ctrl+Tab and Ctrl+Shift+Tab, and no other key with Tab", () => {
  for (const keys of ["Ctrl+Tab", "Ctrl+Shift+Tab"]) expect(refusal(keys)).toBeUndefined();
  for (const keys of ["Tab", "Shift+Tab"]) expect(refusal(keys)).toBeTruthy();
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

test("Close terminal, the closed tab and the ways through the sessions work in and outside the terminal, which keeps the other keys without a usual one", () => {
  const inBoth = ["terminal.close", "tools.reopen", "session.next", "session.previous"];
  for (const { id, normalShortcut } of commands) {
    if (normalShortcut) continue;
    expect(acceptsFocus(id, false), id).toBe(true);
    expect(acceptsFocus(id, true), id).toBe(inBoth.includes(id));
  }
  for (const id of placeIds) expect(acceptsFocus(id, true) && acceptsFocus(id, false)).toBe(true);
  expect(acceptsFocus("session.recent", true)).toBe(false);
});

test("a web page gives the app every key that goes to a session", () => {
  const going = commands.filter(({ id }) => goesToSession(id));
  expect(going).toHaveLength(12);
  for (const place of ["browser", "page"] as const)
    expect(going.every(({ id }) => acceptsNative(id, place))).toBe(true);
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

test("conditions keep grouping, negation and precedence through the block format", () => {
  const text = "!inTerminal && (sidePanelOpen || inComposer)";
  const rule = parseRule("  " + text + "  ");
  expect(ruleText(rule)).toBe(text);
  const context: Context = {
    inTerminal: false,
    inPreview: false,
    inComposer: false,
    inTextField: false,
    terminalOpen: true,
    previewOpen: false,
    sidePanelOpen: false,
    modelPickerOpen: false,
    usageOpen: false,
    agentRunning: false,
    composerEmpty: true,
    newSession: true,
    onMac: false,
    inBrowser: true,
    inDesktopApp: false,
  };
  expect(applies(rule, context)).toBe(false);
  expect(applies(rule, { ...context, sidePanelOpen: true })).toBe(true);
  expect(applies(rule, { ...context, sidePanelOpen: true, inTerminal: true })).toBe(false);
  expect(applies(parseRule("true || false && !true"), context)).toBe(true);
  expect(applies(parseRule("!(inBrowser && !onMac)"), context)).toBe(false);
  for (const bad of [
    "inTerminal &&",
    "inMac",
    "constructor",
    "true | false",
    "!()",
    "(true",
    "true()",
    "false; true",
    "inComposer inBrowser",
  ]) {
    expect(() => parseRule(bad), bad).toThrow();
  }
});

test("only feasible combinations within both command scopes conflict", () => {
  const meet = (a: string, b: string) => overlap("layout.tools", "layout.bottom", a, b);
  expect(meet("inTerminal", "inComposer || inPreview")).toBe(false);
  expect(meet("!inTerminal && (inComposer || inPreview)", "!(inTextField || inPreview)")).toBe(
    false,
  );
  expect(meet("inBrowser", "inDesktopApp")).toBe(false);
  expect(meet("inTerminal", "inTextField")).toBe(false);
  expect(meet("terminalOpen", "inComposer")).toBe(true);
  expect(meet("inComposer", "inTextField")).toBe(true);
  expect(overlap("terminal.next", "layout.tools", undefined, "!inTerminal")).toBe(false);
});
