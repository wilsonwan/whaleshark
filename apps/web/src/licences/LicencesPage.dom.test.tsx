import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import { openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import type { LicenceList } from "./list";

const list: LicenceList = {
  own: "Whaleshark's own text",
  entries: [
    { name: "alpha", version: "1.2.3", licence: "MIT", places: ["Desktop"], text: "Alpha text" },
    {
      name: "Beta model",
      licence: "Apache-2.0",
      places: ["Server"],
      downloaded: true,
      source: "https://example.com/beta",
      terms: "https://example.com/terms",
      text: "Beta text",
    },
  ],
};

afterEach(() => {
  vi.doUnmock("./data");
  vi.resetModules();
});

const app = () => renderApp({ source: createMockSource({ projects: [], sessions: [] }) });

test("Settings search finds the page, its search narrows the list, an entry opens in place, and Back returns to About", async () => {
  vi.doMock("./data", () => ({ licences: list }));
  const { user } = app();
  act(() => openSettings("general"));
  await user.type(await screen.findByRole("searchbox", { name: "Search settings" }), "licences");
  await user.click(screen.getByRole("button", { name: "Open source licences" }));
  const page = within(await screen.findByRole("dialog", { name: "Open source licences" }));
  const search = await page.findByRole("searchbox", { name: "Search licences" });
  const names = () =>
    page.getAllByRole("button", { expanded: false }).map((row) => row.textContent);
  expect(names()).toEqual([
    "WhalesharkMIT",
    "alpha1.2.3MITDesktop",
    "Beta modelApache-2.0ServerDownloaded on request",
  ]);
  for (const [query, entry] of [
    ["1.2.3", "alpha"],
    ["apache", "Beta"],
    ["desktop mit", "alpha"],
    ["downloaded", "Beta"],
  ] as const) {
    await user.clear(search);
    await user.type(search, query);
    expect(names().slice(1)).toEqual([expect.stringContaining(entry)]);
  }
  await user.click(page.getByRole("button", { name: /Beta model/ }));
  expect(page.getByRole("region", { name: "Licence of Beta model" }).textContent).toBe("Beta text");
  expect(page.getByRole("link", { name: "Source" }).getAttribute("href")).toBe(
    "https://example.com/beta",
  );
  expect(page.getByRole("link", { name: "Licence terms" })).toBeTruthy();
  await user.click(page.getByRole("button", { name: "Back to About" }));
  const about = await screen.findByRole("dialog", { name: "About" });
  const row = about.querySelector<HTMLElement>('[data-setting-name="Open source licences"]')!;
  await waitFor(() =>
    expect(document.activeElement).toBe(within(row).getByRole("button", { name: "Open" })),
  );
});

test("a list that does not load says so and can be tried again", async () => {
  vi.doMock("./data", () => {
    throw new Error("missing");
  });
  const { user } = app();
  act(() => openSettings("licences"));
  expect((await screen.findByRole("alert")).textContent).toBe("The licences could not be loaded.");
  vi.resetModules();
  vi.doMock("./data", () => ({ licences: list }));
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("alpha")).toBeTruthy();
});
