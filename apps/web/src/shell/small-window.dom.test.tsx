import { act, fireEvent, screen, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { createMockSource, fakeDesktopWindow, renderApp } from "../test/app";
import { project, session } from "../test/sessions";

function start() {
  const source = createMockSource({
    projects: [project("p1", "whaleshark")],
    sessions: [session("a", { title: "Alpha" })],
  });
  return renderApp({
    source,
    width: 480,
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

test("the tools button is left out where it does nothing", async () => {
  const { user } = start();
  expect(screen.getByRole("button", { name: "Tools pane" })).toBeTruthy();
  await user.click(toggle());
  await user.click(screen.getByRole("button", { name: "Automations" }));
  expect(screen.queryByRole("button", { name: "Tools pane" })).toBeNull();
  expect(screen.getByRole("button", { name: "Bottom pane" })).toBeTruthy();
});
