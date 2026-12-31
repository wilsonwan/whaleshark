import { afterEach, describe, expect, test } from "vite-plus/test";
import {
  readBindings,
  writeBindings,
  readSavedSetting,
  resetSavedSettings,
  writeSavedSetting,
} from "../saved-settings";
import { freePlace, type KeyChoices, withKeys, withoutKeys, withUsualKeys } from "./chosen-keys";
import { folderCommandId } from "./folder-id";
import { setInDesktopApp } from "./in-desktop";
import { commandById, commandForKey, commands } from "./registry";
import { matchesShortcut, shortcutId } from "./shortcuts";

function key(init: Partial<KeyboardEvent> & { key: string; code: string }) {
  return { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...init };
}

afterEach(resetSavedSettings);

const store = (choices: KeyChoices) => writeSavedSetting("keyboard.shortcuts", choices);
const keysOf = (id: string) => commandById(id).shortcuts;

describe("the command registry", () => {
  test("appearance keys can be reassigned without replacing the two-mode switch", () => {
    const press = (shiftKey: boolean) =>
      commandForKey(key({ key: "a", code: "KeyA", ctrlKey: true, altKey: true, shiftKey }));
    expect(press(false)?.id).toBe("appearance.themes");
    expect(press(true)?.id).toBe("appearance.cycle");
    writeSavedSetting("theme", "dark");
    for (const mode of ["system", "light", "dark"]) {
      press(true)?.run();
      expect(readSavedSetting("theme")).toBe(mode);
    }
    commandById("appearance.switch").run();
    expect(readSavedSetting("theme")).toBe("light");
    store({ "appearance.themes": "Alt+9", "appearance.cycle": null });
    expect(keysOf("appearance.themes")).toEqual(["Alt+9"]);
    expect(press(false)).toBeUndefined();
    expect(press(true)).toBeUndefined();
  });

  test("no two commands share a shortcut", () => {
    const shortcuts = commands.flatMap((command) =>
      command.shortcut ? [shortcutId(command.shortcut)] : [],
    );
    expect(new Set(shortcuts).size).toBe(shortcuts.length);
  });
});

