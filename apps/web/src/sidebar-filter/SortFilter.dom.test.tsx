import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import { renderApp } from "../test/app";
import { day, needing, project, session, sourceOf } from "../test/sessions";

const list = () => screen.getByRole("list", { name: "Sessions" });
const headings = () =>
  within(list())
    .getAllByRole("heading")
    .map((heading) => heading.textContent);
const rows = () =>
  [...list().querySelectorAll<HTMLElement>("[data-row-id]")].map((row) => row.dataset.rowId);
const notice = () => screen.queryByRole("group", { name: "Sessions shown" });
const filter = () => screen.getByRole("button", { name: "Sort and filter" });

async function openWindow() {
  const { user } = renderApp({
    source: sourceOf(
      [project("p1", "harbor"), project("p2", "lantern")],
      [
        session("read", { title: "Write notes" }),
        session("new", { title: "Fix the lamp", project: "p2", unread: true }),
        session("working", { title: "Paint the wall", state: "working" }),
        session("quiet", { title: "Old work", lastActivity: Date.now() - 2 * day }),
        needing("asks", "approval", Date.now(), { title: "Move the boat" }),
      ],
    ),
  });
  await user.click(filter());
  const window = within(await screen.findByRole("dialog", { name: "Sort and filter" }));
  const press = (group: string, name: string) =>
    user.click(within(window.getByRole("group", { name: group })).getByRole("button", { name }));
  return { user, window, press };
}

test("a shared filter name takes the earliest pin of the folders kept apart", async () => {
  const folders = ["Zulu", "Alpha", "Zulu", "Beta"].map((name, i) => ({
    ...project("p" + i, name),
    sharedKey: "folder:" + name,
    apart: true as const,
  }));
  writeSavedSetting("sidebar.pinnedFolders", ["project:p0", "project:p3", "project:p2"]);
  const { user } = renderApp({
    source: sourceOf(
      folders,
      folders.map(({ id }) => session(id, { project: id })),
    ),
  });
  await user.click(filter());
  const group = within(await screen.findByRole("group", { name: "Folders" }));
  expect(group.getAllByRole("button").map((button) => button.textContent)).toEqual([
    "Zulu",
    "Beta",
    "Alpha",
  ]);
});

test("the window arranges the list, and keeps each choice as a setting", async () => {
  const { user, window, press } = await openWindow();
  expect(headings()).toEqual(["Needs you", "Recent"]);
  await press("Group by", "State");
  expect(headings()).toEqual(["Needs you", "Working", "New", "Recent"]);
  const first = window.getByRole("switch", { name: "Needs you first" });
  expect(first.getAttribute("aria-checked")).toBe("true");
  expect(first.hasAttribute("data-disabled")).toBe(true);
  await press("Group by", "Nothing");
  await user.click(first);
  expect(headings()).toEqual(["Recent"]);
  expect(rows()).toHaveLength(4);
  await press("Fold away when quiet for", "Never");
  await press("Sort by", "Name");
  expect(rows()).toEqual(["new", "asks", "quiet", "working", "read"]);
  expect({
    grouping: readSavedSetting("sidebar.grouping"),
    sort: readSavedSetting("sidebar.sort"),
    foldAfter: readSavedSetting("sidebar.foldAfter"),
    first: readSavedSetting("sidebar.needsYouFirst"),
  }).toEqual({ grouping: "none", sort: "name", foldAfter: "never", first: false });
});

test("a limit is said above the list and on the button, is not kept, and ends from the line", async () => {
  const { user, press } = await openWindow();
  const every = ["asks", "new", "working", "read"];
  expect(new Set(rows())).toEqual(new Set(every));
  expect(notice()).toBeNull();
  const kept = localStorage.length;
  await press("Folders", "lantern");
  await user.click(screen.getByRole("switch", { name: "Unread and waiting" }));
  expect(notice()!.textContent).toContain("Only lantern, unread and waiting");
  expect(rows()).toEqual(["asks", "new"]);
  expect(filter().getAttribute("aria-description")).toBe("Some sessions are hidden");
  expect(localStorage.length).toBe(kept);
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Show all" }));
  await waitFor(() => expect(notice()).toBeNull());
  expect(new Set(rows())).toEqual(new Set(every));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Search" }));
});

test("a chosen agent keeps its choice under a new name, and one without sessions can be taken back", async () => {
  const source = sourceOf(
    [project("p1", "harbor")],
    [
      session("one", { agent: "sample-ready", title: "One" }),
      session("two", { agent: "sample-careful", title: "Two" }),
    ],
  );
  const { user } = renderApp({ source });
  await user.click(filter());
  const agents = within(await screen.findByRole("group", { name: "Agents" }));
  await user.click(agents.getByRole("button", { name: "Sample agent" }));
  expect(rows()).toEqual(["one"]);
  await act(() =>
    source.updateSettings({ agentDetails: { "sample-ready": { name: "Night shift" } } }),
  );
  expect(rows()).toEqual(["one"]);
  expect(notice()!.textContent).toContain("Only Night shift");
  const chosen = agents.getByRole("button", { name: "Night shift" });
  expect(chosen.getAttribute("aria-pressed")).toBe("true");
  await act(() => source.archive("one"));
  await waitFor(() => expect(screen.getByText("No session matches.")).toBeTruthy());
  await user.click(agents.getByRole("button", { name: "Night shift" }));
  expect(rows()).toEqual(["two"]);
});
