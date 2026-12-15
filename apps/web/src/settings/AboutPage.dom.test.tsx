import { act, screen, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import { openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";

test.each([true, false])("About explains the sandbox only when off (%s)", async (sandboxOff) => {
  renderApp({
    source: createMockSource({ projects: [], sessions: [] }),
    desktop: { app: { version: "1.0.0" }, sandboxOff },
  });
  act(() => openSettings("about"));
  const dialog = await screen.findByRole("dialog", { name: "About" });
  const titles = within(dialog)
    .getAllByRole("heading", { level: 3 })
    .map((heading) => heading.textContent);
  expect(titles).toEqual(["Whaleshark", "Updates"]);
  expect(within(dialog).getByText("App version")).toBeTruthy();
  const line = within(dialog).queryByText(/sandbox/i);
  if (sandboxOff)
    expect(line?.textContent).toBe(
      "Chromium’s sandbox is off because this system blocks user namespaces.",
    );
  else expect(line).toBeNull();
});

test("About in a plain browser has only Updates", async () => {
  renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
  act(() => openSettings("about"));
  const dialog = await screen.findByRole("dialog", { name: "About" });
  const titles = within(dialog)
    .getAllByRole("heading", { level: 3 })
    .map((heading) => heading.textContent);
  expect(titles).toEqual(["Updates"]);
});