describe("shortcuts", () => {
  test("folder names keep case, punctuation and all four places within the setting limit", () => {
    const machine = "123456789abc";
    const id = folderCommandId(machine, "T".repeat(32));
    expect((id + "/4").length).toBeLessThanOrEqual(64);
    expect(folderCommandId(machine, " Build ")).toBe(folderCommandId(machine, "Build"));
    expect(folderCommandId(machine, "Build")).not.toBe(folderCommandId(machine, "build"));
    expect(folderCommandId(machine, "Test./2")).not.toBe(folderCommandId(machine, "Test") + "/2");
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
  test("take a sign that the keyboard gives only with Shift, unless the shortcut with Shift is another", () => {
    const pressed = (press: string, code: string) =>
      commandForKey(key({ key: press, code, ctrlKey: true, shiftKey: true }))?.id;
    expect(pressed("/", "Digit7")).toBe("help.shortcuts");
    expect(pressed("`", "Equal")).toBe("terminal.new");
    expect(pressed("&", "Digit7")).toBeUndefined();
    expect(pressed("B", "KeyB")).toBeUndefined();
  });
});

describe("chosen keys", () => {
  test("a command has its first key, the usual one unless changed or removed, and up to three more", () => {
    expect(keysOf("session.new")).toEqual(["Ctrl+N"]);
    expect(keysOf("git.pull")).toEqual([]);
    store({
      "git.pull/3": "Alt+3",
      "git.pull": "Alt+1",
      "session.new/2": "Alt+N",
      "layout.sidebar": null,
      "layout.sidebar/4": "Alt+B",
    });
    expect(keysOf("git.pull")).toEqual(["Alt+1", "Alt+3"]);
    expect(commandById("git.pull").shortcut).toBe("Alt+1");
    expect(keysOf("session.new")).toEqual(["Ctrl+N", "Alt+N"]);
    expect(keysOf("layout.sidebar")).toEqual(["Alt+B"]);
    expect(commandById("layout.sidebar").shortcut).toBe("Alt+B");
  });

  test("names and keys this version does not know do no harm and stay", () => {
    const choices: KeyChoices = {
      "later.command": "Alt+9",
      "git.pull/2": "Hyper+J",
      "git.pull/3": null,
      "git.pull/5": "Alt+5",
      "git.push": "Ctrl+C",
      "session.new": "Ctrl+Shift+Escape",
    };
    store(choices);
    expect(keysOf("git.pull")).toEqual([]);
    expect(keysOf("git.push")).toEqual([]);
    expect(keysOf("session.new")).toEqual(["Ctrl+N"]);
    const pull = commandById("git.pull");
    expect(withKeys(choices, pull, "Alt+J")).toEqual({ ...choices, "git.pull": "Alt+J" });
    expect(withUsualKeys(choices, pull)).toBe(choices);
  });

  test("a new key takes the first free place, and a removed one frees its place alone", () => {
    let choices: KeyChoices = {};
    const change = (next: KeyChoices) => {
      choices = next;
      store(choices);
    };
    const sidebar = commandById("layout.sidebar");
    for (const keys of ["Alt+2", "Alt+3", "Alt+4"]) change(withKeys(choices, sidebar, keys));
    expect(Object.entries(choices)).toEqual([
      ["layout.sidebar/2", "Alt+2"],
      ["layout.sidebar/3", "Alt+3"],
      ["layout.sidebar/4", "Alt+4"],
    ]);
    expect(freePlace(sidebar, choices)).toBeUndefined();
    change(withoutKeys(choices, sidebar, "Alt+3"));
    change(withKeys(choices, sidebar, "Alt+9"));
    expect(Object.entries(choices).at(-1)).toEqual(["layout.sidebar/3", "Alt+9"]);
    change(withoutKeys(choices, sidebar, "Ctrl+B"));
    expect(choices["layout.sidebar"]).toBeNull();
    expect(sidebar.shortcuts).toEqual(["Alt+2", "Alt+9", "Alt+4"]);
    change(withKeys(choices, sidebar, "Ctrl+B"));
    expect("layout.sidebar" in choices).toBe(false);
    change(withKeys(choices, sidebar, "Alt+7", "Alt+2"));
    expect(Object.entries(choices).at(-1)).toEqual(["layout.sidebar/2", "Alt+7"]);
    expect(withUsualKeys(choices, sidebar)).toEqual({});

    const pull = commandById("git.pull");
    change(withKeys({}, pull, "Alt+1"));
    expect(choices).toEqual({ "git.pull": "Alt+1" });
    expect(withoutKeys(choices, pull, "Alt+1")).toEqual({});
  });

  test("of two commands with one key the newest choice is tried first, and a usual key last", () => {
    const pressed = key({ key: "b", code: "KeyB", ctrlKey: true });
    const tried = () => {
      const ids: string[] = [];
      const first = commandForKey(pressed, false, ({ id }) => {
        ids.push(id);
        return false;
      });
      expect(first?.id).toBe(ids[0]);
      return ids;
    };
    expect(tried()).toEqual(["layout.sidebar"]);
    store({ "git.pull": "Ctrl+B", "bots.open/2": "Ctrl+B" });
    expect(tried()).toEqual(["bots.open", "git.pull", "layout.sidebar"]);
    store({ "bots.open/2": "Ctrl+B", "git.pull": "Ctrl+B" });
    expect(tried()).toEqual(["git.pull", "bots.open", "layout.sidebar"]);
    expect(commandForKey(pressed, false, ({ id }) => id !== "git.pull")?.id).toBe("bots.open");
    expect(commandForKey(pressed, false)?.id).toBe("bots.open");
  });

  test("Send and go to next does without its usual key while any key of another command is the same", () => {
    expect(keysOf("session.sendNext")).toEqual(["Ctrl+Shift+Enter"]);
    store({ "git.pull/2": "Ctrl+Shift+Enter" });
    expect(keysOf("session.sendNext")).toEqual([]);
    store({ "git.pull/2": "Ctrl+Shift+Enter", "session.sendNext/2": "Alt+J" });
    expect(keysOf("session.sendNext")).toEqual(["Alt+J"]);
  });

  const usualKeys = () =>
    commands.flatMap(({ id, normalShortcut }) =>
      normalShortcut ? [`${id} ${normalShortcut}`] : [],
    );

  test("the next session, a closed tab and the parts of the window have usual keys only in the desktop app, where no browser takes them", () => {
    const inBrowser = usualKeys();
    setInDesktopApp({ platform: "linux" });
    expect(usualKeys().filter((one) => !inBrowser.includes(one))).toEqual([
      "session.next Ctrl+Tab",
      "session.previous Ctrl+Shift+Tab",
      "tools.reopen Ctrl+Shift+T",
      "focus.next F6",
      "focus.previous Shift+F6",
    ]);
    const all = commands.flatMap(({ shortcuts }) => shortcuts.map(shortcutId));
    for (const id of ["tools.reopen", "focus.next", "focus.previous"])
      expect(all.filter((keys) => keys === shortcutId(keysOf(id)[0]!))).toHaveLength(1);
    expect(keysOf("session.next")).toEqual(["Ctrl+Tab"]);
    setInDesktopApp({});
    expect(usualKeys()).toEqual(inBrowser);
    expect(keysOf("session.next")).toEqual([]);
    store({ "session.next": "Alt+J" });
    expect(keysOf("session.next")).toEqual(["Alt+J"]);
  });

  test("the usual keys are as they were", () => {
    expect(usualKeys()).toEqual([
      "palette.open Ctrl+K",
      "settings.open Ctrl+,",
      "help.shortcuts Ctrl+/",
      "session.new Ctrl+N",
      ...Array.from({ length: 9 }, (_, index) => `session.place${index + 1} Ctrl+${index + 1}`),
      "session.recent Ctrl+E",
      "session.nextRequest Ctrl+Alt+U",
      "settings.connections Ctrl+Shift+M",
      "layout.sidebar Ctrl+B",
      "layout.tools Ctrl+Alt+B",
      "layout.thread Ctrl+Alt+J",
      "thread.previous Alt+PageUp",
      "thread.next Alt+PageDown",
      "thread.resolve Ctrl+Alt+Enter",
      "layout.bottom Ctrl+`",
      "terminal.new Ctrl+Shift+`",
      "terminal.next Ctrl+PageDown",
      "terminal.previous Ctrl+PageUp",
      "history.back Alt+Left",
      "history.forward Alt+Right",
      "appearance.themes Ctrl+Alt+A",
      "appearance.cycle Ctrl+Alt+Shift+A",
      "session.sendNext Ctrl+Shift+Enter",
      "session.sideChat Ctrl+Shift+S",
      "composer.model Ctrl+Alt+1",
      "composer.effort Ctrl+Alt+2",
      "composer.permissions Ctrl+Alt+3",
      "session.dictate Ctrl+Shift+D",
      "files.show Ctrl+Shift+E",
      "files.go Ctrl+P",
      "files.search Ctrl+Shift+F",
      "git.show Ctrl+Shift+G",
      "forge.search Ctrl+F",
      "forge.refresh F5",
    ]);
  });
});

test("a false rule cannot win or consume a fallback, even on a second binding", () => {
  const keys = "Ctrl+Alt+Y";
  const pressed = key({ key: "y", code: "KeyY", ctrlKey: true, altKey: true });
  writeBindings({
    "layout.bottom/3": { keys, when: "inTerminal" },
    "layout.tools": { keys, when: "!inTerminal" },
    "layout.tools/4": { keys: "Alt+4", when: "false" },
    "terminal.new": { keys, when: "false" },
  });
  expect(commandForKey(pressed, true)?.id).toBe("layout.bottom");
  expect(commandForKey(pressed, false)?.id).toBe("layout.tools");
  expect(commandForKey(key({ key: "4", code: "Digit4", altKey: true }))).toBeUndefined();
  const changed = withKeys(readBindings(), commandById("layout.bottom"), "Alt+H", keys);
  expect(changed["layout.bottom/3"]).toEqual({ keys: "Alt+H", when: "inTerminal" });
  writeBindings(changed);
  expect(commandForKey(pressed, true)).toBeUndefined();
  expect(commandById("layout.bottom").shortcuts).toEqual(["Ctrl+`", "Alt+H"]);
});

test("an invalid saved rule disables its binding and cannot expose the default", () => {
  writeBindings({ "session.new": { keys: "Ctrl+N", when: "inComposer &&" } });
  expect(keysOf("session.new")).toEqual([]);
  expect(commandForKey(key({ key: "n", code: "KeyN", ctrlKey: true }))).toBeUndefined();
  expect(commandById("session.new").available()).toBe(true);
});

test("false exact and shifted bindings give way to an eligible default on this device", () => {
  const slash = key({ key: "/", code: "Digit7", ctrlKey: true, shiftKey: true });
  writeBindings({
    "layout.bottom": { keys: "Ctrl+/", when: "inDesktopApp && onMac" },
    "layout.tools": { keys: "Ctrl+Shift+/", when: "false" },
  });
  expect(commandForKey(slash, false, () => true)?.id).toBe("help.shortcuts");
  setInDesktopApp({ platform: "macos" });
  try {
    expect(commandForKey(slash, false, () => true)?.id).toBe("layout.bottom");
  } finally {
    setInDesktopApp({});
  }
});
