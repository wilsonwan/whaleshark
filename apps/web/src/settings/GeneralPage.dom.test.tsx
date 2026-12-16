import { screen, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import { renderApp } from "../test/app";
import { asksFirst } from "./confirmations";

test("General holds Appearance, Sidebar and Confirmations, and nothing kept on a machine", async () => {
  const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
  await user.click(screen.getByRole("button", { name: "Settings" }));
  const dialog = await screen.findByRole("dialog", { name: "General" });
  const titles = within(dialog)
    .getAllByRole("heading", { level: 3 })
    .map((heading) => heading.textContent);
  expect(titles).toEqual(["Appearance", "Sidebar", "Confirmations"]);
  const sidebar = within(dialog).getByRole("region", { name: "Sidebar" });
  expect(within(sidebar).getByRole("combobox", { name: "Group sessions by" })).toBeTruthy();
  const icon = within(sidebar).getByRole("group", { name: "Icon in session lists" });
  const pressed = () =>
    within(icon)
      .getAllByRole("button", { pressed: true })
      .map((choice) => choice.textContent);
  expect(pressed()).toEqual(["Project"]);
  await user.click(within(icon).getByRole("button", { name: "Agent" }));
  expect(pressed()).toEqual(["Agent"]);
  expect(within(dialog).queryByText(/kept on this machine/)).toBeNull();
});

test("Appearance sets the size of message text and of code, and the code font", async () => {
  const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
  await user.click(screen.getByRole("button", { name: "Settings" }));
  const dialog = await screen.findByRole("dialog", { name: "General" });
  const choose = async (name: string, option: string) => {
    await user.click(within(dialog).getByRole("combobox", { name }));
    await user.click(await screen.findByRole("option", { name: option }));
  };
  await choose("Message text", "Large (112%)");
  await choose("Code size", "Small (90%)");
  await choose("Code font", "JetBrains Mono");
  const { messageSize, codeSize, codeFont } = document.documentElement.dataset;
  expect({ messageSize, codeSize, codeFont }).toEqual({
    messageSize: "large",
    codeSize: "small",
    codeFont: "jetbrains-mono",
  });
});

test("Confirmations turn each question off and on, and are kept in this browser", async () => {
  const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
  await user.click(screen.getByRole("button", { name: "Settings" }));
  const dialog = await screen.findByRole("dialog", { name: "General" });
  const group = within(dialog).getByRole("region", { name: "Confirmations" });
  const switches = within(group).getAllByRole("switch");
  expect(switches.map((control) => control.getAttribute("aria-checked"))).toEqual([
    "true",
    "true",
    "true",
    "true",
  ]);
  const terminal = within(group).getByRole("switch", {
    name: "Ask before closing a terminal that is running something",
  });
  await user.click(terminal);
  expect(terminal.getAttribute("aria-checked")).toBe("false");
  expect(asksFirst("closeTerminal")).toBe(false);
  expect(asksFirst("archive")).toBe(true);
  await user.click(terminal);
  expect(asksFirst("closeTerminal")).toBe(true);
});
