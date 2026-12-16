import { act, screen, waitFor, within } from "@testing-library/react";
import type { ProjectRemoval } from "@whaleshark/protocol";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import { ok } from "../sessions/project-actions";
import { setSidebarGrouping } from "../sessions/sidebar-grouping";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";
import { countsChangedText } from "./RemoveProjectDialog";

const removal: ProjectRemoval = {
  sessions: 3,
  running: 1,
  terminals: 2,
  automations: 1,
  variables: 1,
  worktrees: 1,
  kept: { count: 1, listed: [{ folder: "/code/alpha-worktrees/fix", branch: "fix" }] },
};

function start() {
  const source = createMockSource({
    projects: [project("a", "Alpha", "/code/alpha"), project("b", "Beta", "/code/beta")],
    sessions: [
      session("1", { project: "a", title: "Alpha work" }),
      session("2", { project: "b", title: "Beta work" }),
    ],
  });
  const counts = vi.spyOn(source, "projectRemoval").mockResolvedValue(ok(removal));
  const remove = vi.spyOn(source, "removeProject");
  return { counts, remove, ...renderApp({ source }) };
}

async function openProjects(user: ReturnType<typeof renderApp>["user"]) {
  await user.keyboard("{Control>}k{/Control}");
  const palette = await screen.findByRole("dialog", { name: "Command palette" });
  await waitFor(() => expect(document.activeElement).toBe(within(palette).getByRole("combobox")));
  await user.keyboard("open projects{Enter}");
  return screen.findByRole("dialog", { name: "Projects" });
}

async function openFromSettings(user: ReturnType<typeof renderApp>["user"]) {
  const projects = await openProjects(user);
  await user.click(within(projects).getByRole("button", { name: "Actions for Alpha" }));
  await user.click(await screen.findByRole("menuitem", { name: "Remove project…" }));
  return screen.findByRole("dialog", { name: 'Remove "Alpha"?' });
}

afterEach(() => act(() => setSidebarGrouping("none")));

describe("removing a project", () => {
  test("the dialog says the folder is kept, lists what will go, and the worktrees kept", async () => {
    const { user } = start();
    const dialog = await openFromSettings(user);
    expect(within(dialog).getByText(/The project folder on disk is not changed/).textContent).toBe(
      "The project folder on disk is not changed: /code/alpha",
    );
    const list = await within(dialog).findByRole("list", {
      name: "What the removal stops and deletes",
    });
    expect([...list.querySelectorAll("li")].map((item) => item.textContent)).toEqual([
      "3 sessions will be deleted, archived ones included",
      "1 running agent will be stopped",
      "2 open terminals will be closed",
      "1 automation will be removed",
      "1 saved variable will be deleted",
      "1 worktree will be removed",
    ]);
    expect(
      within(dialog).getByText("1 worktree will be kept on disk because it has unsaved work:"),
    ).toBeTruthy();
    expect(within(dialog).getByText("/code/alpha-worktrees/fix")).toBeTruthy();
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  test("Remove project checks the counts again, removes it, and every list drops it", async () => {
    const { user, counts, remove } = start();
    const dialog = await openFromSettings(user);
    await within(dialog).findByRole("list", { name: "What the removal stops and deletes" });
    await user.click(within(dialog).getByRole("button", { name: "Remove project" }));
    await waitFor(() => expect(remove).toHaveBeenCalledExactlyOnceWith("a"));
    expect(counts).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: 'Remove "Alpha"?' })).toBeNull(),
    );
    const projects = screen.getByRole("dialog", { name: "Projects" });
    expect(within(projects).queryByText("Alpha")).toBeNull();
    expect(within(projects).getByText("Beta")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Alpha work/ })).toBeNull();
  });

  test("counts that changed since they were shown are shown again and nothing is removed", async () => {
    const { user, counts, remove } = start();
    const dialog = await openFromSettings(user);
    await within(dialog).findByRole("list", { name: "What the removal stops and deletes" });
    counts.mockResolvedValue(ok({ ...removal, running: 2 }));
    await user.click(within(dialog).getByRole("button", { name: "Remove project" }));
    expect(await within(dialog).findByText(countsChangedText)).toBeTruthy();
    expect(within(dialog).getByText("2 running agents will be stopped")).toBeTruthy();
    expect(remove).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Remove project" }));
    await waitFor(() => expect(remove).toHaveBeenCalledExactlyOnceWith("a"));
  });

  test("Cancel closes it and removes nothing", async () => {
    const { user, remove } = start();
    const dialog = await openFromSettings(user);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: 'Remove "Alpha"?' })).toBeNull(),
    );
    expect(remove).not.toHaveBeenCalled();
  });

  test("the sidebar's project heading offers it when sessions are grouped by project", async () => {
    const { user } = start();
    act(() => setSidebarGrouping("project"));
    await user.click(await screen.findByRole("button", { name: "Actions for Alpha" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove project…" }));
    expect(await screen.findByRole("dialog", { name: 'Remove "Alpha"?' })).toBeTruthy();
  });

  test("a session open in the removed project closes with a notice", async () => {
    const { user, source } = start();
    await user.click(await screen.findByRole("button", { name: /^Alpha work/ }));
    await act(() => source.removeProject("a"));
    expect(await screen.findByText("The project Alpha was removed")).toBeTruthy();
  });
});
