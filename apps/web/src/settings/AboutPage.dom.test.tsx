import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import { currentView, getHistory } from "../history/history";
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
  expect(titles).toEqual(["Whaleshark", "Updates", "Help"]);
  expect(within(dialog).getByText("App version")).toBeTruthy();
  const line = within(dialog).queryByText(/sandbox/i);
  if (sandboxOff)
    expect(line?.textContent).toBe(
      "Chromium’s sandbox is off because this system blocks user namespaces.",
    );
  else expect(line).toBeNull();
});

test("About in a plain browser has Updates and a way to copy details, but no logs folder", async () => {
  renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
  act(() => openSettings("about"));
  const dialog = await screen.findByRole("dialog", { name: "About" });
  const titles = within(dialog)
    .getAllByRole("heading", { level: 3 })
    .map((heading) => heading.textContent);
  expect(titles).toEqual(["Updates", "Help"]);
  expect(within(dialog).queryByText("Open logs folder")).toBeNull();
  expect(within(dialog).getByText("Copy details for a bug report")).toBeTruthy();
});

test("About opens the logs folder and says why it could not", async () => {
  const open = vi.fn().mockResolvedValueOnce("").mockResolvedValueOnce("No such folder");
  const { user } = renderApp({
    source: createMockSource({ projects: [], sessions: [] }),
    desktop: { app: { version: "1.0.0" }, logs: { open } },
  });
  act(() => openSettings("about"));
  const dialog = within(await screen.findByRole("dialog", { name: "About" }));
  const row = within(
    dialog.getByText("Open logs folder").closest("[data-setting-name]") as HTMLElement,
  );
  await user.click(row.getByRole("button", { name: "Open" }));
  expect(open).toHaveBeenCalledOnce();
  expect(dialog.queryByRole("alert")).toBeNull();
  await user.click(row.getByRole("button", { name: "Open" }));
  expect((await dialog.findByRole("alert")).textContent).toBe("No such folder");
});

test("About copies the app, system and connection details", async () => {
  const { user } = renderApp({
    source: createMockSource({ projects: [], sessions: [] }),
    desktop: { app: { version: "1.2.3" } },
  });
  act(() => openSettings("about"));
  const dialog = within(await screen.findByRole("dialog", { name: "About" }));
  await user.click(dialog.getByRole("button", { name: "Copy" }));
  expect(await dialog.findByText("Copied")).toBeTruthy();
  const text = await navigator.clipboard.readText();
  expect(text.split("\n").slice(0, 1)).toEqual(["App: 1.2.3"]);
  expect(text).toContain("System: ");
  expect(text).toContain("Connections: 1\n- connection 1: sample data");
});

test("About opens Getting started", async () => {
  const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
  act(() => openSettings("about"));
  const dialog = await screen.findByRole("dialog", { name: "About" });
  const row = within(dialog).getByText("Getting started").closest("[data-setting-name]")!;
  await user.click(within(row as HTMLElement).getByRole("button", { name: "Open" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "About" })).toBeNull());
  expect(currentView(getHistory())).toMatchObject({ kind: "start" });
});
