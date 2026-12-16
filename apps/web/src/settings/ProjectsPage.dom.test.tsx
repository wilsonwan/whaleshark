import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { createMockSource, type MockSource } from "../sessions/mock";
import { failed } from "../sessions/project-actions";
import { createWorkspace } from "../machines/workspace";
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
    expect(
      rows.map((row) => within(row as HTMLElement).queryByText(/session/)?.textContent),
    ).toEqual(["1 session", "2 sessions", undefined]);
    expect(within(group).getByRole("button", { name: "Add project…" })).toBeTruthy();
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

  test("keeps Add project available when empty", async () => {
    const { user } = renderApp();
    const dialog = await openProjects(user);
    expect(within(dialog).getByRole("button", { name: "Add project…" })).toBeTruthy();
    const group = within(dialog).getByRole("region", { name: "Projects" });
    expect(within(group).getByText("No projects")).toBeTruthy();
  });
});

describe("a project's menu", () => {
  test("offers its actions and shows which panels are open", async () => {
    const { user } = renderApp({
      source: createMockSource({ projects: [project("a", "Alpha")], sessions: [] }),
    });
    const dialog = await openProjects(user);
    const open = () =>
      user.click(within(dialog).getByRole("button", { name: "Actions for Alpha" }));
    await open();
    const worktrees = await screen.findByRole("menuitemcheckbox", { name: "Worktrees" });
    expect(worktrees.getAttribute("aria-checked")).toBe("false");
    expect(
      screen.getByRole("menuitemcheckbox", { name: /^MCP file in this repository for Alpha on / }),
    ).toBeTruthy();
    await user.click(worktrees);
    expect(await within(dialog).findByRole("group", { name: "Worktrees" })).toBeTruthy();
    await open();
    const shown = await screen.findByRole("menuitemcheckbox", { name: "Worktrees" });
    expect(shown.getAttribute("aria-checked")).toBe("true");
    await user.click(shown);
    expect(within(dialog).queryByRole("group", { name: "Worktrees" })).toBeNull();
    await open();
    await user.click(await screen.findByRole("menuitem", { name: "Word list" }));
    expect(await screen.findByRole("dialog", { name: "Word list" })).toBeTruthy();
  });

  test("Variables shows the project's variables and changes them through the source", async () => {
    const source = createMockSource({
      projects: [{ ...project("a", "Alpha"), env: [{ name: "OPENROUTER_API_KEY", secret: true }] }],
      sessions: [],
    });
    const { user } = renderApp({ source });
    const save = vi.spyOn(source, "setProjectVariables");
    const secret = vi.spyOn(source, "setProjectSecret");
    const dialog = await openProjects(user);
    await user.click(within(dialog).getByRole("button", { name: "Actions for Alpha" }));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: "Variables" }));
    const panel = await within(dialog).findByRole("group", { name: "Variables" });
    expect(within(panel).getByText("OPENROUTER_API_KEY")).toBeTruthy();
    expect(within(panel).getByText("Saved")).toBeTruthy();

    await user.click(within(panel).getByRole("button", { name: "Add variable" }));
    const form = within(panel).getByRole("form", { name: "New variable" });
    await user.type(within(form).getByLabelText("Name"), "API_BASE");
    await user.type(within(form).getByLabelText("Value"), "https://example.test");
    await user.click(within(form).getByRole("button", { name: "Save" }));
    expect(save).toHaveBeenCalledExactlyOnceWith("a", [
      { name: "OPENROUTER_API_KEY", secret: true },
      { name: "API_BASE", value: "https://example.test" },
    ]);
    expect(await within(panel).findByText("https://example.test")).toBeTruthy();

    await user.click(within(panel).getByRole("button", { name: "Remove OPENROUTER_API_KEY" }));
    expect(secret).toHaveBeenCalledExactlyOnceWith("a", "OPENROUTER_API_KEY", null);
    await waitFor(() => expect(within(panel).queryByText("OPENROUTER_API_KEY")).toBeNull());
  });
});

test("a project says that MCP preview is unavailable only when its file is opened", async () => {
  const source = createMockSource({ projects: [project("a", "Alpha")], sessions: [] });
  vi.spyOn(source, "getState").mockReturnValue({ ...source.getState()!, mcp: undefined });
  const { user } = renderApp({ source });
  const dialog = await openProjects(user);
  const note = () => within(dialog).queryByText(/^MCP preview unavailable on /);
  expect(note()).toBeNull();
  for (const shown of [true, false]) {
    await user.click(within(dialog).getByRole("button", { name: "Actions for Alpha" }));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: /^MCP file/ }));
    expect(!!note()).toBe(shown);
  }
});

