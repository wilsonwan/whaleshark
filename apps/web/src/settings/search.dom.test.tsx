import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import { openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { findSettings, settingsItems } from "./search";

test("searching logs finds Open logs folder, and choosing it opens About on that row", async () => {
  const { user } = renderApp({
    source: createMockSource({ projects: [], sessions: [] }),
    desktop: { app: { version: "1.0.0" }, logs: { open: async () => "" } },
  });
  act(() => openSettings("general"));
  const dialog = within(await screen.findByRole("dialog", { name: "General" }));
  await user.type(dialog.getByRole("searchbox", { name: "Search settings" }), "logs");
  const found = within(dialog.getByRole("list", { name: "Settings on About" }));
  await user.click(found.getByRole("button", { name: "Open logs folder" }));
  const about = await screen.findByRole("dialog", { name: "About" });
  await waitFor(() =>
    expect(
      about.querySelector('[data-setting-name="Open logs folder"]')?.hasAttribute("data-found"),
    ).toBe(true),
  );
});

test("Enter on a search opens the first matching setting's page", async () => {
  const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
  act(() => openSettings("general"));
  const dialog = within(await screen.findByRole("dialog", { name: "General" }));
  await user.type(
    dialog.getByRole("searchbox", { name: "Search settings" }),
    "branch prefix{Enter}",
  );
  const page = await screen.findByRole("dialog", { name: "Worktrees" });
  await waitFor(() =>
    expect(
      page.querySelector('[data-setting-name="Branch name prefix"]')?.hasAttribute("data-found"),
    ).toBe(true),
  );
});

test("each searchable setting has a unique name, and a search needs every word", () => {
  const names = settingsItems.map((item) => `${item.page}/${item.name}`);
  expect(new Set(names).size).toBe(names.length);
  expect(findSettings("port windows").map((item) => item.name)).toEqual([
    "Allow port forwarding from Windows",
  ]);
  expect(findSettings("   ")).toEqual([]);
});
