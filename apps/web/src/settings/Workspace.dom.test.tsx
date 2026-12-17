import { act, screen, waitFor, within, fireEvent, render } from "@testing-library/react";
import { describe, expect, test, vi, afterEach } from "vite-plus/test";
import { createMockSource, type MockSource } from "../sessions/mock";
import { failed, type Outcome } from "../sessions/project-actions";
import { createWorkspace } from "../machines/workspace";
import { openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";
import { commandById, runCommand } from "../commands/registry";
import { readDesktop } from "../desktop/desktop";
import { noMachine } from "../desktop/server";
import { chooseSource } from "../sessions/choose";
import { folder } from "../sessions/mock-folders";
import { sampleBases } from "../sessions/mock-worktrees";
import { deferred } from "../test/agents";
import { fakeMachines } from "../test/machines";
import { connectedState, fakeServer, liveSource, machine, onLocal, result } from "../test/server";
import { encode } from "uqr";
import { readPairingQr } from "./read-pairing-qr";
import type { DesktopPairing, PairingCode, PairingReply } from "../desktop/pairing";
import { createServerSource } from "../sessions/server-source";
import { PairingQr } from "./PairingQr";

vi.mock("uqr", { spy: true });

describe("Projects page", () => {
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
        projects: [
          { ...project("a", "Alpha"), env: [{ name: "OPENROUTER_API_KEY", secret: true }] },
        ],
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
        screen.getByRole("menuitemcheckbox", {
          name: /^MCP file in this repository for Alpha on /,
        }),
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
});

describe("Worktrees", () => {
  const button = (name: string) => {
    const found = screen
      .getAllByRole<HTMLButtonElement>("button", { name })
      .filter((candidate) => !candidate.closest("nav"));
    if (found.length !== 1) throw new Error(`${found.length} buttons named ${name}`);
    return found[0]!;
  };
  const input = (name: string) => screen.getByRole<HTMLInputElement>("textbox", { name });
  const open = async (page: "projects" | "worktrees") => {
    act(() => openSettings(page));
    await screen.findByRole("dialog", { name: page === "projects" ? "Projects" : "Worktrees" });
  };

  describe("a project's worktree settings", () => {
    const toggleWorktrees = async (user: ReturnType<typeof renderApp>["user"]) => {
      await user.click(button("Actions for p1"));
      await user.click(await screen.findByRole("menuitemcheckbox", { name: "Worktrees" }));
    };
    const path = (index: number) => input("Ignored path " + index);
    const base = () => screen.getByRole("combobox", { name: "Default base" });

    test("a project loads its saved base on demand, offers automatic and reflects saved defaults in New session", async () => {
      const bases = sampleBases();
      bases.defaults.defaultBase = { kind: "local", branch: "gone" };
      const source = createMockSource({
        projects: [project("p1")],
        sessions: [],
        bases: { p1: bases },
      });
      const save = vi.spyOn(source, "setWorktreeSettings");
      const { user } = renderApp({ source });
      await open("projects");
      const list = vi.spyOn(source, "listBases").mockResolvedValueOnce(failed("Try later"));
      expect(list).not.toHaveBeenCalled();
      await toggleWorktrees(user);
      expect(await screen.findByText("Try later")).toBeTruthy();
      await user.click(button("Try again"));
      expect(base().textContent).toBe("gone");
      await user.click(base());
      const missing = await screen.findByRole("option", { name: "gone" });
      expect(missing.getAttribute("aria-disabled")).not.toBe("true");
      await user.click(await screen.findByRole("option", { name: "Automatic" }));
      expect(save).toHaveBeenCalledWith("p1", { defaultBase: null });
      await user.click(base());
      await user.click(await screen.findByRole("option", { name: "release" }));
      expect(save).toHaveBeenCalledWith("p1", {
        defaultBase: { kind: "local", branch: "release" },
      });
      await user.click(screen.getByRole("switch", { name: "Start new sessions in a worktree" }));
      expect(save).toHaveBeenCalledWith("p1", { worktreeByDefault: true });
      await toggleWorktrees(user);
      await toggleWorktrees(user);
      expect(base().textContent).toContain("release");
      await user.keyboard("{Escape}");
      expect((await screen.findByRole("combobox", { name: "Base" })).textContent).toContain(
        "release",
      );
    });

    test("a copy entry waits for blur, keeps refused text, can be corrected and removed, and a blank entry stays local", async () => {
      const source = createMockSource({ projects: [project("p1")], sessions: [] });
      const save = vi.spyOn(source, "setWorktreeSettings");
      const { user } = renderApp({ source });
      await open("projects");
      await toggleWorktrees(user);
      expect(path(1).value).toBe(".env");
      expect(path(2).value).toBe(".env.*");
      await user.click(button("Add"));
      await user.click(path(3));
      await user.tab();
      expect(save).not.toHaveBeenCalled();
      await user.type(path(3), "../bad");
      await user.tab();
      expect(await screen.findByText(/Use up to 30 relative paths/)).toBeTruthy();
      expect(path(3).value).toBe("../bad");
      await user.clear(path(3));
      await user.type(path(3), "config/*.local");
      await user.tab();
      expect(save).toHaveBeenLastCalledWith("p1", {
        copyIgnored: [".env", ".env.*", "config/*.local"],
      });
      await user.click(button("Remove ignored path 1"));
      expect(save).toHaveBeenLastCalledWith("p1", { copyIgnored: [".env.*", "config/*.local"] });
      await toggleWorktrees(user);
      await toggleWorktrees(user);
      expect(path(1).value).toBe(".env.*");
      expect(path(2).value).toBe("config/*.local");
      await user.click(button("Add"));
      await user.click(button("Remove ignored path 1"));
      expect(save).toHaveBeenLastCalledWith("p1", { copyIgnored: ["config/*.local"] });
      expect(path(2).value).toBe("");
      await toggleWorktrees(user);
      await toggleWorktrees(user);
      expect(path(1).value).toBe("config/*.local");
      expect(screen.queryByRole("textbox", { name: "Ignored path 2" })).toBeNull();
    });

    test("a non-repository has no worktree settings", async () => {
      const { user } = renderApp({
        source: createMockSource({ projects: [project("p1")], sessions: [], bases: { p1: null } }),
      });
      await open("projects");
      await toggleWorktrees(user);
      expect(
        await within(screen.getByRole("dialog")).findByText(
          "This project's folder is not in a Git repository",
        ),
      ).toBeTruthy();
      expect(screen.queryByText("Default base")).toBeNull();
    });
  });

  describe("the Worktrees page", () => {
    const days = () =>
      screen.getByRole<HTMLInputElement>("textbox", { name: "Propose worktrees not used for" });
    const sweep = () =>
      screen.getByRole("switch", { name: "Remove merged worktrees automatically" });
    const cleanup = () =>
      screen.getByRole<HTMLButtonElement>("button", { name: "Clean up worktrees…" });
    const page = (name: string) => screen.getByRole("button", { name });
    const settings = {
      kind: "settings",
      id: "machine",
      seq: 1,
      data: {
        defaultPermissionMode: "auto",
        defaultProjectTrust: "ask",
        worktreeIdleDays: 14,
        worktreeSweep: false,
      },
    } as const;

    test("Worktrees uses the folder browser without adding a project, and keeps refused paths and prefixes", async () => {
      const source = createMockSource({
        projects: [],
        sessions: [],
        folders: { home: "/home", root: folder({ home: folder({ trees: folder() }) }) },
      });
      const add = vi.spyOn(source, "addProject");
      const save = vi.spyOn(source, "updateSettings");
      const { user } = renderApp({ source });
      await open("worktrees");
      const prefix = input("Branch name prefix");
      expect(prefix.value).toBe("ws/");
      await user.type(prefix, "..");
      expect(save).not.toHaveBeenCalled();
      await user.tab();
      expect(await screen.findByText(/Use at most 50/)).toBeTruthy();
      expect(prefix.value).toBe("ws/..");
      await user.clear(prefix);
      await user.tab();
      expect(save).toHaveBeenLastCalledWith({ branchPrefix: "" });
      await user.click(button("Change…"));
      await screen.findByRole("dialog", { name: "Worktree folder" });
      fireEvent.change(input("Folder"), { target: { value: "relative" } });
      await user.click(button("Choose folder"));
      expect(await screen.findByText(/Use an absolute path/)).toBeTruthy();
      expect(input("Folder").value).toBe("relative");
      await user.click(screen.getByRole("option", { name: "trees" }));
      await user.click(button("Choose folder"));
      expect(save).toHaveBeenLastCalledWith({ worktreeFolder: "/home/trees" });
      expect(add).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "Worktree folder" })).toBeNull(),
      );
      await user.click(button("Use default"));
      expect(save).toHaveBeenLastCalledWith({ worktreeFolder: null });
      expect(await screen.findByText("worktrees in the data folder")).toBeTruthy();
    });

    test("each way to name branches shows its own field and keeps what the others saved", async () => {
      const source = createMockSource({ projects: [], sessions: [] });
      const save = vi.spyOn(source, "updateSettings");
      const { user } = renderApp({ source });
      await open("worktrees");
      const naming = () => screen.getByRole("combobox", { name: "Branch names" });
      const choose = async (name: string) => {
        await user.click(naming());
        await user.click(await screen.findByRole("option", { name }));
        await waitFor(() => expect(naming().textContent).toBe(name));
      };
      const field = (name: string) => screen.queryByRole<HTMLInputElement>("textbox", { name });
      const fields = () => [field("Branch name prefix"), field("Branch name instructions")];
      expect(naming().textContent).toBe("Static prefix");
      expect(fields().map((each) => each?.value)).toEqual(["ws/", undefined]);
      await choose("Semantic prefix");
      expect(fields()).toEqual([null, null]);
      expect(screen.getByText(/such as feat\/add-search or fix\/login-timeout/)).toBeTruthy();
      await choose("Custom instructions");
      expect(fields().map((each) => each?.value)).toEqual([undefined, ""]);
      const text = "Start with the issue number.\nThen a description.";
      await user.type(field("Branch name instructions")!, text);
      await user.tab();
      expect(save).toHaveBeenLastCalledWith({ branchInstructions: text });
      const saves = save.mock.calls.length;
      fireEvent.change(field("Branch name instructions")!, { target: { value: "é".repeat(241) } });
      fireEvent.blur(field("Branch name instructions")!);
      expect(await screen.findByText(/Use at most 480/)).toBeTruthy();
      expect(save).toHaveBeenCalledTimes(saves);
      fireEvent.change(field("Branch name instructions")!, { target: { value: text } });
      fireEvent.blur(field("Branch name instructions")!);
      await choose("Static prefix");
      expect(field("Branch name prefix")!.value).toBe("ws/");
      await choose("Custom instructions");
      expect(field("Branch name instructions")!.value).toBe(text);
    });

    test("older servers explain all unavailable settings", async () => {
      renderApp({
        source: createMockSource({
          projects: [],
          sessions: [],
          settings: { defaultProjectTrust: "ask", defaultPermissionMode: "auto" },
        }),
      });
      await open("worktrees");
      expect(screen.getAllByText(/Update the server on .* to change this setting/)).toHaveLength(4);
      expect(screen.queryByRole("textbox", { name: "Propose worktrees not used for" })).toBeNull();
      expect(sweep().hasAttribute("data-disabled")).toBe(true);
      expect(input("Branch name prefix").disabled).toBe(true);
    });

    test("a saved branch prefix reveals hidden characters and keeps the original on edit", async () => {
      const source = createMockSource({
        projects: [],
        sessions: [],
        settings: {
          defaultProjectTrust: "ask",
          defaultPermissionMode: "auto",
          branchPrefix: "w​s/",
        },
      });
      const save = vi.spyOn(source, "updateSettings");
      const { user } = renderApp({ source });
      await open("worktrees");
      const prefix = input("Branch name prefix");
      expect(prefix.getAttribute("aria-description")).toBe("w[U+200B]s/");
      expect(document.querySelector('[data-hidden-character="U+200B"]')).toBeTruthy();
      await user.type(prefix, "x");
      await user.tab();
      expect(save).toHaveBeenCalledWith({ branchPrefix: "w​s/x" });
    });

    test("days save on blur only when valid, and the sweep sends its boolean alone, following the directory on refusal or change", async () => {
      const { source, user } = renderApp();
      const save = vi.spyOn(source, "updateSettings");
      await open("worktrees");
      const field = days();
      expect(field.value).toBe("14");
      expect(screen.getByText(/Inactivity alone never/)).toBeTruthy();
      await user.clear(field);
      await user.type(field, "1234");
      expect(field.value.length).toBeLessThanOrEqual(3);
      await user.tab();
      expect(screen.getByRole("alert").textContent).toContain("1 to 365");
      for (const value of ["", "0", "366", "-1", "1.5", "1e1", "1x"]) {
        fireEvent.change(field, { target: { value } });
        fireEvent.blur(field);
        expect(screen.getByRole("alert").textContent).toContain("1 to 365");
      }
      fireEvent.change(field, { target: { value: "014" } });
      fireEvent.blur(field);
      expect(field.value).toBe("14");
      expect(save).not.toHaveBeenCalled();
      await user.clear(field);
      await user.type(field, "365");
      expect(save).not.toHaveBeenCalled();
      await user.tab();
      expect(save).toHaveBeenCalledExactlyOnceWith({ worktreeIdleDays: 365 });
      expect(source.getState()?.settings?.worktreeIdleDays).toBe(365);

      const control = sweep();
      expect(control.getAttribute("aria-checked")).toBe("false");
      const description = screen.getByText(/a minute after/);
      for (const phrase of [
        "daily",
        "app closed",
        "merged worktrees and their branches",
        "uncommitted or unpushed",
        "in its session",
      ])
        expect(description.textContent?.replace(/\s+/g, " ")).toContain(phrase);
      control.focus();
      await user.keyboard(" ");
      expect(save).toHaveBeenLastCalledWith({ worktreeSweep: true });
      expect(control.getAttribute("aria-checked")).toBe("true");
      await user.click(control);
      expect(save).toHaveBeenLastCalledWith({ worktreeSweep: false });
      save.mockResolvedValueOnce(failed("Cannot enable‮"));
      await user.click(control);
      expect(screen.getByRole("alert").textContent).toBe("Cannot enable[U+202E]");
      expect(control.getAttribute("aria-checked")).toBe("false");
      await act(async () => {
        await source.updateSettings({ worktreeIdleDays: 88 });
        await source.updateSettings({ worktreeSweep: true });
      });
      expect(days().value).toBe("88");
      expect(control.getAttribute("aria-checked")).toBe("true");
    });

    test("a pending days save stays exclusive across pages, and its refusal keeps the typed days for correction", async () => {
      const { source, user } = renderApp();
      const pending = deferred<Outcome<void>>();
      const save = vi.spyOn(source, "updateSettings").mockReturnValueOnce(pending.promise);
      await open("worktrees");
      await user.clear(days());
      await user.type(days(), "73");
      await user.click(page("Keyboard shortcuts"));
      expect(save).toHaveBeenCalledExactlyOnceWith({ worktreeIdleDays: 73 });
      await user.click(page("Worktrees"));
      await user.click(sweep());
      expect(save).toHaveBeenCalledExactlyOnceWith({ worktreeIdleDays: 73 });
      expect(days().disabled).toBe(true);
      expect(sweep().hasAttribute("data-disabled")).toBe(true);
      await act(async () => pending.resolve(failed("Denied\nnow")));
      expect(days().value).toBe("73");
      expect(days().disabled).toBe(false);
      expect(screen.getByRole("alert").textContent).toBe("Denied\\nnow");
      await user.click(page("Keyboard shortcuts"));
      await user.click(page("Worktrees"));
      expect(days().value).toBe("73");
      expect(screen.getByRole("alert").textContent).toBe("Denied\\nnow");
      await user.clear(days());
      await user.type(days(), "71");
      await user.tab();
      expect(save).toHaveBeenLastCalledWith({ worktreeIdleDays: 71 });
      expect(screen.queryByRole("alert")).toBeNull();
    });

    test("a Windows client without a machine cannot start cleanup or edit worktree settings", async () => {
      const fake = fakeServer(noMachine);
      const desktop = readDesktop({
        platform: "windows",
        localServer: false,
        server: { ...fake.server, dropUpload: vi.fn() },
        machines: fakeMachines([]).part,
      });
      const source = chooseSource(desktop, () => {
        throw Error("Unexpected sample data");
      });
      const { user } = renderApp({ desktop, source });
      await screen.findByRole("heading", { name: "Add a connection" });
      const command = commandById("worktrees.cleanup");
      expect(command.available()).toBe(false);
      expect(runCommand(command)).toBe(false);
      act(() => openSettings("worktrees"));
      const general = await screen.findByRole("dialog", { name: "Worktrees" });
      expect(general.textContent).toContain("Not connected.");
      expect(general.textContent).toContain("Choose a connection to change this setting.");
      expect(cleanup().disabled).toBe(true);
      await user.click(cleanup());
      expect(screen.queryByRole("textbox", { name: "Propose worktrees not used for" })).toBeNull();
      expect(sweep().hasAttribute("data-disabled")).toBe(true);
      expect(fake.requests).toHaveLength(0);
    });

    test("Worktrees and the palette use the chosen machine, and disconnect disables cleanup and settings", async () => {
      const { source, fake } = await liveSource({ entities: [settings] });
      const { user } = renderApp({ source });
      const command = commandById("worktrees.cleanup");
      await open("worktrees");
      expect(command.available()).toBe(true);
      expect(cleanup().disabled).toBe(false);
      expect(screen.getByRole("dialog", { name: "Worktrees" }).textContent).toContain(
        "Applies to forge",
      );
      await user.click(sweep());
      expect(fake.requests.find((r) => r.method === "settings.update")?.params).toEqual({
        worktreeSweep: true,
      });
      expect(days().disabled).toBe(true);
      await act(async () => {
        fake.changed(1, "e1", 1, 2, [
          { ...settings, seq: 2, data: { ...settings.data, worktreeSweep: true } },
        ]);
        fake.replyTo("settings.update", result({}));
      });
      await user.click(sweep());
      expect(fake.requests.find((r) => r.method === "settings.update")?.params).toEqual({
        worktreeSweep: false,
      });
      await act(async () => {
        fake.replyTo("settings.update", result({}));
        fake.changed(1, "e1", 2, 3, [
          { ...settings, seq: 3, data: { ...settings.data, worktreeIdleDays: 17 } },
        ]);
      });
      expect(days().value).toBe("17");
      expect(sweep().getAttribute("aria-checked")).toBe("false");
      act(() => fake.setState({ state: "connecting", ...onLocal }));
      expect(command.available()).toBe(false);
      expect(runCommand(command)).toBe(false);
      expect(cleanup().disabled).toBe(true);
      expect(screen.getByRole("dialog", { name: "Worktrees" }).textContent).toContain(
        "Not connected",
      );
      expect(days().disabled).toBe(true);
      expect(sweep().hasAttribute("data-disabled")).toBe(true);
      expect(fake.waiting()).not.toContain("worktrees.cleanupPlan");
    });

    test("changing machines while saving days discards the edit and any reply for the old machine", async () => {
      const { source, fake } = await liveSource({ entities: [settings] });
      const { user } = renderApp({ source });
      await open("worktrees");
      await user.clear(days());
      await user.type(days(), "29");
      await user.tab();
      expect(fake.requests.find((r) => r.method === "settings.update")?.params).toEqual({
        worktreeIdleDays: 29,
      });
      await act(async () => {
        fake.setState(connectedState(2, "1", [], "remote"));
        fake.subscribed(2, {
          epoch: "e2",
          seq: 1,
          reset: true,
          entities: [
            machine("Laptop", 1),
            { ...settings, data: { ...settings.data, worktreeIdleDays: 3, worktreeSweep: true } },
          ],
        });
        fake.replyTo("settings.update", {
          outcome: "error",
          code: "invalid_params",
          message: "Old machine",
        });
      });
      expect(screen.getByRole("dialog", { name: "Worktrees" }).textContent).toContain("Laptop");
      expect(days().value).toBe("3");
      expect(sweep().getAttribute("aria-checked")).toBe("true");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(fake.waiting()).not.toContain("settings.update");
      fireEvent.change(days(), { target: { value: "77" } });
      act(() => {
        fake.setState(connectedState(3));
        fireEvent.blur(days());
      });
      expect(fake.waiting()).not.toContain("settings.update");
    });
  });
});

