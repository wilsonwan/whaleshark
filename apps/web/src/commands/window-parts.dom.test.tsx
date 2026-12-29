import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vite-plus/test";
import { getLayout, updateLayout, withTools } from "../layout";
import { createMockSource, newSessionView, renderApp, showView, toggleSidebar } from "../test/app";
import { friends, missionId } from "../test/missions";
import { useFastClock } from "../test/fast-clock";
import { openSession, showTool, startGit } from "../test/git";
import { stubTerminalScreen, typingInTerminal } from "../test/terminal-screen";
import { setInDesktopApp } from "./in-desktop";
import { resetWindowParts } from "./window-parts";

beforeEach(useFastClock);
afterEach(() => {
  resetWindowParts();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const next = "{F6}";
const previous = "{Shift>}{F6}{/Shift}";

async function start() {
  const app = startGit();
  setInDesktopApp({ platform: "linux" });
  onTestFinished(() => setInDesktopApp({}));
  await openSession("s1");
  return app;
}

const showTools = (isShown: boolean) =>
  act(async () => updateLayout((state) => withTools(state, isShown)));

const focused = () => document.activeElement;
const sidebar = () => screen.getByRole("complementary", { name: "Sidebar" });
const row = () => sidebar().querySelector('[data-row-id="s1"]');
const conversation = () => screen.getByRole("region", { name: "Conversation" });
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });

test("F6 goes round the parts and ends on the control where it began, and Shift+F6 goes the other way", async () => {
  const { user } = await start();
  await showTool("files");
  const tab = screen.getByRole("tab", { name: "Files" });
  const settings = within(sidebar()).getByRole("button", { name: "Settings" });
  settings.focus();
  for (const part of [conversation(), box(), tab, settings]) {
    await user.keyboard(next);
    expect(focused()).toBe(part);
  }
  for (const part of [tab, box(), conversation(), settings]) {
    await user.keyboard(previous);
    expect(focused()).toBe(part);
  }
});

test("without any focus F6 begins at the row of the open session, and Shift+F6 at the side pane, also when it has only its list", async () => {
  const { user } = await start();
  await showTools(true);
  act(() => (focused() as HTMLElement).blur());
  await user.keyboard(next);
  expect(focused()).toBe(row());
  act(() => (focused() as HTMLElement).blur());
  await user.keyboard(previous);
  expect(focused()?.textContent).toBe("ChangesC");
  await user.keyboard(previous);
  expect(focused()).toBe(box());
});

test("a button beside the message box belongs to its part and gets the focus back, and the text and the caret stay", async () => {
  const { user } = await start();
  await user.type(box(), "Keep this");
  box().setSelectionRange(2, 4);
  await user.keyboard(next);
  expect(focused()).toBe(row());
  await user.keyboard(previous);
  expect(focused()).toBe(box());
  expect([box().value, box().selectionStart, box().selectionEnd]).toEqual(["Keep this", 2, 4]);
  const send = screen.getByRole("button", { name: "Send" });
  send.focus();
  await user.keyboard(previous);
  expect(focused()).toBe(conversation());
  await user.keyboard(next);
  expect(focused()).toBe(send);
});

test("hidden parts are left out, and with a single one the focus stays", async () => {
  const { user } = await start();
  await showTools(false);
  act(() => toggleSidebar(true));
  expect(getLayout().state.sidebar).toBe(false);
  box().focus();
  await user.keyboard(next);
  expect(focused()).toBe(conversation());
  await user.keyboard(next);
  expect(focused()).toBe(box());
  await showTool("files");
  await user.click(screen.getByRole("button", { name: "Make wide" }));
  const wide = screen.getByRole("button", { name: "Show the conversation" });
  wide.focus();
  await user.keyboard(next);
  expect(focused()).toBe(wide);
});

test("on a page without a conversation the page itself takes the focus for as long as it has it", async () => {
  const { user } = await start();
  await act(async () => showView({ kind: "new" }));
  await waitFor(() => expect(newSessionView()).toBeTruthy());
  const main = screen.getByRole("main");
  within(sidebar()).getByRole("button", { name: "Settings" }).focus();
  await user.keyboard(next);
  expect(focused()).toBe(main);
  await user.keyboard(next);
  expect(focused()?.tagName).toBe("TEXTAREA");
  expect(main.hasAttribute("tabindex")).toBe(false);
});

test("on the page of a project its pane takes the place of the side pane", async () => {
  const { sample, mission } = friends();
  const { user } = renderApp({ source: createMockSource(sample, { missions: [mission] }) });
  setInDesktopApp({ platform: "linux" });
  onTestFinished(() => setInDesktopApp({}));
  act(() => showView({ kind: "mission", machine: "local", id: missionId }));
  await screen.findByRole("region", { name: "Conversation" });
  const pane = await screen.findByRole("complementary", { name: "Project pane" });
  const tab = await within(pane).findByRole("tab", { selected: true });
  box().focus();
  await user.keyboard(next);
  expect(focused()).toBe(tab);
  await user.keyboard(next);
  expect(sidebar().contains(focused())).toBe(true);
  await user.keyboard(next);
  expect(focused()).toBe(conversation());
  await user.keyboard(next);
  expect(focused()).toBe(box());
  await user.keyboard("{Control>}{Shift>}t{/Shift}{/Control}");
  expect(screen.queryByText("No closed tab to bring back")).toBeNull();
  expect(focused()).toBe(box());
});

test("a menu or a dialog over the page keeps the focus", async () => {
  const { user } = await start();
  await showTool("files");
  await user.click(screen.getByRole("button", { name: "Open a tab" }));
  const menu = await screen.findByRole("menu");
  await waitFor(() => expect(menu.contains(focused())).toBe(true));
  const inMenu = focused();
  await user.keyboard(next);
  expect(menu.contains(focused())).toBe(true);
  expect(focused()).toBe(inMenu);
  await user.keyboard("{Escape}");
  await user.keyboard("{Control>}k{/Control}");
  const dialog = await screen.findByRole("dialog", { name: "Command palette" });
  await waitFor(() => expect(dialog.contains(focused())).toBe(true));
  await user.keyboard(next + previous);
  expect(dialog.contains(focused())).toBe(true);
});

test("a program in the terminal gets the keys, and a button of its pane lies between the message box and the side pane", async () => {
  stubTerminalScreen();
  const { user } = await start();
  await showTool("files");
  box().focus();
  await user.keyboard("{Control>}`{/Control}");
  const input = await typingInTerminal();
  await user.keyboard(next + previous);
  expect(focused()).toBe(input);
  const close = screen.getByRole("button", { name: "Close bottom pane" });
  close.focus();
  await user.keyboard(next);
  expect(focused()).toBe(screen.getByRole("tab", { name: "Files" }));
  close.focus();
  await user.keyboard(previous);
  expect(focused()).toBe(box());
});