describe("the machine on a project row", () => {
  test("shows only with several machines", async () => {
    const one = renderApp({
      source: createMockSource({ projects: [project("a", "Alpha")], sessions: [] }),
    });
    const alone = await openProjects(one.user);
    expect(alone.querySelector("[data-project-id]")?.textContent).not.toMatch(/\bOn /);
    one.unmount();
    const several = renderApp({ workspace: createWorkspace({}) });
    const dialog = await openProjects(several.user);
    expect(within(dialog).getAllByText(/On workstation$/).length).toBeGreaterThan(0);
    expect(within(dialog).queryByText(/, Connected/)).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Add project…" })).toBeTruthy();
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

  async function chooseRename(user: ReturnType<typeof renderApp>["user"], row: HTMLElement) {
    await user.click(within(row).getByRole("button", { name: /^Actions for / }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  }

  async function startRename(source: MockSource, name: string) {
    const result = renderApp({ source });
    const dialog = await openProjects(result.user);
    const row = within(dialog).getByText(name).closest<HTMLElement>("[data-project-id]")!;
    await chooseRename(result.user, row);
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
    await user.click(within(dialog).getByRole("button", { name: "Add project…" }));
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
    await chooseRename(first.user, first.row);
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

  test("after Enter, Escape or an unchanged save, focus goes back to the row's menu button", async () => {
    const { source } = setUp();
    const { user, row, field } = await startRename(source, "Alpha");
    await user.clear(field);
    await user.keyboard("Gamma{Enter}");
    const button = () => within(row).getByRole("button", { name: /^Actions for / });
    await waitFor(() => expect(document.activeElement).toBe(button()));
    await chooseRename(user, row);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(button()));
    await chooseRename(user, row);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(document.activeElement).toBe(button()));
  });

  test("when focus moves away, the save leaves it where the user put it", async () => {
    const { source, rename } = setUp();
    const { user, dialog, field } = await startRename(source, "Alpha");
    await user.clear(field);
    await user.type(field, "Gamma");
    await user.tab();
    await waitFor(() => expect(rename).toHaveBeenCalledWith("a", "Gamma"));
    await within(dialog).findByText("Gamma");
    const gamma = within(dialog).getByText("Gamma").closest<HTMLElement>("[data-project-id]")!;
    expect(document.activeElement).toBe(within(gamma).getByRole("combobox", { name: "Trust" }));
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

describe("Project trust", () => {
  const trustOf = (row: HTMLElement) => within(row).getByRole("combobox", { name: "Trust" });
  const rowOf = (dialog: HTMLElement, name: string) =>
    within(dialog).getByText(name).closest<HTMLElement>("[data-project-id]")!;

  function setUp() {
    const source = createMockSource({
      projects: [
        { ...project("a", "Alpha"), trust: "ask" },
        { ...project("b", "Beta"), trust: "trusted" },
        { ...project("c", "Gamma"), trust: "untrusted" },
        { ...project("d", "Delta"), trust: null },
      ],
      sessions: [],
    });
    const real = source.setProjectTrust.bind(source);
    return { source, real, setTrust: vi.spyOn(source, "setProjectTrust") };
  }

  test("each project's Select, labelled Trust and described by its name, shows its trust", async () => {
    const { source } = setUp();
    const { user } = renderApp({ source });
    const dialog = await openProjects(user);
    expect(trustOf(rowOf(dialog, "Alpha")).textContent).toBe("Ask first");
    expect(trustOf(rowOf(dialog, "Beta")).textContent).toBe("Trusted");
    expect(trustOf(rowOf(dialog, "Gamma")).textContent).toBe("Not trusted");
    const alpha = trustOf(rowOf(dialog, "Alpha"));
    expect(document.getElementById(alpha.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Alpha",
    );
  });

  test("a project whose trust is unknown has no Select", async () => {
    const { source } = setUp();
    const { user } = renderApp({ source });
    const dialog = await openProjects(user);
    expect(within(rowOf(dialog, "Delta")).queryByRole("combobox")).toBeNull();
  });

  test("says under the list, inside its section, what trust means", async () => {
    const { source } = setUp();
    const { user } = renderApp({ source });
    const dialog = await openProjects(user);
    const group = within(dialog).getByRole("region", { name: "Projects" });
    expect(
      within(group).getByText(
        "A trusted project's own agent settings, hooks and MCP servers run when an agent starts there.",
      ),
    ).toBeTruthy();
  });

  test("choosing a trust calls the action, disables the Select while it runs, and shows the trust the source reports", async () => {
    const { source, real, setTrust } = setUp();
    let release = () => {};
    setTrust.mockImplementation(
      (id, trust) =>
        new Promise((resolve) => {
          release = () => void real(id, trust).then(resolve);
        }),
    );
    const { user } = renderApp({ source });
    const dialog = await openProjects(user);
    const select = trustOf(rowOf(dialog, "Alpha"));
    await user.click(select);
    await user.click(await screen.findByRole("option", { name: "Trusted" }));
    expect(setTrust).toHaveBeenCalledWith("a", "trusted");
    expect(select.hasAttribute("disabled")).toBe(true);
    expect(select.getAttribute("aria-busy")).toBe("true");
    expect(select.textContent).toBe("Ask first");
    await act(async () => release());
    await waitFor(() => expect(select.textContent).toBe("Trusted"));
    expect(select.hasAttribute("disabled")).toBe(false);
  });

  test("a failure shows below the row, announced, and keeps the trust", async () => {
    const { source, setTrust } = setUp();
    setTrust.mockResolvedValue(failed("No project has that id."));
    const { user } = renderApp({ source });
    const dialog = await openProjects(user);
    const row = rowOf(dialog, "Alpha");
    await user.click(trustOf(row));
    await user.click(await screen.findByRole("option", { name: "Not trusted" }));
    expect((await within(row).findByRole("alert")).textContent).toBe("No project has that id.");
    expect(trustOf(row).textContent).toBe("Ask first");
    expect(trustOf(row).hasAttribute("disabled")).toBe(false);
  });
});
