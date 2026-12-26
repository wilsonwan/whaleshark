import { writeSavedSetting } from "../saved-settings";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import { getLayout } from "../layout/layout";
import { commandById, commandForKey } from "./registry";
import { getOverlays, openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";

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
