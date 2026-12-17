import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { createMockSource, type MockSource } from "../sessions/mock";
import { failed } from "../sessions/project-actions";
import { createWorkspace } from "../machines/workspace";
import { openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";

type User = ReturnType<typeof renderApp>["user"];

async function openProjects(user: User) {
  await user.keyboard("{Control>}k{/Control}");
  const palette = await screen.findByRole("dialog", { name: "Command palette" });
  await waitFor(() => expect(document.activeElement).toBe(within(palette).getByRole("combobox")));
  await user.keyboard("open projects{Enter}");
  return screen.findByRole("dialog", { name: "Projects" });
}

async function showProjects() {
  act(() => openSettings("projects"));
  return screen.findByRole("dialog", { name: "Projects" });
}

const rowOf = (dialog: HTMLElement, name: string) =>
  within(dialog).getByText(name).closest<HTMLElement>("[data-project-id]")!;
const defaultTrust = (group: HTMLElement) =>
  within(group).getByRole("combobox", { name: "Default project trust" });

describe("Projects page", () => {
  test("Open projects opens it first in Workspace, listing projects by name with folders, sessions and the default trust", async () => {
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
      settings: { defaultPermissionMode: "accept-edits", defaultProjectTrust: "trusted" },
    });
    const update = vi.spyOn(source, "updateSettings");
    const { user } = renderApp({ source });
    const dialog = await openProjects(user);
    const pages = screen.getByRole("navigation", { name: "Settings pages" });
    const projects = within(pages).getByRole("button", { name: "Projects" });
    expect(projects.getAttribute("aria-current")).toBe("page");
    const workspace = within(pages).getByRole("heading", { name: "Workspace" });
    expect(workspace.parentElement?.querySelector("button")).toBe(projects);

    const group = within(dialog).getByRole("region", { name: "Projects" });
    const names = ["Alpha", "beta", "zebra"];
    const rows = [...group.querySelectorAll<HTMLElement>("[data-project-id]")];
    expect(rows.map((row) => names.find((name) => within(row).queryByText(name)))).toEqual(names);
    expect(rows.map((row) => within(row).queryByText(/^\/code\//)?.textContent)).toEqual([
      "/code/alpha",
      "/code/beta",
      "/code/zebra",
    ]);
    expect(rows.map((row) => within(row).queryByText(/session/)?.textContent)).toEqual([
      "1 session",
      "2 sessions",
      undefined,
    ]);
    expect(rows[0]!.textContent).not.toMatch(/\bOn /);
    expect(within(group).getByRole("button", { name: "Add project…" })).toBeTruthy();
    expect(
      within(group).getByText(
        "A trusted project's own agent settings, hooks and MCP servers run when an agent starts there.",
      ),
    ).toBeTruthy();
    act(() => source.put({ projects: [project("c", "Gamma", "/code/gamma")] }));
    expect(await within(dialog).findByText("Gamma")).toBeTruthy();
    expect(within(dialog).getByText("/code/gamma")).toBeTruthy();

    const fresh = within(dialog).getByRole("region", { name: "New projects" });
    expect(within(fresh).getByText("What a newly added project starts with.")).toBeTruthy();
    expect(dialog.textContent).toContain("Applies to this server");
    expect(defaultTrust(fresh).textContent).toBe("Trusted");
    await user.click(defaultTrust(fresh));
    await screen.findByRole("listbox");
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Ask first",
      "Trusted",
      "Not trusted",
    ]);
    await user.click(screen.getByRole("option", { name: "Not trusted" }));
    expect(update).toHaveBeenLastCalledWith({ defaultProjectTrust: "untrusted" });
    await waitFor(() => expect(defaultTrust(fresh).textContent).toBe("Not trusted"));
  });

  test("with no projects it keeps Add project, and a refused default trust shows below its row", async () => {
    const source = createMockSource({ projects: [], sessions: [] });
    vi.spyOn(source, "updateSettings").mockResolvedValue(failed("The server refused."));
    const { user } = renderApp({ source });
    const dialog = await showProjects();
    const group = within(dialog).getByRole("region", { name: "Projects" });
    expect(within(group).getByText("No projects")).toBeTruthy();
    expect(within(group).getByRole("button", { name: "Add project…" })).toBeTruthy();
    const fresh = within(dialog).getByRole("region", { name: "New projects" });
    await user.click(defaultTrust(fresh));
    await user.click(await screen.findByRole("option", { name: "Trusted" }));
    expect((await within(fresh).findByRole("alert")).textContent).toBe("The server refused.");
    expect(defaultTrust(fresh).textContent).toBe("Ask first");
    expect(defaultTrust(fresh).hasAttribute("disabled")).toBe(false);
  });

  test("with several machines each row names its machine", async () => {
    renderApp({ workspace: createWorkspace({}) });
    const dialog = await showProjects();
    expect(within(dialog).getAllByText(/On workstation$/).length).toBeGreaterThan(0);
    expect(within(dialog).queryByText(/, Connected/)).toBeNull();
  });
});

