import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";

async function openProjects(user: ReturnType<typeof renderApp>["user"]) {
  await user.keyboard("{Control>}k{/Control}");
  const palette = await screen.findByRole("dialog", { name: "Command palette" });
  await waitFor(() => expect(document.activeElement).toBe(within(palette).getByRole("combobox")));
  await user.keyboard("open projects{Enter}");
  return screen.findByRole("dialog", { name: "Projects" });
}

describe("Projects page", () => {
  test("Open projects opens it, first in Workspace", async () => {
    const { user } = renderApp();
    await openProjects(user);
    const pages = screen.getByRole("navigation", { name: "Settings pages" });
    const projects = within(pages).getByRole("button", { name: "Projects" });
    expect(projects.getAttribute("aria-current")).toBe("page");
    const workspace = within(pages).getByRole("heading", { name: "Workspace" });
    expect(workspace.parentElement?.querySelector("button")).toBe(projects);
  });

  test("lists the projects by name with their folders and sessions not archived", async () => {
    const source = createMockSource({
      projects: [
        project("z", "zebra", "/code/zebra"),
        project("a", "Alpha", "/code/alpha"),
        project("b", "beta", "/code/beta"),
      ],
      sessions: [
        session("1", { project: "a" }),
        session("2", { project: "b" }),
        session("3", { project: "b" }),
        session("4", { project: "b", archivedAt: 1 }),
        session("5", { project: "z", archivedAt: 1 }),
      ],
    });
    const { user } = renderApp({ source });
    const dialog = await openProjects(user);
    const group = within(dialog).getByRole("region", { name: "Projects" });
    const rows = [...group.querySelectorAll(":scope > div > div")];
    expect(rows.map((row) => row.querySelector(".font-medium")?.textContent)).toEqual([
      "Alpha",
      "beta",
      "zebra",
    ]);
    expect(rows.map((row) => row.querySelector(".font-code")?.textContent)).toEqual([
      "/code/alpha",
      "/code/beta",
      "/code/zebra",
    ]);
    expect(rows.map((row) => row.lastElementChild?.textContent)).toEqual([
      "1 session",
      "2 sessions",
      "No sessions",
    ]);
  });

  test("shows No projects when there are none", async () => {
    const { user } = renderApp();
    const dialog = await openProjects(user);
    expect(within(dialog).getByText("No projects")).toBeTruthy();
    expect(within(dialog).queryByRole("region", { name: "Projects" })).toBeNull();
  });
});
