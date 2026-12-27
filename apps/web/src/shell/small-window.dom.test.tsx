import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { createMockSource, fakeDesktopWindow, getHistory, renderApp } from "../test/app";
import { project, session } from "../test/sessions";

function start(width = 480) {
  const source = createMockSource({
    projects: [project("p1", "whaleshark")],
    sessions: [session("a", { title: "Alpha" })],
  });
  return renderApp({
    source,
    width,
    height: 480,
    desktop: { window: fakeDesktopWindow().window },
  });
}

const sidebar = () => screen.queryByRole("complementary", { name: "Sidebar" });
const toggle = () => screen.getByRole("button", { name: "Sidebar" });
const scrim = () => document.querySelector<HTMLElement>("[data-scrim]");

test("in a small window the sidebar gives its place to the conversation", () => {
  start();
  expect(sidebar()).toBeNull();
  expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Go back" })).toBeNull();
});

test("Escape dismisses a candidate without closing the sidebar during a rename", async () => {
  const { user } = start();
  await user.click(toggle());
  const row = () => screen.getByRole("button", { name: /^Alpha,/ });
  row().focus();
  await user.keyboard("{F2}東京");
  const field = screen.getByRole("textbox", { name: "Session title" });
  for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
    expect(fireEvent.keyDown(field, { key: "Escape", ...init })).toBe(true);
    expect(sidebar()).toBeTruthy();
    expect(document.activeElement).toBe(field);
  }
  await user.keyboard("{Escape}");
  expect(document.activeElement).toBe(row());
});

test("it opens over the conversation, and goes by Escape, a click beside it, or when something was opened", async () => {
  const { user } = start();
  await user.click(toggle());
  expect(within(sidebar()!).getByRole("button", { name: "Sidebar" })).toBe(document.activeElement);
  expect(screen.getByRole("main").hasAttribute("inert")).toBe(true);
  await user.unhover(document.activeElement!);
  await user.keyboard("{Escape}");
  expect(sidebar()).toBeNull();
  expect(document.activeElement).toBe(toggle());
  await user.click(toggle());
  act(() => void fireEvent.click(scrim()!));
  expect(sidebar()).toBeNull();
  await user.click(toggle());
  await user.click(screen.getByRole("button", { name: /^Alpha,/ }));
  expect(sidebar()).toBeNull();
  expect(scrim()).toBeNull();
  expect(screen.getByRole("main", { name: "Main" }).textContent).toContain("Alpha");
});

test.each([/^Alpha,/, /^Automations$/, /^Settings$/])(
  "choosing the current sidebar destination %s uncovers the main area without adding history",
  async (name) => {
    const { user } = start();
    const choose = async () => {
      await user.click(toggle());
      await user.click(within(sidebar()!).getByRole("button", { name }));
    };
    await choose();
    const history = getHistory();
    await choose();
    expect(sidebar()).toBeNull();
    expect(scrim()).toBeNull();
    expect(screen.getByRole("main").hasAttribute("inert")).toBe(false);
    expect(getHistory()).toBe(history);
  },
);

test("the tools button is left out where it does nothing", async () => {
  const { user } = start();
  expect(screen.getByRole("button", { name: "Tools pane" })).toBeTruthy();
  await user.click(toggle());
  await user.click(screen.getByRole("button", { name: "Automations" }));
  expect(screen.queryByRole("button", { name: "Tools pane" })).toBeNull();
  expect(screen.getByRole("button", { name: "Bottom pane" })).toBeTruthy();
});

test("in the narrowest window the menu of a session opens the panes, and the focus comes back to it", async () => {
  const { user } = start(360);
  await user.click(toggle());
  await user.click(screen.getByRole("button", { name: /^Alpha,/ }));
  const main = within(screen.getByRole("main", { name: "Main" }));
  expect(main.queryByRole("button", { name: "Tools pane" })).toBeNull();
  expect(main.queryByRole("button", { name: "Bottom pane" })).toBeNull();
  expect(main.getByRole("button", { name: "Close" })).toBeTruthy();
  await user.click(main.getByRole("button", { name: "Session menu" }));
  await screen.findByRole("menu");
  expect(
    screen
      .getAllByRole("menuitem")
      .slice(0, 6)
      .map((item) => item.textContent),
  ).toEqual([
    "Changes",
    "Files",
    "Terminal",
    "Browser",
    "Tools paneCtrl+Alt+B",
    "Linked PRs and issues",
  ]);
  await user.click(screen.getByRole("menuitem", { name: /^Tools pane/ }));
  const tools = await screen.findByRole("complementary", { name: "Tools" });
  await waitFor(() => expect(tools.contains(document.activeElement)).toBe(true));
  expect(within(tools).getByRole("button", { name: "Tools pane" })).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(document.activeElement).toBe(main.getByRole("button", { name: "Session menu" })),
  );
});