describe("a project's menu", () => {
  test("toggles panels, opens the word list, and Variables changes the project's variables through the source", async () => {
    const source = createMockSource({
      projects: [{ ...project("a", "Alpha"), env: [{ name: "OPENROUTER_API_KEY", secret: true }] }],
      sessions: [],
    });
    const { user } = renderApp({ source });
    const save = vi.spyOn(source, "setProjectVariables");
    const secret = vi.spyOn(source, "setProjectSecret");
    const dialog = await showProjects();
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

    await open();
    await user.click(await screen.findByRole("menuitem", { name: "Word list" }));
    expect(await screen.findByRole("dialog", { name: "Word list" })).toBeTruthy();
  });

  test("says that MCP preview is unavailable only while its file is open", async () => {
    const source = createMockSource({ projects: [project("a", "Alpha")], sessions: [] });
    vi.spyOn(source, "getState").mockReturnValue({ ...source.getState()!, mcp: undefined });
    const { user } = renderApp({ source });
    const dialog = await showProjects();
    const note = () => within(dialog).queryByText(/^MCP preview unavailable on /);
    expect(note()).toBeNull();
    for (const shown of [true, false]) {
      await user.click(within(dialog).getByRole("button", { name: "Actions for Alpha" }));
      await user.click(await screen.findByRole("menuitemcheckbox", { name: /^MCP file/ }));
      expect(!!note()).toBe(shown);
    }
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

  async function chooseRename(user: User, row: HTMLElement) {
    await user.click(within(row).getByRole("button", { name: /^Actions for / }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    return within(row).getByRole<HTMLInputElement>("textbox", { name: "Project name" });
  }

  async function startRename(source: MockSource, name: string) {
    const result = renderApp({ source });
    const dialog = await showProjects();
    const row = rowOf(dialog, name);
    const field = await chooseRename(result.user, row);
    return { ...result, dialog, row, field };
  }

  test("Enter saves a trimmed name, Escape, empty or unchanged text save nothing, and focus returns to the row's menu", async () => {
    const { source, rename } = setUp();
    const { user, dialog, row, field } = await startRename(source, "Alpha");
    const menu = () => within(row).getByRole("button", { name: /^Actions for / });
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("Alpha");
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 5]);

    await user.type(field, "zzz");
    await user.keyboard("{Escape}");
    expect(within(dialog).queryByRole("textbox", { name: "Project name" })).toBeNull();
    expect(within(dialog).getByText("Alpha")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Projects" })).toBe(dialog);
    await waitFor(() => expect(document.activeElement).toBe(menu()));

    await user.clear(await chooseRename(user, row));
    await user.keyboard("   {Enter}");
    expect(within(dialog).getByText("Alpha")).toBeTruthy();
    await user.clear(await chooseRename(user, row));
    await user.keyboard(" Alpha {Enter}");
    expect(within(dialog).queryByRole("textbox", { name: "Project name" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(menu()));
    expect(rename).not.toHaveBeenCalled();

    await chooseRename(user, row);
    await user.keyboard("  Gamma  {Enter}");
    expect(rename).toHaveBeenCalledExactlyOnceWith("a", "Gamma");
    expect(await within(dialog).findByText("Gamma")).toBeTruthy();
    expect(within(dialog).queryByRole("textbox", { name: "Project name" })).toBeNull();
    expect(source.getState()!.projects.find((entry) => entry.id === "a")?.name).toBe("Gamma");
    await waitFor(() => expect(document.activeElement).toBe(menu()));
  });

  test("moving focus away saves and leaves the focus where the user put it", async () => {
    const { source, rename } = setUp();
    const { user, dialog, field } = await startRename(source, "Beta");
    await user.clear(field);
    await user.type(field, "Delta");
    await user.tab();
    await waitFor(() => expect(rename).toHaveBeenCalledWith("b", "Delta"));
    await within(dialog).findByText("Delta");
    expect(document.activeElement).toBe(
      within(rowOf(dialog, "Delta")).getByRole("combobox", { name: "Trust" }),
    );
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
});

describe("Project trust", () => {
  const trustOf = (row: HTMLElement) => within(row).getByRole("combobox", { name: "Trust" });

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

  test("each project's Trust shows its trust, and a choice disables it until the source reports the new trust", async () => {
    const { source, real, setTrust } = setUp();
    let release = () => {};
    setTrust.mockImplementation(
      (id, trust) =>
        new Promise((resolve) => {
          release = () => void real(id, trust).then(resolve);
        }),
    );
    const { user } = renderApp({ source });
    const dialog = await showProjects();
    expect(trustOf(rowOf(dialog, "Alpha")).textContent).toBe("Ask first");
    expect(trustOf(rowOf(dialog, "Beta")).textContent).toBe("Trusted");
    expect(trustOf(rowOf(dialog, "Gamma")).textContent).toBe("Not trusted");
    expect(within(rowOf(dialog, "Delta")).queryByRole("combobox")).toBeNull();
    const select = trustOf(rowOf(dialog, "Alpha"));
    expect(document.getElementById(select.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Alpha",
    );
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
    const dialog = await showProjects();
    const row = rowOf(dialog, "Alpha");
    await user.click(trustOf(row));
    await user.click(await screen.findByRole("option", { name: "Not trusted" }));
    expect((await within(row).findByRole("alert")).textContent).toBe("No project has that id.");
    expect(trustOf(row).textContent).toBe("Ask first");
    expect(trustOf(row).hasAttribute("disabled")).toBe(false);
  });
});
