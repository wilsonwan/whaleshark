import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { openSettings } from "../shell";
import { createMockSource, folder, renderApp } from "../test/app";

const tree = () => ({
  home: "/home/u",
  root: folder({ home: folder({ u: folder({ work: folder() }) }) }),
});

test("the folder for new projects can be changed and put back", async () => {
  const source = createMockSource({ projects: [], sessions: [], folders: tree() });
  const { user } = renderApp({ source });
  act(() => openSettings("projects"));
  const page = within(await screen.findByRole("dialog", { name: "Projects" }));
  const says = (path: string) => page.findByText(`New folders and clones go into ${path}`);
  expect(await says("~/projects")).toBeTruthy();
  expect(page.queryByRole("button", { name: "Use default" })).toBeNull();
  await user.click(page.getByRole("button", { name: "Change…" }));
  const browser = within(await screen.findByRole("dialog", { name: "Folder for new projects" }));
  fireEvent.doubleClick(await browser.findByRole("option", { name: "work" }));
  await browser.findByRole("listbox", { name: /^Folders in \/home\/u\/work/ });
  await user.click(browser.getByRole("button", { name: "Use this folder" }));
  await waitFor(() => expect(source.getState()!.settings?.projectsFolder).toBe("/home/u/work"));
  await user.click(await page.findByRole("button", { name: "Use default" }));
  await waitFor(() => expect(source.getState()!.settings?.projectsFolder).toBeNull());
});

test("a server that does not know the setting shows no row", async () => {
  const { projectsFolder: _, ...settings } = createMockSource({
    projects: [],
    sessions: [],
  }).getState()!.settings!;
  renderApp({ source: createMockSource({ projects: [], sessions: [], settings }) });
  act(() => openSettings("projects"));
  await screen.findByRole("dialog", { name: "Projects" });
  expect(screen.queryByText(/^New folders and clones go into/)).toBeNull();
});
