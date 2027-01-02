import { commandBindings, nativeCommand } from "./native";
import {
  readBindings,
  writeBindings,
  readSavedSetting,
  writeSavedSetting,
} from "../saved-settings";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import { getLayout } from "../layout/layout";
import { commandById, commandForKey, shortcutContext } from "./registry";
import { getOverlays, openSettings } from "../shell/overlays";
import { project, session } from "../test/sessions";
import { folderCommandId } from "./folder-id";
import { currentView, getHistory, renderApp, createMockSource } from "../test/app";
import { openSession, startGit } from "../test/git";

const palette = "{Control>}k{/Control}";
const settings = "{Control>},{/Control}";
const sidebar = "{Control>}b{/Control}";
const tools = "{Control>}{Alt>}b{/Alt}{/Control}";
const bottom = "{Control>}`{/Control}";

function press(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key,
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  document.activeElement?.dispatchEvent(event);
  return event;
}

describe("shortcuts", () => {
  test("each shortcut runs its command, also from a text field, and is consumed so the browser does not act on it", async () => {
    const { user } = renderApp();
    expect(press("j").defaultPrevented).toBe(false);
    const field = document.createElement("textarea");
    document.body.append(field);
    field.focus();
    await user.keyboard(sidebar);
    expect(getLayout().state.sidebar).toBe(false);
    expect(field.value).toBe("");
    field.remove();
    expect(press("b").defaultPrevented).toBe(true);
    expect(getLayout().state.sidebar).toBe(true);
    await user.keyboard(tools);
    expect(getLayout().state.tools).toBe(true);
    await user.keyboard(bottom);
    expect(getLayout().state.bottom).toBe(true);
    await user.keyboard(settings);
    expect(await screen.findByRole("group", { name: "General" })).toBeTruthy();
  });

  test("while the palette is open, shortcuts do nothing but are still consumed, and Ctrl+K closes it", async () => {
    const { user } = renderApp();
    await user.keyboard(palette);
    await screen.findByRole("dialog", { name: "Command palette" });
    expect(press("b").defaultPrevented).toBe(true);
    for (const key of [sidebar, tools, bottom, settings]) await user.keyboard(key);
    expect(getLayout().state).toMatchObject({ sidebar: true, tools: false, bottom: false });
    expect(getOverlays()).toMatchObject({ palette: true, settings: null, addProject: null });
    await user.keyboard(palette);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("the appearance shortcut opens the theme choices in General", async () => {
    const { user } = renderApp();
    await user.keyboard("{Control>}{Alt>}a{/Alt}{/Control}");
    expect(getOverlays()).toMatchObject({ settings: "general", setting: { name: "Light theme" } });
    expect(await screen.findByRole("group", { name: "Light theme" })).toBeTruthy();
  });

  test("settings supports the sidebar, palette and direct shortcuts", async () => {
    const { user } = renderApp();
    await user.keyboard(settings);
    await user.keyboard(sidebar);
    expect(getLayout().state.sidebar).toBe(false);
    await user.keyboard(palette);
    await screen.findByRole("dialog", { name: "Command palette" });
    await user.keyboard("{Escape}");
    await screen.findByRole("group", { name: "General" });
    await user.keyboard("{Control>}{Shift>}m{/Shift}{/Control}");
    expect(await screen.findByRole("group", { name: "Connections" })).toBeTruthy();
    await user.keyboard(settings);
    expect(screen.getByRole("group", { name: "Connections" })).toBeTruthy();
  });
});

const changeKeys = (name: string) =>
  screen.getByRole("button", { name: "Change shortcut for " + name });
const resetKeys = (name: string) =>
  screen.getByRole("button", { name: "Reset shortcut for " + name });

test("recording takes precedence over settings shortcuts, Escape cancels and Backspace clears", async () => {
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  await user.click(changeKeys("New session"));
  await user.keyboard("a");
  expect(screen.getByRole("alert").textContent).toContain("writing");
  await user.keyboard("{Escape}");
  expect(changeKeys("New session").textContent).toBe("CtrlN");
  await user.click(changeKeys("New session"));
  await user.keyboard(settings);
  expect(screen.getByText("Move Ctrl+, from Settings to New session?")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(changeKeys("Settings").textContent).toBe("Ctrl,");
  await user.click(changeKeys("New session"));
  await user.keyboard("{Backspace}");
  expect(changeKeys("New session").textContent).toBe("None");
  expect(press("n").defaultPrevented).toBe(false);
  await user.click(resetKeys("New session"));
  expect(changeKeys("New session").textContent).toBe("CtrlN");
});

test("taking a shortcut and restoring a taken one each need a yes, and reset all restores both", async () => {
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  await user.click(changeKeys("New session"));
  await user.keyboard(sidebar);
  expect(changeKeys("Sidebar").textContent).toBe("CtrlB");
  await user.click(screen.getByRole("button", { name: "Use Ctrl+B" }));
  expect(changeKeys("Sidebar").textContent).toBe("None");
  expect(changeKeys("New session").textContent).toBe("CtrlB");
  await user.click(resetKeys("Sidebar"));
  expect(screen.getByText("Move Ctrl+B from New session to Sidebar?")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Use Ctrl+B" }));
  expect(changeKeys("New session").textContent).toBe("None");
  await user.click(screen.getByRole("button", { name: "Reset all" }));
  expect(changeKeys("New session").textContent).toBe("CtrlN");
  expect(changeKeys("Sidebar").textContent).toBe("CtrlB");
});

test("moving a shortcut clears the default hidden by the Return key setting", async () => {
  writeSavedSetting("composer.returnKey", "newline");
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  await user.click(changeKeys("Sidebar"));
  await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}");
  expect(
    screen.getByText("Move Ctrl+Shift+Enter from Send and go to next to Sidebar?"),
  ).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Use Ctrl+Shift+Enter" }));
  act(() => writeSavedSetting("composer.returnKey", "send"));
  expect(changeKeys("Send and go to next").textContent).toBe("None");
  expect(changeKeys("Sidebar").textContent).toBe("CtrlShiftEnter");
  expect(commandById("session.sendNext").shortcut).toBeUndefined();
});

test("a new key updates the sidebar, help and dispatch, including a non-Latin layout", async () => {
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  await user.click(changeKeys("New session"));
  await user.keyboard("{Control>}j{/Control}");
  expect(changeKeys("New session").textContent).toBe("CtrlJ");
  expect(screen.getByTitle("New session (Ctrl+J)")).toBeTruthy();
  expect(press("n").defaultPrevented).toBe(false);
  expect(press("о", { code: "KeyJ" }).defaultPrevented).toBe(true);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.keyboard("{Control>}/{/Control}");
  const help = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
  expect(help.textContent).toContain("New sessionCtrlJ");
  await user.keyboard("{Escape}");
});

test("a terminal-only shortcut can share a key with a command outside the terminal", async () => {
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  await user.click(changeKeys("Next terminal"));
  await user.keyboard(sidebar);
  expect(changeKeys("Next terminal").textContent).toBe("CtrlB");
  expect(changeKeys("Sidebar").textContent).toBe("CtrlB");
  const key = new KeyboardEvent("keydown", { key: "b", ctrlKey: true });
  expect(commandForKey(key, true)?.id).toBe("terminal.next");
  expect(commandForKey(key, false)?.id).toBe("layout.sidebar");
});

test("AltGr text is refused when recording and left alone when typing", async () => {
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  await user.click(changeKeys("Sidebar"));
  const at = new KeyboardEvent("keydown", {
    key: "@",
    code: "KeyQ",
    ctrlKey: true,
    altKey: true,
    modifierAltGraph: true,
    bubbles: true,
    cancelable: true,
  });
  fireEvent(changeKeys("Sidebar"), at);
  expect(screen.getByRole("alert").textContent).toContain("writing");
  await user.keyboard("{Escape}{Escape}");
  act(() => writeSavedSetting("keyboard.shortcuts", { "layout.sidebar": "Ctrl+Alt+@" }));
  expect(commandForKey(at)).toBeUndefined();
  const letter = new KeyboardEvent("keydown", {
    key: "b",
    code: "KeyB",
    ctrlKey: true,
    altKey: true,
    modifierAltGraph: true,
  });
  expect(commandForKey(letter)).toBeUndefined();
});

test("recording the removed New terminal default keeps Shift on a US keyboard", async () => {
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  const edit = () => changeKeys("New terminal");
  await user.click(edit());
  await user.keyboard("{Backspace}");
  await user.click(edit());
  fireEvent.keyDown(edit(), { key: "~", code: "Backquote", ctrlKey: true, shiftKey: true });
  expect(edit().textContent).toBe("CtrlShift`");
  expect(changeKeys("Terminal").textContent).toBe("Ctrl`");
  expect(screen.queryByRole("button", { name: "Reset shortcut for New terminal" })).toBeNull();
});

test("a browser control keeps its key until the person agrees", async () => {
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  await user.click(changeKeys("Sidebar"));
  await user.keyboard("{Control>}r{/Control}");
  expect(screen.getByText("Move Ctrl+R from Reload browser to Sidebar?")).toBeTruthy();
  expect(changeKeys("Sidebar").textContent).toBe("CtrlB");
  await user.click(screen.getByRole("button", { name: "Use Ctrl+R" }));
  expect(changeKeys("Sidebar").textContent).toBe("CtrlR");
});

test("Sidebar can use shifted Backquote after New terminal gives it up", async () => {
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  await user.click(changeKeys("New terminal"));
  await user.keyboard("{Backspace}");
  await user.click(changeKeys("Sidebar"));
  fireEvent.keyDown(changeKeys("Sidebar"), {
    key: "~",
    code: "Backquote",
    ctrlKey: true,
    shiftKey: true,
  });
  expect(changeKeys("Sidebar").textContent).toBe("CtrlShift`");
  expect(changeKeys("Terminal").textContent).toBe("Ctrl`");
});

test("Ctrl+Backspace keeps the shortcut and explains why the key is needed", async () => {
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  await user.click(changeKeys("Sidebar"));
  await user.keyboard("{Control>}{Backspace}{/Control}");
  expect(screen.getByRole("alert").textContent).toContain("writing");
  await user.keyboard("{Escape}");
  expect(changeKeys("Sidebar").textContent).toBe("CtrlB");
});

test("an earlier shortcut assignment keeps priority when Return sends again", () => {
  writeSavedSetting("composer.returnKey", "newline");
  writeSavedSetting("keyboard.shortcuts", { "layout.sidebar": "Ctrl+Shift+Enter" });
  writeSavedSetting("composer.returnKey", "send");
  expect(commandById("session.sendNext").shortcut).toBeUndefined();
  const key = new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, shiftKey: true });
  expect(commandForKey(key, false)?.id).toBe("layout.sidebar");
});

const more = (name: string) => screen.getByRole("button", { name: "More for " + name });
const secondKeys = (name: string) =>
  screen.getByRole("button", { name: "Change shortcut 2 for " + name });
const newKeys = (name: string) =>
  screen.queryByRole("button", { name: "New shortcut for " + name });
const row = (name: string) => document.querySelector<HTMLElement>(`[data-setting-name="${name}"]`)!;
const stored = () => Object.entries(readSavedSetting("keyboard.shortcuts"));
const theme = () => readSavedSetting("theme");

type User = ReturnType<typeof renderApp>["user"];

async function choose(user: User, name: string, item: string) {
  await user.click(more(name));
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

async function addKeys(user: User, name: string, keys: string) {
  await choose(user, name, "Add another shortcut");
  await waitFor(() => expect(document.activeElement).toBe(newKeys(name)));
  await user.keyboard(keys);
}

const alt = (key: string) => `{Alt>}${key}{/Alt}`;

test("a click that leaves focus elsewhere still starts recording", async () => {
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  fireEvent.click(changeKeys("Side panel"));
  await user.keyboard(alt("j"));
  expect(readBindings()["layout.tools"]).toBe("Alt+J");
});

test("a command without a usual key gets one and a second, both work at once, and removing them ends that", async () => {
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  expect(changeKeys("Dark mode").textContent).toBe("None");
  expect(screen.queryByRole("button", { name: "More for Dark mode" })).toBeNull();
  await user.click(changeKeys("Dark mode"));
  await user.keyboard("d");
  expect(screen.getByRole("alert").textContent).toContain("writing");
  await user.keyboard(alt("d"));
  expect(changeKeys("Dark mode").textContent).toBe("AltD");
  await addKeys(user, "Dark mode", alt("d"));
  expect(screen.getByRole("alert").textContent).toBe("Dark mode has Alt+D already.");
  await user.keyboard(alt("e"));
  expect(document.activeElement).toBe(secondKeys("Dark mode"));
  expect(secondKeys("Dark mode").textContent).toBe("AltE");
  expect(stored()).toEqual([
    ["appearance.dark", "Alt+D"],
    ["appearance.dark/2", "Alt+E"],
  ]);
  for (const key of ["d", "e"]) {
    act(() => writeSavedSetting("theme", "light"));
    await user.keyboard(alt(key));
    expect(theme()).toBe("dark");
  }
  await choose(user, "Dark mode", "Remove Alt+D");
  act(() => writeSavedSetting("theme", "light"));
  await user.keyboard(alt("d"));
  expect(theme()).toBe("light");
  await user.keyboard(alt("e"));
  expect(theme()).toBe("dark");
  await user.click(resetKeys("Dark mode"));
  expect(changeKeys("Dark mode").textContent).toBe("None");
  expect(stored()).toEqual([]);
  expect(document.activeElement).toBe(changeKeys("Dark mode"));
});

test("Backspace removes a second key alone, only ends the recording of a new one, and Reset takes all others", async () => {
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  await addKeys(user, "Sidebar", alt("j"));
  await choose(user, "Sidebar", "Add another shortcut");
  await waitFor(() => expect(document.activeElement).toBe(newKeys("Sidebar")));
  await user.keyboard("{Backspace}");
  expect(newKeys("Sidebar")).toBeNull();
  expect(stored()).toEqual([["layout.sidebar/2", "Alt+J"]]);
  await user.click(secondKeys("Sidebar"));
  await user.keyboard("{Backspace}");
  expect(stored()).toEqual([]);
  await addKeys(user, "Sidebar", alt("j"));
  await user.click(changeKeys("Sidebar"));
  await user.keyboard("{Backspace}");
  expect(changeKeys("Sidebar").textContent).toBe("AltJ");
  await user.click(resetKeys("Sidebar"));
  expect(changeKeys("Sidebar").textContent).toBe("CtrlB");
  expect(stored()).toEqual([]);
});

test("a folder command is searchable by name and key, shares Ctrl+K only where available and can free it", async () => {
  const build = { name: "Build app", line: "make" };
  const source = createMockSource({
    projects: [{ ...project("p1"), commands: [build] }, project("p2")],
    sessions: [session("s1"), session("s2", { project: "p2" })],
  });
  const { user } = renderApp({ source });
  await openSession("s1");
  act(() => openSettings("shortcuts"));
  const search = screen.getByRole("searchbox", { name: "Search shortcuts" });
  // Set at once: typing it key by key took most of this test's five seconds on a busy machine.
  const find = (value: string) => fireEvent.change(search, { target: { value } });
  find("build app");
  expect(screen.getByRole("region", { name: "Folder commands" })).toBeTruthy();
  await user.click(changeKeys(build.name));
  await user.keyboard("a");
  expect(screen.getByRole("alert").textContent).toContain("writing");
  await user.keyboard(palette);
  expect(
    screen.getByText("Move Ctrl+K from Search sessions and commands to Build app?"),
  ).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Use for both" }));
  expect(stored()).toEqual([[folderCommandId("local", "Build app"), "Ctrl+K"]]);
  find("Ctrl+K");
  const other = "Search sessions and commands";
  for (const name of [build.name, other]) {
    expect(row(name).textContent).toContain("Where both can run, Build app does.");
  }
  await user.keyboard("{Escape}{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(commandForKey(new KeyboardEvent("keydown", { key: "k", ctrlKey: true }))?.title).toBe(
    build.name,
  );
  await openSession("s2");
  await user.keyboard(palette);
  expect(await screen.findByRole("dialog", { name: "Command palette" })).toBeTruthy();
  await user.keyboard("{Escape}");
  await openSession("s1");
  act(() => openSettings("shortcuts"));
  await user.click(resetKeys(build.name));
  expect(stored()).toEqual([]);
  await user.keyboard("{Escape}");
  await user.keyboard(palette);
  expect(await screen.findByRole("dialog", { name: "Command palette" })).toBeTruthy();
});

test("a folder command has four slots even with a quoted name ending in /2", async () => {
  const name = 'Build "site"/2';
  const source = createMockSource({
    projects: [{ ...project("p1"), commands: [{ name, line: "make" }] }],
    sessions: [],
  });
  const { user } = renderApp({ source });
  act(() => openSettings("shortcuts"));
  await user.click(changeKeys(name));
  await user.keyboard(alt("j"));
  for (const key of ["k", "u", "y"]) await addKeys(user, name, alt(key));
  const id = folderCommandId("local", name);
  expect(stored()).toEqual([
    [id, "Alt+J"],
    [id + "/2", "Alt+K"],
    [id + "/3", "Alt+U"],
    [id + "/4", "Alt+Y"],
  ]);
  await user.click(screen.getByRole("button", { name: "More for " + name }));
  expect(screen.queryByRole("menuitem", { name: "Add another shortcut" })).toBeNull();
  await user.click(await screen.findByRole("menuitem", { name: "Remove Alt+J" }));
  expect(changeKeys(name).textContent).toBe("AltK");
  await user.click(resetKeys(name));
  expect(stored()).toEqual([]);
});

test("two commands can share a key, which both rows say with the one that runs, until one changes", async () => {
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  await user.click(changeKeys("Dark mode"));
  await user.keyboard(sidebar);
  expect(screen.getByText("Move Ctrl+B from Sidebar to Dark mode?")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Use for both" }));
  expect(row("Dark mode").textContent).toContain(
    "Ctrl+B is also used for Sidebar. Where both can run, Dark mode does.",
  );
  expect(row("Sidebar").textContent).toContain(
    "Ctrl+B is also used for Dark mode. Where both can run, Dark mode does.",
  );
  act(() => writeSavedSetting("theme", "light"));
  await user.keyboard(sidebar);
  expect(theme()).toBe("dark");
  expect(getLayout().state.sidebar).toBe(true);
  await user.keyboard(sidebar);
  expect(getLayout().state.sidebar).toBe(false);
  await user.click(changeKeys("Sidebar"));
  await user.keyboard(alt("j"));
  expect(screen.queryByText(/is also used for/)).toBeNull();
});

test("moving a key takes only that one, also when it is the second key of the other command", async () => {
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  await addKeys(user, "Sidebar", alt("j"));
  await user.click(changeKeys("Pull"));
  await user.keyboard(alt("j"));
  expect(screen.getByText("Move Alt+J from Sidebar to Pull?")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Use Alt+J" }));
  expect(changeKeys("Pull").textContent).toBe("AltJ");
  expect(changeKeys("Sidebar").textContent).toBe("CtrlB");
  expect(stored()).toEqual([["git.pull", "Alt+J"]]);
});

test("an unrestricted shortcut cannot share a browser control or the usual send and go key", async () => {
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  for (const keys of ["{Control>}r{/Control}", "{Control>}{Shift>}{Enter}{/Shift}{/Control}"]) {
    await user.click(changeKeys("Pull"));
    await user.keyboard(keys);
    expect(screen.getByText(/^Move .* to Pull\?$/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use for both" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
  }
  expect(stored()).toEqual([]);
});

test("the record of an earlier version works, with a double key it left and the further keys it kept", async () => {
  writeSavedSetting("keyboard.shortcuts", {
    "layout.sidebar/2": "Alt+J",
    "git.pull": "Alt+K",
    "session.new": "Alt+J",
    "later.command": "Alt+9",
  });
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  expect(secondKeys("Sidebar").textContent).toBe("AltJ");
  expect(changeKeys("Pull").textContent).toBe("AltK");
  expect(row("Sidebar").textContent).toContain(
    "Alt+J is also used for New session. Where both can run, New session does.",
  );
  await user.click(resetKeys("New session"));
  expect(stored()).toContainEqual(["later.command", "Alt+9"]);
  await user.keyboard(alt("j"));
  expect(getLayout().state.sidebar).toBe(false);
});

test("the 65th entry is refused in words and nothing is lost", async () => {
  const full = Object.fromEntries(Array.from({ length: 64 }, (_, at) => [`later.${at}`, "Alt+9"]));
  writeSavedSetting("keyboard.shortcuts", full);
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  await user.click(changeKeys("Pull"));
  await user.keyboard(alt("j"));
  expect(within(row("Pull")).getByRole("alert").textContent).toBe(
    "Too many shortcuts were changed. Reset one of them first.",
  );
  expect(changeKeys("Pull").textContent).toBe("None");
  expect(stored()).toEqual(Object.entries(full));
});

test("Reset all can be undone in the old order, until the next change", async () => {
  const before = { "git.pull": "Ctrl+B", "layout.sidebar/2": "Alt+J", "git.push": "Ctrl+B" };
  writeSavedSetting("keyboard.shortcuts", before);
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  await user.click(screen.getByRole("button", { name: "Reset all" }));
  expect(stored()).toEqual([]);
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(stored()).toEqual(Object.entries(before));
  await user.click(screen.getByRole("button", { name: "Reset all" }));
  await user.click(changeKeys("Fetch"));
  await user.keyboard(alt("j"));
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  await user.click(resetKeys("Fetch"));
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

test("the search of the page keeps a row whose key changed, and Escape empties it before it closes Settings", async () => {
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  const search = screen.getByRole<HTMLInputElement>("searchbox", { name: "Search shortcuts" });
  await user.type(search, "ctrl+b");
  expect(screen.getAllByRole("button", { name: /^Change shortcut for/ })).toHaveLength(1);
  await user.click(changeKeys("Sidebar"));
  await user.keyboard(alt("j"));
  expect(changeKeys("Sidebar").textContent).toBe("AltJ");
  await user.type(search, "x");
  expect(screen.getByRole("status").textContent).toBe("No shortcut matches “ctrl+bx”.");
  await user.keyboard("{Escape}");
  expect(search.value).toBe("");
  expect(getOverlays().settings).toBe("shortcuts");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(getOverlays().settings).toBeNull());
});

test("Add shortcut lists every command, empties the search and records in the chosen row", async () => {
  writeSavedSetting("keyboard.shortcuts", {
    "git.push": "Alt+1",
    "git.push/2": "Alt+2",
    "git.push/3": "Alt+3",
    "git.push/4": "Alt+4",
  });
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  const search = screen.getByRole<HTMLInputElement>("searchbox", { name: "Search shortcuts" });
  await user.type(search, "terminal");
  await user.click(screen.getByRole("combobox", { name: "Add shortcut" }));
  await user.type(await screen.findByPlaceholderText("Search"), "pu");
  const full = screen.getByRole("option", { name: /^Push/ });
  expect(full.getAttribute("aria-disabled")).toBe("true");
  expect(full.querySelectorAll(":scope kbd > kbd")).toHaveLength(8);
  await user.click(screen.getByRole("option", { name: "Pull" }));
  await waitFor(() => expect(document.activeElement).toBe(changeKeys("Pull")));
  expect(search.value).toBe("");
  await user.keyboard(alt("j"));
  expect(changeKeys("Pull").textContent).toBe("AltJ");
  await user.click(more("Push, or put on GitHub"));
  await screen.findByRole("menuitem", { name: "Remove Alt+4" });
  expect(screen.queryByRole("menuitem", { name: "Add another shortcut" })).toBeNull();
});

test("while a dialog is open, a command without a usual key does not run and its key is swallowed", async () => {
  writeSavedSetting("keyboard.shortcuts", { "appearance.dark": "Alt+J" });
  writeSavedSetting("theme", "light");
  const { user } = renderApp();
  await user.keyboard("{Control>}/{/Control}");
  await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
  const alone = { ctrlKey: false, altKey: true };
  expect(press("j", alone).defaultPrevented).toBe(true);
  expect(theme()).toBe("light");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(press("j", alone).defaultPrevented).toBe(true);
  expect(theme()).toBe("dark");
});

test("the keys that go to a session are recorded and changed like any other, also Ctrl+Tab", async () => {
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  expect(changeKeys("Go to session 1").textContent).toBe("Ctrl1");
  await user.click(changeKeys("Go to session 1"));
  await user.keyboard("{Control>}{Tab}{/Control}");
  expect(changeKeys("Go to session 1").textContent).toBe("CtrlTab");
  await user.click(changeKeys("Next session"));
  await user.keyboard("{Alt>}{Shift>}{Tab}{/Shift}{/Alt}");
  expect(screen.getByRole("alert").textContent).toContain("reserved");
  await user.keyboard("{Control>}{Shift>}{Tab}{/Shift}{/Control}");
  expect(changeKeys("Next session").textContent).toBe("CtrlShiftTab");
  expect(stored()).toEqual([
    ["session.place1", "Ctrl+Tab"],
    ["session.next", "Ctrl+Shift+Tab"],
  ]);
});

test("Ctrl+K still closes the palette when another command shares it", async () => {
  writeSavedSetting("keyboard.shortcuts", { "git.pull": "Ctrl+K" });
  const { user } = renderApp();
  await user.keyboard(palette);
  await screen.findByRole("dialog", { name: "Command palette" });
  await user.keyboard(palette);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("Commit by its key ends in the message field, and a command that takes away the focus gives it to the page", async () => {
  writeSavedSetting("keyboard.shortcuts", {
    "git.commit": "Alt+J",
    "bots.open": "Alt+K",
    "forge.start/2": "Alt+K",
  });
  const { user } = startGit();
  await openSession("s1");
  await user.click(screen.getByRole("textbox", { name: "Message" }));
  await user.keyboard(alt("j"));
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Commit message" })),
  );
  await user.keyboard(alt("k"));
  await waitFor(() => expect(currentView(getHistory()).kind).toBe("coming-soon"));
  await waitFor(() => expect(document.activeElement).not.toBe(document.body));
});

test("terminal and composer can share a shortcut without taking it elsewhere", async () => {
  const keys = "Ctrl+Alt+Y";
  writeBindings({
    "layout.bottom": { keys, when: "inTerminal" },
    "layout.tools": { keys, when: "inComposer" },
  });
  const { user } = renderApp({
    source: createMockSource({ projects: [project("p1")], sessions: [session("s1")] }),
  });
  await openSession("s1");
  const box = screen.getByRole("textbox", { name: "Message" });
  await user.click(box);
  expect(shortcutContext()).toMatchObject({
    inTextField: true,
    inComposer: true,
    composerEmpty: true,
  });
  await user.type(box, "Hello");
  expect(shortcutContext().composerEmpty).toBe(false);
  await user.keyboard("{Control>}{Alt>}y{/Alt}{/Control}");
  expect(getLayout().state.tools).toBe(true);
  const field = document.createElement("textarea");
  document.body.append(field);
  try {
    field.focus();
    expect(press("y", { altKey: true }).defaultPrevented).toBe(false);
    field.setAttribute("data-terminal-input", "");
    expect(shortcutContext()).toMatchObject({
      inTerminal: true,
      inTextField: false,
      inComposer: false,
    });
    act(() => {
      expect(press("y", { altKey: true }).defaultPrevented).toBe(true);
    });
    expect(getLayout().state.bottom).toBe(true);
  } finally {
    field.remove();
  }
  act(() => openSettings("shortcuts"));
  for (const name of ["Side panel", "Terminal"])
    expect(row(name).textContent).not.toContain("also used");
});

const whenButton = (name: string) => screen.getByRole("button", { name: "When for " + name });
const expression = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Expression" });

test("a conditional second shortcut can share the usual key of Send and go to next", async () => {
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  await choose(user, "Side panel", "Add another shortcut");
  await user.click(whenButton("shortcut 2 for Side panel"));
  fireEvent.change(expression(), { target: { value: "composerEmpty" } });
  await user.click(screen.getByRole("button", { name: "Done" }));
  await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}");
  expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Use Ctrl+Shift+Enter" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Use for both" }));
  expect(readBindings()["layout.tools/2"]).toEqual({
    keys: "Ctrl+Shift+Enter",
    when: "composerEmpty",
  });
  expect(changeKeys("Send and go to next").textContent).toBe("CtrlShiftEnter");
  for (const name of ["Side panel", "Send and go to next"])
    expect(row(name).textContent).toContain("Where both can run, Side panel does.");
});

test("restoring the usual send and go key can keep a conditional shortcut", async () => {
  const keys = "Ctrl+Shift+Enter";
  const conditional = { keys, when: "composerEmpty" };
  writeBindings({ "session.sendNext": null, "layout.tools/2": conditional });
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  await user.click(resetKeys("Send and go to next"));
  await user.click(screen.getByRole("button", { name: "Use for both" }));
  expect(readBindings()).toEqual({ "layout.tools/2": conditional });
  expect(commandById("session.sendNext").shortcut).toBe(keys);
});

test("When edits blocks and text, rejecting unfinished edits and cancelling on Escape", async () => {
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  const control = whenButton("Sidebar");
  await user.click(control);
  const add = () => screen.getAllByRole("button", { name: "Add condition" })[0]!;
  await user.click(add());
  await user.click(screen.getByRole("button", { name: "Not" }));
  expect(expression().value).toBe("!inTerminal");
  await user.click(add());
  await user.click(screen.getAllByRole("combobox", { name: "Condition" })[1]!);
  await user.type(await screen.findByLabelText("Search options"), "sidePanelOpen");
  await user.click(screen.getByRole("option", { name: /sidePanelOpen/ }));
  expect(expression().value).toBe("!inTerminal && sidePanelOpen");
  const nested = "!inTerminal && (sidePanelOpen || inComposer)";
  fireEvent.change(expression(), { target: { value: nested } });
  expect(screen.getAllByRole("combobox", { name: "Match" })).toHaveLength(2);
  await user.click(screen.getByRole("searchbox", { name: "Search shortcuts" }));
  expect(control.textContent).toContain(nested);
  expect(readSavedSetting("keyboard.shortcuts")["layout.sidebar"]).toBeNull();
  await user.click(control);
  fireEvent.change(expression(), { target: { value: "inTerminal &&" } });
  expect(screen.getByRole("alert").textContent).toContain("Expected a condition");
  expect(expression().getAttribute("aria-invalid")).toBe("true");
  expect(add().matches(":disabled")).toBe(true);
  await user.click(screen.getByRole("searchbox", { name: "Search shortcuts" }));
  await user.click(control);
  expect(expression().value).toBe(nested);
  await user.click(screen.getByRole("button", { name: "Clear rule" }));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(control));
  expect(control.textContent).toContain(nested);
  await user.click(control);
  await user.click(screen.getByRole("button", { name: "Clear rule" }));
  await user.click(screen.getByRole("searchbox", { name: "Search shortcuts" }));
  expect(stored()).toEqual([]);
  expect(control.textContent).toContain("Always");
});

test.each(["Done", "outside click", "focus only"])(
  "leaving When for search ends shortcut recording (%s)",
  async (close) => {
    const { user } = renderApp();
    act(() => openSettings("shortcuts"));
    await choose(user, "Side panel", "Add another shortcut");
    await waitFor(() => expect(document.activeElement).toBe(newKeys("Side panel")));
    const trigger = whenButton("shortcut 2 for Side panel");
    if (close === "focus only") trigger.focus();
    else {
      await user.click(trigger);
      await user.type(expression(), "inComposer");
      if (close === "Done") await user.click(screen.getByRole("button", { name: "Done" }));
    }
    const search = screen.getByRole<HTMLInputElement>("searchbox", { name: "Search shortcuts" });
    await user.click(search);
    expect(newKeys("Side panel")).toBeNull();
    await user.keyboard("term");
    expect(search.value).toBe("term");
    expect(stored()).toEqual([]);
  },
);

test("a rule set before recording avoids a conflict and survives reset and undo", async () => {
  const first = { keys: "Ctrl+Alt+Y", when: "inTerminal" };
  writeBindings({ "layout.bottom": first, "future.action": "Alt+7" });
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  await choose(user, "Side panel", "Add another shortcut");
  await waitFor(() => expect(document.activeElement).toBe(newKeys("Side panel")));
  const trigger = whenButton("shortcut 2 for Side panel");
  await user.click(trigger);
  await user.type(expression(), "inComposer");
  await user.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(document.activeElement).toBe(newKeys("Side panel")));
  await user.keyboard("{Control>}{Alt>}y{/Alt}{/Control}");
  const saved = {
    "layout.bottom": first,
    "future.action": "Alt+7",
    "layout.tools/2": { ...first, when: "inComposer" },
  };
  expect(readBindings()).toEqual(saved);
  await user.click(screen.getByRole("button", { name: "Reset all" }));
  expect(readBindings()).toEqual({ "future.action": "Alt+7" });
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(readBindings()).toEqual(saved);
  await user.click(whenButton("shortcut 2 for Side panel"));
  fireEvent.change(expression(), { target: { value: "terminalOpen" } });
  await user.click(screen.getByRole("searchbox", { name: "Search shortcuts" }));
  await user.click(screen.getByRole("button", { name: "Use for both" }));
  for (const name of ["Terminal", "Side panel"])
    expect(row(name).textContent).toContain("Where both can run, Side panel does.");
});

test("a forwarded key is in the preview even when a field has focus in the app", () => {
  writeBindings({
    "layout.sidebar": { keys: "Alt+Y", when: "inPreview && !inTextField" },
    "layout.tools": { keys: "Alt+J", when: "inComposer" },
  });
  renderApp();
  const field = document.createElement("input");
  document.body.append(field);
  try {
    field.focus();
    const forwarded = commandBindings("browser");
    const combo = forwarded.find((one) => one.key === "y" && one.alt);
    expect(combo).toBeDefined();
    expect(forwarded.some((one) => one.key === "j" && one.alt && !one.ctrl)).toBe(false);
    expect(shortcutContext()).toMatchObject({ inPreview: false, inTextField: true });
    act(() => nativeCommand(combo!));
    expect(getLayout().state.sidebar).toBe(false);
    expect(shortcutContext().inPreview).toBe(false);
  } finally {
    field.remove();
  }
});

test("the side panel condition follows visibility without moving focus into the panel", async () => {
  writeBindings({
    "layout.sidebar": { keys: "Alt+Y", when: "!inTerminal && sidePanelOpen" },
  });
  const { user } = renderApp();
  const toggle = () => press("y", { altKey: true, ctrlKey: false }).defaultPrevented;
  expect(toggle()).toBe(false);
  await user.keyboard(tools);
  act(() => {
    expect(toggle()).toBe(true);
  });
  expect(getLayout().state.sidebar).toBe(false);
  await user.keyboard(tools);
  expect(toggle()).toBe(false);
});

test("a folder command keeps its rule in its own slot after a conflict or removal", async () => {
  const name = "Check build";
  const id = folderCommandId("local", name);
  const source = createMockSource({
    projects: [{ ...project("p1"), commands: [{ name, line: "make" }] }],
    sessions: [],
  });
  const keys = "Ctrl+Alt+Y";
  writeBindings({
    "layout.bottom": { keys, when: "inTerminal" },
    [id + "/3"]: "Alt+P",
  });
  const { user } = renderApp({ source });
  act(() => openSettings("shortcuts"));
  await user.click(whenButton(name));
  fireEvent.change(expression(), { target: { value: "inComposer" } });
  await user.click(screen.getByRole("button", { name: "Done" }));
  expect(readBindings()[id + "/3"]).toEqual({ keys: "Alt+P", when: "inComposer" });
  await addKeys(user, name, "{Control>}{Alt>}y{/Alt}{/Control}");
  await user.click(whenButton("proposed Ctrl+Alt+Y for Check build"));
  fireEvent.change(expression(), { target: { value: "!inTerminal" } });
  await user.click(screen.getByRole("button", { name: "Done" }));
  expect(readBindings()[id]).toEqual({ keys, when: "!inTerminal" });
  await choose(user, name, "Remove Ctrl+Alt+Y");
  expect(whenButton(name).textContent).toContain("inComposer");
  expect(readBindings()[id]).toBeUndefined();
  expect(readBindings()[id + "/3"]).toEqual({ keys: "Alt+P", when: "inComposer" });
});

test("a change in another window cannot redirect a recording to the next rule", async () => {
  const third = { keys: "Alt+P", when: "inComposer" };
  writeBindings({ "layout.tools": "Alt+H", "layout.tools/3": third });
  const { user } = renderApp();
  act(() => openSettings("shortcuts"));
  await user.click(changeKeys("Side panel"));
  const key = "whaleshark.keyboard.shortcuts";
  const value = { "layout.tools": null, "layout.tools/3": null };
  localStorage.setItem(key, JSON.stringify({ value }));
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key }));
  });
  expect(changeKeys("Side panel").textContent).toBe("AltP");
  await user.keyboard(alt("j"));
  expect(readBindings()).toEqual({ "layout.tools": null, "layout.tools/3": third });
});
