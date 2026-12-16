import { screen, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import { renderApp } from "../test/app";

test("General holds Appearance and Sidebar, and nothing kept on a machine", async () => {
  const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
  await user.click(screen.getByRole("button", { name: "Settings" }));
  const dialog = await screen.findByRole("dialog", { name: "General" });
  const titles = within(dialog)
    .getAllByRole("heading", { level: 3 })
    .map((heading) => heading.textContent);
  expect(titles).toEqual(["Appearance", "Sidebar"]);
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
