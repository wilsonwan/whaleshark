import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { createMockSource, type MockSource } from "../sessions/mock";
import { failed } from "../sessions/project-actions";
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
    const rows = [...group.querySelectorAll("[data-project-id]")];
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
    expect(rows.map((row) => within(row as HTMLElement).getByText(/session/).textContent)).toEqual([
      "1 session",
      "2 sessions",
      "No sessions",
    ]);
    const add = within(dialog).getByRole("button", { name: "Add project" });
    expect(add.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("a long name is cut with an ellipsis", async () => {
    const long = "n".repeat(100);
    const { user } = renderApp({
      source: createMockSource({ projects: [project("a", long)], sessions: [] }),
    });
    const dialog = await openProjects(user);
    expect(within(dialog).getByText(long).classList).toContain("truncate");
  });

  test("a project the source adds appears", async () => {
    const source = createMockSource({ projects: [project("a", "Alpha")], sessions: [] });
    const { user } = renderApp({ source });
    const dialog = await openProjects(user);
    act(() => source.put({ projects: [project("b", "Beta", "/code/beta")] }));
    expect(await within(dialog).findByText("Beta")).toBeTruthy();
    expect(within(dialog).getByText("/code/beta")).toBeTruthy();
  });

  test("shows No projects when there are none", async () => {
    const { user } = renderApp();
    const dialog = await openProjects(user);
    expect(within(dialog).getByText("No projects")).toBeTruthy();
    expect(within(dialog).queryByRole("region", { name: "Projects" })).toBeNull();
  });
});

describe("renaming a project", () => {
  function setUp() {
    const source = createMockSource({
      projects: [project("a", "Alpha"), project("b", "Beta")],
      sessions: [],
    });
    const rename = vi.spyOn(source, "renameProject");
    return { source, rename };
  }

  async function startRename(source: MockSource, name: string) {
    const result = renderApp({ source });
    const dialog = await openProjects(result.user);
    const row = within(dialog).getByText(name).closest<HTMLElement>("[data-project-id]")!;
    await result.user.click(within(row).getByRole("button", { name: "Rename" }));
    const field = within(row).getByRole<HTMLInputElement>("textbox", { name: "Project name" });
    return { ...result, dialog, row, field };
  }

  test("Rename turns the name into a field holding it, all selected, and Enter saves", async () => {
    const { source, rename } = setUp();
    const { user, dialog, field } = await startRename(source, "Alpha");
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("Alpha");
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 5]);
    await user.keyboard("  Gamma  {Enter}");
    expect(rename).toHaveBeenCalledWith("a", "Gamma");
    expect(await within(dialog).findByText("Gamma")).toBeTruthy();
    expect(within(dialog).queryByRole("textbox", { name: "Project name" })).toBeNull();
    expect(source.getState()!.projects.find((entry) => entry.id === "a")?.name).toBe("Gamma");
  });

  test("moving focus away saves", async () => {
    const { source, rename } = setUp();
    const { user, dialog, field } = await startRename(source, "Beta");
    await user.clear(field);
    await user.type(field, "Delta");
    await user.click(within(dialog).getByRole("button", { name: "Add project" }));
    await waitFor(() => expect(rename).toHaveBeenCalledWith("b", "Delta"));
    expect(await within(dialog).findByText("Delta")).toBeTruthy();
  });

  test("Escape cancels, and leaves the settings window open", async () => {
    const { source, rename } = setUp();
    const { user, dialog, field } = await startRename(source, "Alpha");
    await user.type(field, "zzz");
    await user.keyboard("{Escape}");
    expect(within(dialog).queryByRole("textbox", { name: "Project name" })).toBeNull();
    expect(within(dialog).getByText("Alpha")).toBeTruthy();
    expect(rename).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Projects" })).toBe(dialog);
  });

  test("empty or unchanged text changes nothing and calls no action", async () => {
    const { source, rename } = setUp();
    const first = await startRename(source, "Alpha");
    await first.user.clear(first.field);
    await first.user.keyboard("   {Enter}");
    expect(within(first.dialog).getByText("Alpha")).toBeTruthy();
    await first.user.click(within(first.row).getByRole("button", { name: "Rename" }));
    const field = within(first.row).getByRole<HTMLInputElement>("textbox", {
      name: "Project name",
    });
    await first.user.clear(field);
    await first.user.keyboard(" Alpha {Enter}");
    expect(within(first.dialog).queryByRole("textbox", { name: "Project name" })).toBeNull();
    expect(rename).not.toHaveBeenCalled();
  });

  test("a failure keeps the field open with its message below it", async () => {
    const { source } = setUp();
    vi.spyOn(source, "renameProject").mockResolvedValue(
      failed("The app is not connected to the server, so it cannot do this now"),
    );
    const { user, row, field } = await startRename(source, "Alpha");
    await user.clear(field);
    await user.keyboard("Omega{Enter}");
    const alert = await within(row).findByRole("alert");
    expect(alert.textContent).toBe(
      "The app is not connected to the server, so it cannot do this now",
    );
    expect(within(row).getByRole("textbox", { name: "Project name" })).toBe(field);
    expect(field.getAttribute("aria-describedby")).toBe(alert.id);
    expect(within(row).getByText("/code/a")).toBeTruthy();
  });

  test("after Enter, Escape or an unchanged save, focus goes back to the row's Rename button", async () => {
    const { source } = setUp();
    const { user, row, field } = await startRename(source, "Alpha");
    await user.clear(field);
    await user.keyboard("Gamma{Enter}");
    const button = () => within(row).getByRole("button", { name: "Rename" });
    await waitFor(() => expect(document.activeElement).toBe(button()));
    await user.click(button());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(button()));
    await user.click(button());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(document.activeElement).toBe(button()));
  });

  test("when focus moves away, the save leaves it where the user put it", async () => {
    const { source, rename } = setUp();
    const { user, dialog, field } = await startRename(source, "Alpha");
    await user.clear(field);
    await user.type(field, "Gamma");
    await user.tab();
    const beta = within(dialog).getByText("Beta").closest<HTMLElement>("[data-project-id]")!;
    const next = within(beta).getByRole("button", { name: "Rename" });
    await waitFor(() => expect(rename).toHaveBeenCalledWith("a", "Gamma"));
    await within(dialog).findByText("Gamma");
    expect(document.activeElement).toBe(next);
  });

  test("a failure wraps long unbroken text", async () => {
    const { source } = setUp();
    const long = "y".repeat(255);
    vi.spyOn(source, "renameProject").mockResolvedValue(failed(long));
    const { user, row, field } = await startRename(source, "Alpha");
    await user.clear(field);
    await user.keyboard("Omega{Enter}");
    const alert = await within(row).findByRole("alert");
    await waitFor(() => expect(alert.textContent).toBe(long));
    expect(alert.className).toContain("[overflow-wrap:anywhere]");
  });
});