describe("Connections page", () => {
  const button = "Pair Android device…";
  const fingerprint = "SHA256:RXm/ruZ0eTzRXKwi1AQEDynB0VgHQ2ac9KPSFdf/YnA";
  const encoded = "AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB";
  const header = "whaleshark-pair 1\nname studio\nuser sam\n";
  const lan = `addr 192.168.1.20 22 ssh-ed25519 ${encoded}\n`;
  const example = header + `addr 100.101.102.103 22 ssh-ed25519 ${encoded}\n` + lan;
  const code: PairingReply = {
    retryAfterMs: 5000,
    kind: "code",
    name: "studio",
    addresses: [{ address: "192.168.1.20", type: "ssh-ed25519", fingerprint, tailnet: false }],
    text: header + lan,
    omitted: ["10.0.0.1"],
  };

  async function connections(pairing?: DesktopPairing) {
    const { server } = fakeServer(connectedState(1));
    const { user } = renderApp({
      source: createServerSource(server),
      desktop: { server, ...readDesktop({ pairing }) },
    });
    await user.click(screen.getByRole("button", { name: /^Connections: / }));
    return within(await screen.findByRole("dialog", { name: "Connections" }));
  }

  async function open(pairing: DesktopPairing) {
    const page = await connections(pairing);
    expect(page.getByText("Show a code that adds this computer to your phone.")).toBeTruthy();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    await act(async () => {
      fireEvent.click(page.getByRole("button", { name: button }));
    });
    return within(screen.getByRole("dialog", { name: "Pair Android device" }));
  }

  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("pairing an Android device", () => {
    test("without pairing the app explains how to add another machine", async () => {
      const page = await connections();
      expect(page.queryByRole("button", { name: button })).toBeNull();
      expect(
        page.getByText(
          "To add a connection to your phone, open Whaleshark on that computer, or add it by hand in the Android app.",
        ),
      ).toBeTruthy();
    });

    test("the browser sample shows and copies the example with instructions and both fingerprints", async () => {
      const { user } = renderApp();
      await user.keyboard("{Control>},{/Control}");
      await user.click(
        within(screen.getByRole("navigation", { name: "Settings pages" })).getByRole("button", {
          name: "Connections",
        }),
      );
      expect(screen.queryByRole("img", { name: /Pairing code/ })).toBeNull();
      await user.click(screen.getByRole("button", { name: button }));
      const dialog = within(await screen.findByRole("dialog", { name: "Pair Android device" }));
      expect(dialog.getByText("Sample data")).toBeTruthy();
      expect(
        dialog.getByRole("img", { name: "Pairing code for studio, with 2 addresses" }),
      ).toBeTruthy();
      const field = dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "Pairing text" });
      expect(field.value).toBe(example);
      expect(field.readOnly).toBe(true);
      expect(dialog.getAllByText(fingerprint)).toHaveLength(2);
      expect(
        dialog.getByText(/Your phone then says the host key of 100\.101\.102\.103 changed/),
      ).toBeTruthy();
      expect(
        dialog.getByText(/In the Android app, choose Add a machine, then Scan a QR code/),
      ).toBeTruthy();
      expect(dialog.getByText(/This code holds no password/)).toBeTruthy();
      await user.click(dialog.getByRole("button", { name: "Copy" }));
      expect(await navigator.clipboard.readText()).toBe(example);
      expect(dialog.getByText("Copied")).toBeTruthy();
      await user.keyboard("{Escape}");
      expect(document.body.contains(field)).toBe(false);
      expect(screen.queryByRole("img", { name: /^Pairing code/ })).toBeNull();
    });

    test("no scan until open, and closing cancels a pending read and discards its result", async () => {
      const read = vi.fn<DesktopPairing["read"]>();
      const cancel = vi.fn();
      const page = await connections({ read, cancel });
      expect(read).not.toHaveBeenCalled();
      let finish!: (value: PairingReply) => void;
      read.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      fireEvent.click(page.getByRole("button", { name: button }));
      const dialog = within(screen.getByRole("dialog", { name: "Pair Android device" }));
      expect(dialog.getByText("Looking for this computer's addresses…")).toBeTruthy();
      expect(read).toHaveBeenCalledExactlyOnceWith(22);
      fireEvent.click(dialog.getByRole("button", { name: "Close" }));
      expect(cancel).toHaveBeenCalledOnce();
      await act(async () => finish(code));
      expect(screen.queryByRole("img", { name: /Pairing code/ })).toBeNull();
    });

    test("Refresh is unavailable for five seconds, then replaces each failure with a new read", async () => {
      const read = vi
        .fn<DesktopPairing["read"]>()
        .mockResolvedValueOnce({ retryAfterMs: 5000, kind: "no-address" })
        .mockResolvedValueOnce({ retryAfterMs: 5000, kind: "missing" })
        .mockResolvedValueOnce({ retryAfterMs: 5000, kind: "invalid-user" })
        .mockResolvedValueOnce({ retryAfterMs: 5000, kind: "no-answer" })
        .mockResolvedValueOnce({ kind: "too-large", omitted: ["192.168.1.20"], retryAfterMs: 5000 })
        .mockResolvedValueOnce(code);
      const dialog = await open({ read, cancel: vi.fn() });
      const refresh = dialog.getByRole<HTMLButtonElement>("button", { name: "Refresh" });
      for (const message of [
        "This computer has no network address a phone could reach.",
        "The ssh-keyscan program was not found. Install the OpenSSH client programs.",
        "Your user name cannot be put in a code. Add this computer by hand in the Android app.",
        "No SSH server answered on this computer at port 22. The phone connects over SSH, so turn on the SSH server, then refresh. If this computer uses only Tailscale SSH, add it by hand in the Android app.",
        "An SSH server answered on this computer, but none of its host keys fits in a pairing code. Add this computer by hand in the Android app.",
      ]) {
        expect(dialog.getByText(message)).toBeTruthy();
        expect(dialog.queryByRole("img")).toBeNull();
        await advance(4999);
        expect(refresh.disabled).toBe(true);
        fireEvent.click(refresh);
        await advance(1);
        expect(refresh.disabled).toBe(false);
        await act(async () => {
          fireEvent.click(refresh);
        });
      }
      expect(read).toHaveBeenCalledTimes(6);
      expect(
        dialog.getByRole("img", { name: "Pairing code for studio, with 1 addresses" }),
      ).toBeTruthy();
      expect(dialog.queryByText(/If Tailscale SSH is on/)).toBeNull();
      expect(
        dialog.getByText("10.0.0.1 was left out, so that the code stays readable."),
      ).toBeTruthy();
      expect(dialog.getByRole("list", { name: "Addresses" }).textContent).toContain(
        "192.168.1.20 ssh-ed25519",
      );
      vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error());
      await act(async () => {
        fireEvent.click(dialog.getByRole("button", { name: "Copy" }));
      });
      expect(dialog.getByText(/Could not copy/)).toBeTruthy();
    });

    test("Enter and blur commit a valid port once and collapse changes until five seconds pass", async () => {
      const read = vi
        .fn<DesktopPairing["read"]>()
        .mockResolvedValue({ retryAfterMs: 5000, kind: "no-answer" });
      const dialog = await open({ read, cancel: vi.fn() });
      const field = dialog.getByRole<HTMLInputElement>("textbox", { name: "SSH port" });
      expect(field.value).toBe("22");
      const change = (value: string) => fireEvent.change(field, { target: { value } });
      const enter = () => fireEvent.keyDown(field, { key: "Enter" });
      for (const value of ["", "65536", "1.2"]) {
        change(value);
        enter();
        expect(dialog.getByRole("alert").textContent).toBe("Use a port from 1 to 65535.");
      }
      change("2222");
      enter();
      change("65535");
      fireEvent.blur(field);
      await advance(4999);
      expect(read).toHaveBeenCalledExactlyOnceWith(22);
      await advance(1);
      expect(read).toHaveBeenLastCalledWith(65535);
      expect(dialog.getByText(/at port 65535\./)).toBeTruthy();
      await advance(5000);
      change("1");
      expect(read).toHaveBeenCalledTimes(2);
      await act(async () => {
        enter();
      });
      fireEvent.blur(field);
      await advance(5000);
      expect(read.mock.calls).toEqual([[22], [65535], [1]]);
    });

    test("the bridge discards malformed replies and is left out without cancellation", async () => {
      expect(readDesktop({ pairing: { read: vi.fn() } }).pairing).toBeUndefined();
      for (const bad of [
        null,
        { kind: "other" },
        { ...code, retryAfterMs: 5001 },
        { ...code, text: "x".repeat(998) },
        { ...code, addresses: [null] },
      ]) {
        const pairing = readDesktop({
          pairing: { read: async () => bad, cancel: vi.fn() },
        }).pairing!;
        expect(await pairing.read(22)).toEqual({ retryAfterMs: 5000, kind: "failed" });
      }
    });

    test("copy the exact QR text after changing port and warn only about the included tailnet address", async () => {
      const hosts = ["100.64.2.3", "10.0.0.2", "192.168.1.20"];
      const text =
        header + hosts.map((host) => `addr ${host} 65535 ssh-ed25519 ${encoded}\n`).join("");
      const addresses = hosts.map((address, i) => ({
        address,
        tailnet: i === 0,
        type: "ssh-ed25519",
        fingerprint,
      }));
      const read = vi
        .fn<DesktopPairing["read"]>()
        .mockResolvedValueOnce({ ...code, omitted: [hosts[0]!] })
        .mockResolvedValueOnce({ ...code, text, addresses, omitted: [], retryAfterMs: 1200 })
        .mockResolvedValueOnce({
          ...code,
          text: header + text.split("\n").slice(4).join("\n"),
          addresses: addresses.slice(1),
          omitted: [hosts[0]!],
          retryAfterMs: 0,
        });
      const dialog = await open({ read, cancel: vi.fn() });
      expect(dialog.queryByText(/If Tailscale SSH is on/)).toBeNull();
      const port = dialog.getByRole("textbox", { name: "SSH port" });
      fireEvent.change(port, { target: { value: "65535" } });
      fireEvent.blur(port);
      await advance(5000);
      expect(read).toHaveBeenLastCalledWith(65535);
      const warning =
        "If Tailscale SSH is on, it may answer your phone with a host key of its own, which this app cannot see. Your phone then says the host key of 100.64.2.3 changed, and does not connect. To fix it, compare the fingerprint the phone was offered with the one another machine in your tailnet has for this computer. Only if they are the same: in the Android app, open this machine's settings, choose Forget host key for that address, connect again, and trust that fingerprint.";
      expect(dialog.getByText(warning)).toBeTruthy();
      const decoded = readPairingQr(dialog.getByRole("img"));
      expect(decoded?.data).toBe(text);
      expect(dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "Pairing text" }).value).toBe(
        text,
      );
      await act(async () => {
        fireEvent.click(dialog.getByRole("button", { name: "Copy" }));
      });
      expect(await navigator.clipboard.readText()).toBe(decoded!.data);
      const refresh = dialog.getByRole<HTMLButtonElement>("button", { name: "Refresh" });
      await advance(1199);
      expect(refresh.disabled).toBe(true);
      await advance(1);
      expect(refresh.disabled).toBe(false);
      await act(async () => {
        fireEvent.click(refresh);
      });
      expect(dialog.queryByText(/If Tailscale SSH is on/)).toBeNull();
      expect(
        dialog.getByText("100.64.2.3 was left out, so that the code stays readable."),
      ).toBeTruthy();
      expect(refresh.disabled).toBe(false);
    });
  });

  describe("the pairing QR code", () => {
    const ed = encoded;
    const qrHosts = ["100.101.102.103", "192.168.1.20", "10.0.0.1", "fd00::1"];

    function rsa(bytes: number) {
      const blob = Buffer.alloc(bytes, 1);
      blob.writeUInt32BE(7);
      blob.write("ssh-rsa", 4);
      blob.writeUInt32BE(3, 11);
      blob.writeUIntBE(65537, 15, 3);
      blob.writeUInt32BE(bytes - 22, 18);
      blob[22] = 0;
      blob[23] = 255;
      return blob.toString("base64");
    }

    function pairingCode(count: number, key = ed, name = "studio"): PairingCode {
      const type = key === ed ? "ssh-ed25519" : "ssh-rsa";
      const addresses = qrHosts
        .slice(0, count)
        .map((address, index) => ({ address, type, tailnet: index === 0, fingerprint: "" }));
      const text =
        `whaleshark-pair 1\nname ${name}\nuser sam\n` +
        addresses
          .map(
            ({ address }) =>
              `addr ${address.includes(":") ? `[${address}]` : address} 22 ${type} ${key}\n`,
          )
          .join("");
      return { kind: "code", text, name, addresses, omitted: [] };
    }

    const largeKey = rsa(690);
    const atLimit = pairingCode(
      1,
      largeKey,
      "s".repeat(997 - pairingCode(1, largeKey, "s").text.length + 1),
    );

    test.each([
      ["four Ed25519 addresses", pairingCode(4)],
      ["the version 25 limit", atLimit],
    ] as const)("%s decodes from the SVG at its displayed size", (_label, value) => {
      render(<PairingQr code={value} />);
      expect(encode).toHaveBeenLastCalledWith(
        value.text,
        expect.objectContaining({ maxVersion: 25, ecc: "M", boostEcc: true }),
      );
      const decoded = readPairingQr(
        screen.getByRole("img", {
          name: `Pairing code for ${value.name}, with ${value.addresses.length} addresses`,
        }),
      );
      expect(decoded?.data).toBe(value.text);
      expect(decoded?.version).toBeLessThanOrEqual(25);
      if (value === atLimit) {
        expect(value.text.length).toBe(997);
        expect(decoded?.version).toBe(25);
      }
    });
  });

  describe("port forwarding from Windows", () => {
    const setting = (allowPortForwardStreams?: boolean) =>
      ({
        kind: "settings",
        id: "machine",
        seq: 1,
        data: {
          defaultPermissionMode: "auto",
          defaultProjectTrust: "ask",
          allowPortForwardStreams,
        },
      }) as const;
    const toggle = () => screen.getByRole("switch", { name: "Allow port forwarding from Windows" });

    test("the named machine accepts Space only when its directory publishes a policy, and remains authoritative", async () => {
      const { source, fake } = await liveSource({ entities: [setting()] });
      const { user } = renderApp({ source });
      act(() => openSettings("connections"));
      await screen.findByRole("dialog", { name: "Connections" });
      expect(toggle().hasAttribute("data-disabled")).toBe(true);
      await user.click(toggle());
      expect((await source.updateSettings({ allowPortForwardStreams: true })).ok).toBe(false);
      expect(fake.waiting()).not.toContain("settings.update");
      await act(async () => fake.changed(1, "e1", 1, 2, [{ ...setting(true), seq: 2 }]));
      expect(toggle().getAttribute("aria-checked")).toBe("true");
      toggle().focus();
      await user.keyboard(" ");
      expect(fake.requests.find((r) => r.method === "settings.update")?.params).toEqual({
        allowPortForwardStreams: false,
      });
      expect(toggle().hasAttribute("data-disabled")).toBe(true);
      await act(async () => fake.replyTo("settings.update", result({})));
      expect(toggle().getAttribute("aria-checked")).toBe("true");
      await act(async () => fake.changed(1, "e1", 2, 3, [{ ...setting(false), seq: 3 }]));
      expect(toggle().getAttribute("aria-checked")).toBe("false");
      act(() => fake.setState({ state: "connecting", ...onLocal }));
      expect(toggle().hasAttribute("data-disabled")).toBe(true);
    });
  });
});
