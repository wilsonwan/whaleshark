import type { AgentVariable, FolderApproval, SavedCommand } from "@whaleshark/protocol";
import { act, screen, waitFor, within, fireEvent } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { useFastClock } from "../test/fast-clock";
import { createMockSource, type MockSource } from "../sessions/mock";
import { folderCommandId } from "../commands";
import { failed } from "../sessions";
import { openSettings } from "../shell/overlays";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import { renderApp } from "../test/app";
import { deferred } from "../test/agents";
import { project, session } from "../test/sessions";
import { folder } from "../sessions/mock-folders";
import { sampleBases } from "../sessions/mock-worktrees";
import { connectedState, liveSource, onLocal, result } from "../test/server";

beforeEach(useFastClock);

test("review folder approvals, retry a refusal and revoke only the shown IDs", async () => {
  const source = createMockSource({
    projects: [project("a", "Alpha"), project("b", "Beta")],
    sessions: [],
  });
  let rows: FolderApproval[] = [
    {
      id: "one",
      project: "a",
      agent: "opencode",
      path: "/a/site",
      createdAt: 123456,
      rule: { kind: "command", command: "npm test", ordinaryArguments: false },
    },
    {
      id: "two",
      project: "b",
      agent: "codex",
      path: "/b/site",
      createdAt: 123455,
      rule: { kind: "tool", tool: "read", server: "issues", input: '{"id":3}' },
    },
  ];
  vi.spyOn(source, "listFolderApprovals").mockImplementation(async () => ({
    ok: true,
    value: rows,
  }));
  const revoke = vi
    .spyOn(source, "revokeFolderApprovals")
    .mockResolvedValueOnce(failed("Try later"))
    .mockImplementation(async (ids) => {
      rows = rows.filter((row) => !ids.includes(row.id));
      return { ok: true, value: undefined };
    });
  const { user } = renderApp({ source });
  const click = async (name: string) => user.click(await screen.findByRole("button", { name }));
  act(() => openSettings("sessions"));
  await click("Review approvals");
  expect(await screen.findByText("npm test")).toBeTruthy();
  expect(screen.getByText(/read from issues/).textContent).toContain('{"id":3}');
  await user.click(screen.getAllByRole("button", { name: "Revoke" })[1]!);
  expect(await screen.findByText("Try later")).toBeTruthy();
  expect(screen.getByText(/read from issues/)).toBeTruthy();
  await click("Retry");
  await waitFor(() => expect(screen.queryByText(/read from issues/)).toBeNull());
  act(() => openSettings("projects"));
  await click("Actions for Alpha");
  await user.click(await screen.findByRole("menuitemcheckbox", { name: "Folder approvals" }));
  await click("Revoke all shown");
  expect(await screen.findByText(/Revoke 1 approval in Alpha/)).toBeTruthy();
  expect(revoke).toHaveBeenCalledTimes(2);
  await click("Confirm revocation");
  expect(revoke).toHaveBeenLastCalledWith(["one"]);
  expect(await screen.findByText(/You can take them back/)).toBeTruthy();
});

describe("Projects page", () => {
  type User = ReturnType<typeof renderApp>["user"];

  async function openProjects(user: User) {
    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    await waitFor(() => expect(document.activeElement).toBe(within(palette).getByRole("combobox")));
    await user.paste("folder settings");
    await user.keyboard("{Enter}");
    return screen.findByRole("group", { name: "Folders" });
  }

  async function showProjects() {
    act(() => openSettings("projects"));
    return screen.findByRole("group", { name: "Folders" });
  }

  const rowOf = (dialog: HTMLElement, name: string) =>
    within(dialog).getByText(name).closest<HTMLElement>("[data-project-id]")!;
  const defaultTrust = (group: HTMLElement) =>
    within(group).getByRole("combobox", { name: "Default folder trust" });

  describe("Projects page", () => {
    test("Manual captures the folders in view, including empty folders, and remembers their positions through Automatic", async () => {
      const archive = { ...project("e", "Extra"), archived: true as const };
      const source = createMockSource({
        projects: [project("a", "Alpha"), project("b", "Beta"), project("z", "Zebra"), archive],
        sessions: [],
      });
      writeSavedSetting("sidebar.pinnedFolders", ["project:z"]);
      const { user } = renderApp({ source });
      const dialog = await showProjects();
      const ids = () =>
        [
          ...within(dialog)
            .getByRole("region", { name: "Folders" })
            .querySelectorAll<HTMLElement>("[data-project-id]"),
        ].map((row) => row.dataset.projectId);
      const choose = (name: string) => user.click(within(dialog).getByRole("button", { name }));
      expect(ids()).toEqual(["z", "a", "b"]);
      await choose("Manual");
      expect(readSavedSetting("sidebar.folderOrderMode")).toBe("manual");
      expect(readSavedSetting("sidebar.folderOrder")).toEqual([
        "project:z",
        "project:a",
        "project:b",
        "project:e",
      ]);
      await choose("Actions for Alpha");
      await user.click(await screen.findByRole("menuitem", { name: "Move up" }));
      expect(ids()).toEqual(["a", "z", "b"]);
      await choose("Actions for Alpha");
      expect(
        (await screen.findByRole("menuitem", { name: "Move up" })).getAttribute("aria-disabled"),
      ).toBe("true");
      await user.keyboard("{Escape}");
      await choose("Automatic");
      expect(ids()).toEqual(["z", "a", "b"]);
      await choose("Manual");
      expect(ids()).toEqual(["a", "z", "b"]);
      act(() =>
        source.put({
          projects: [
            project("a", "Zulu"),
            project("e", "Extra"),
            project("d", "Apple"),
            project("c", "Apple"),
          ],
        }),
      );
      expect(ids()).toEqual(["a", "z", "b", "e", "c", "d"]);
      act(() => source.put({ projects: [project("b", "Beta"), { ...archive, id: "z" }] }));
      await choose("Actions for Zulu");
      await user.click(await screen.findByRole("menuitem", { name: "Move down" }));
      expect(ids()).toEqual(["b", "a", "e", "c", "d"]);
      act(() => source.put({ projects: [project("z", "Zebra")] }));
      expect(ids()).toEqual(["b", "z", "a", "e", "c", "d"]);
      expect(readSavedSetting("sidebar.pinnedFolders")).toEqual(["project:z"]);
    });

    test("the menu starts manual ordering and shows a phone's change immediately", async () => {
      const source = createMockSource({
        projects: [project("a", "Alpha"), project("b", "Beta")],
        sessions: [],
      });
      const { user } = renderApp({ source });
      const dialog = await showProjects();
      const first = () => dialog.querySelector<HTMLElement>("[data-project-id]")?.dataset.projectId;
      await user.click(within(dialog).getByRole("button", { name: "Actions for Beta" }));
      expect(
        (await screen.findByRole("menuitem", { name: "Move down" })).getAttribute("aria-disabled"),
      ).toBe("true");
      await user.click(await screen.findByRole("menuitem", { name: "Move up" }));
      expect(readSavedSetting("sidebar.folderOrderMode")).toBe("manual");
      expect(first()).toBe("b");
      act(() => writeSavedSetting("sidebar.folderOrder", ["project:a", "project:b"]));
      expect(first()).toBe("a");
    });

    test("a folder key that is too long prevents both choosing Manual and moving a row", async () => {
      const source = createMockSource({
        projects: [project("a", "Atlas"), { ...project("b", "Beta"), sharedKey: "x".repeat(512) }],
        sessions: [],
      });
      const { user } = renderApp({ source });
      const dialog = await showProjects();
      await user.click(within(dialog).getByRole("button", { name: "Manual" }));
      const error = () =>
        expect(within(dialog).getByRole("alert").textContent).toBe(
          "The folder order is too large to save.",
        );
      error();
      expect(readSavedSetting("sidebar.folderOrderMode")).toBe("automatic");
      await user.click(within(dialog).getByRole("button", { name: "Actions for Atlas" }));
      await user.click(await screen.findByRole("menuitem", { name: "Move down" }));
      error();
      expect(readSavedSetting("sidebar.folderOrderMode")).toBe("automatic");
      expect(readSavedSetting("sidebar.folderOrder")).toEqual([]);
    });

    test("a pin in folder settings takes precedence over the name until unpinned", async () => {
      const source = createMockSource({
        projects: [project("a", "Alpha"), project("z", "Zebra")],
        sessions: [],
      });
      const { user } = renderApp({ source });
      const dialog = await showProjects();
      for (const name of ["Pin", "Unpin"]) {
        await user.click(within(dialog).getByRole("button", { name: "Actions for Zebra" }));
        await user.click(await screen.findByRole("menuitem", { name }));
        expect(dialog.querySelector<HTMLElement>("[data-project-id]")?.dataset.projectId).toBe(
          name === "Pin" ? "z" : "a",
        );
      }
    });

    test("Open folder settings opens it first in Workspace, listing projects by name with folders, sessions and the default trust", async () => {
      const source = createMockSource({
        projects: [
          project("z", "zebra", "/code/zebra"),
          { ...project("private", "Without a folder"), withoutFolder: true },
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
      expect(within(dialog).queryByText("Without a folder")).toBeNull();
      const pages = screen.getByRole("navigation", { name: "Settings pages" });
      const projects = within(pages).getByRole("button", { name: "Folders" });
      expect(projects.getAttribute("aria-current")).toBe("page");
      const workspace = within(pages).getByRole("heading", { name: "Workspace" });
      expect(workspace.parentElement?.querySelector("button")).toBe(projects);

      const group = within(dialog).getByRole("region", { name: "Folders" });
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
      expect(within(group).getByRole("button", { name: "Add folder…" })).toBeTruthy();
      expect(
        within(group).getByText(
          "Agents run what a trusted folder brings along: its own settings, hooks and MCP servers.",
        ),
      ).toBeTruthy();
      act(() => source.put({ projects: [project("c", "Gamma", "/code/gamma")] }));
      expect(await within(dialog).findByText("Gamma")).toBeTruthy();
      expect(within(dialog).getByText("/code/gamma")).toBeTruthy();

      const fresh = within(dialog).getByRole("region", { name: "New folders" });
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
  });

  describe("a project's menu", () => {
    async function openAlpha() {
      const source = createMockSource({
        projects: [
          { ...project("a", "Alpha"), env: [{ name: "OPENROUTER_API_KEY", secret: true }] },
        ],
        sessions: [],
      });
      const { user } = renderApp({ source });
      const dialog = await showProjects();
      const open = () =>
        user.click(within(dialog).getByRole("button", { name: "Actions for Alpha" }));
      return { user, source, dialog, open };
    }

    test("a folder can override browser access then follow the computer again", async () => {
      const { user, source, dialog } = await openAlpha();
      const row = within(rowOf(dialog, "Alpha"));
      const save = vi.spyOn(source, "setProjectChoices");
      await user.click(row.getByRole("button", { name: "Alpha" }));
      const toggle = row.getByRole("switch", { name: "Agent browser access" });
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      await user.click(toggle);
      expect(save).toHaveBeenLastCalledWith("a", { agentBrowserAccess: false });
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      await user.click(row.getByRole("button", { name: "Use computer setting" }));
      expect(save).toHaveBeenLastCalledWith("a", { agentBrowserAccess: null });
      expect(toggle.getAttribute("aria-checked")).toBe("true");
    });

    test("choosing a folder reveals its title instructions in Settings", async () => {
      const { user, source, dialog } = await openAlpha();
      const row = within(rowOf(dialog, "Alpha"));
      const save = vi.spyOn(source, "setProjectChoices");
      await user.click(row.getByRole("button", { name: "Alpha" }));
      const field = row.getByRole<HTMLTextAreaElement>("textbox", { name: "Title instructions" });
      expect(field.rows).toBe(4);
      await user.type(field, "Use German.{Enter}Keep punctuation.");
      expect(save).not.toHaveBeenCalled();
      await user.tab();
      expect(save).toHaveBeenCalledExactlyOnceWith("a", {
        titleInstructions: "Use German.\nKeep punctuation.",
      });
    });

    test("a collapsed folder keeps a rejected title draft and its explanation", async () => {
      const { user, source, dialog } = await openAlpha();
      const row = within(rowOf(dialog, "Alpha"));
      const save = vi.spyOn(source, "setProjectChoices");
      const toggle = () => user.click(row.getByRole("button", { name: "Alpha" }));
      const field = () =>
        row.getByRole<HTMLTextAreaElement>("textbox", { name: "Title instructions" });
      await toggle();
      const long = "é".repeat(1001);
      await user.click(field());
      await user.paste(long);
      await toggle();
      expect(row.queryByRole("textbox", { name: "Title instructions" })).toBeNull();
      expect(save).not.toHaveBeenCalled();
      await toggle();
      expect(field().value).toBe(long);
      expect(row.getByRole("alert").textContent).toContain("2,000 UTF-8 bytes");
      await user.clear(field());
      await user.type(field(), "Use German.");
      await user.tab();
      expect(save).toHaveBeenCalledExactlyOnceWith("a", { titleInstructions: "Use German." });
      expect(row.queryByRole("alert")).toBeNull();
    });

    test("shows and hides a panel, and a check stands beside what shows", async () => {
      const { user, dialog, open } = await openAlpha();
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
    });

    async function openCommands() {
      const { user, source, dialog, open } = await openAlpha();
      const save = vi.spyOn(source, "setProjectChoices");
      await open();
      await user.click(await screen.findByRole("menuitemcheckbox", { name: "Commands" }));
      const panel = within(await within(dialog).findByRole("region", { name: "Commands" }));
      expect(save).not.toHaveBeenCalled();
      const press = async (name: string) => user.click(await panel.findByRole("button", { name }));
      return { source, user, panel, press, save };
    }

    test("review shows whole definitions and only changes this computer’s approvals", async () => {
      const { source, user, panel, press, save } = await openCommands();
      const review = vi.spyOn(source, "reviewRepositoryCommand");
      const command = {
        name: "Prepare",
        line: "make " + "x".repeat(1000) + "\u200b",
        setup: true,
        waitForSetup: true,
        page: "http://localhost:3000/",
      };
      const folder = {
        ...project("a", "Alpha"),
        repositoryDefaults: {
          commands: [
            { command, state: "changed" as const, previous: { name: "Prepare", line: "make old" } },
            {
              command: { name: "Dev", line: "make dev" },
              state: "blocked" as const,
              reason: "A personal command has this name.",
            },
          ],
        },
      };
      act(() => source.put({ projects: [folder] }));
      await press("Review repository commands (1)");
      const popup = within(
        await screen.findByRole("dialog", { name: "Review repository commands" }),
      );
      expect(popup.getByText("Previously approved")).toBeTruthy();
      expect(popup.getByText("make old")).toBeTruthy();
      expect(popup.getByText("Proposed")).toBeTruthy();
      expect(popup.getByText("Setup · agent waits")).toBeTruthy();
      expect(popup.getByText(command.page)).toBeTruthy();
      expect(popup.getByText("A personal command has this name.")).toBeTruthy();
      expect(
        document.querySelector('[data-hidden-character="U+200B"]')?.closest("code")?.textContent,
      ).toBe(command.line);
      await user.click(popup.getByText("Not now"));
      expect(review).not.toHaveBeenCalled();
      await press("Review repository commands (1)");
      await user.click(await screen.findByRole("button", { name: "Allow" }));
      expect(review).toHaveBeenCalledWith("a", command, true);
      await user.click(await screen.findByRole("button", { name: "Revoke" }));
      expect(review).toHaveBeenCalledWith("a", command, false);
      expect(save).not.toHaveBeenCalled();
      await user.keyboard("{Escape}");
      vi.spyOn(source, "getConnection").mockReturnValue({
        source: "server",
        state: connectedState(1, "1", ["folder-commands"]),
        machine: "Computer",
        live: true,
        tooOld: false,
      });
      act(() => source.put({ projects: [{ ...folder, icon: "" }] }));
      expect(panel.queryByText(/Review repository commands/)).toBeNull();
    });

    test("command and variable drafts follow a folder into Archived and back", async () => {
      const { user, source, dialog, open } = await openAlpha();
      const page = within(dialog);
      const alpha = source.getState()!.projects[0]!;
      await open();
      await user.click(await screen.findByRole("menuitemcheckbox", { name: "Commands" }));
      await user.click(page.getByRole("button", { name: "Add command" }));
      await user.type(page.getByLabelText("Command"), "make test");
      await open();
      await user.click(await screen.findByRole("menuitemcheckbox", { name: "Variables" }));
      await user.click(page.getByRole("button", { name: "Add variable" }));
      await user.click(page.getByRole("switch", { name: "Secret" }));
      await user.type(page.getByLabelText("Value"), "preview");

      const drafts = (name: string) => {
        const group = within(page.getByRole("region", { name }));
        expect(group.getByLabelText<HTMLInputElement>("Command").value).toBe("make test");
        expect(group.getByLabelText<HTMLInputElement>("Value").value).toBe("preview");
      };
      act(() => source.put({ projects: [{ ...alpha, archived: true }] }));
      drafts("Archived");
      expect(document.activeElement).toBe(page.getByLabelText("Value"));
      await user.click(page.getByRole("button", { name: "Bring back" }));
      drafts("Folders");
      await open();
      await user.click(await screen.findByRole("menuitem", { name: "Archive folder" }));
      drafts("Archived");
      act(() => source.put({ projects: [alpha] }));
      drafts("Folders");
    });

    test("a folder shortcut records when clicking the button leaves focus in the command", async () => {
      const { user, panel, press } = await openCommands();
      await press("Add command");
      await user.type(panel.getByLabelText("Command"), "make");
      fireEvent.click(panel.getByLabelText("Shortcut"));
      await user.keyboard("{Alt>}j{/Alt}");
      expect(panel.getByLabelText("Shortcut").textContent).toBe("AltJ");
    });

    test("folder shortcuts follow successful saves, renames and undo, keeping the other keys", async () => {
      const { user, panel, press, save } = await openCommands();
      const build = folderCommandId("local", "Build");
      const check = folderCommandId("local", "Check");
      const choices = () => readSavedSetting("keyboard.shortcuts");
      await press("Add command");
      await user.type(panel.getByLabelText("Name"), " Build ");
      await user.type(panel.getByLabelText("Command"), "make");
      await press("Shortcut");
      await user.keyboard("{Escape}");
      expect(panel.getByLabelText("Shortcut").textContent).toBe("None");
      await press("Shortcut");
      await user.click(panel.getByLabelText("Command"));
      expect(panel.getByLabelText("Shortcut").textContent).toBe("None");
      await press("Shortcut");
      await user.keyboard("u");
      expect(panel.getByRole("alert").textContent).toContain("writing");
      await user.keyboard("{Control>}{Shift>}u{/Shift}{/Control}");
      expect(choices()).toEqual({});
      save.mockResolvedValueOnce(failed("Commands changed."));
      await press("Save");
      expect(choices()).toEqual({});
      await press("Save");
      expect(choices()).toEqual({ [build]: "Ctrl+Shift+U" });
      expect(panel.getByText("U")).toBeTruthy();
      act(() => writeSavedSetting("keyboard.shortcuts", { ...choices(), [build + "/2"]: "Alt+J" }));
      await press("Edit Build");
      await press("Shortcut");
      await user.keyboard("{Backspace}");
      await press("Cancel");
      expect(choices()[build]).toBe("Ctrl+Shift+U");
      await press("Edit Build");
      await user.clear(panel.getByLabelText("Name"));
      await user.type(panel.getByLabelText("Name"), "Check");
      await press("Save");
      expect(choices()).toEqual({ [check]: "Ctrl+Shift+U", [check + "/2"]: "Alt+J" });
      await press("Edit Check");
      await press("Shortcut");
      await user.keyboard("{Backspace}");
      await press("Save");
      expect(choices()).toEqual({ [check + "/2"]: "Alt+J" });
      await press("Remove Check");
      expect(choices()).toEqual({});
      await press("Undo");
      expect(choices()).toEqual({ [check + "/2"]: "Alt+J" });
      await press("Edit Check");
      expect(panel.getByLabelText("Shortcut").textContent).toBe("AltJ");
    });

    test("a folder shortcut move waits for Save and cannot run the old command while recording", async () => {
      const { user, panel, press, save } = await openCommands();
      await press("Add command");
      await user.type(panel.getByLabelText("Name"), "Build");
      await user.type(panel.getByLabelText("Command"), "make");
      await press("Shortcut");
      await user.keyboard("{Control>}k{/Control}");
      expect(
        panel.getByText("Move Ctrl+K from Search sessions and commands to Build?"),
      ).toBeTruthy();
      expect(panel.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
      await press("Use Ctrl+K");
      save.mockResolvedValueOnce(failed("Try again"));
      await press("Save");
      expect(readSavedSetting("keyboard.shortcuts")).toEqual({});
      await press("Save");
      expect(readSavedSetting("keyboard.shortcuts")).toEqual({
        "palette.open": null,
        [folderCommandId("local", "Build")]: "Ctrl+K",
      });
    });

    test("renaming into a bound name previews its keys and leaves other folders alone", async () => {
      const { source, user, panel, press } = await openCommands();
      const build = { name: "Build", line: "make" };
      const keys = {
        [folderCommandId("local", "Build")]: "Alt+J",
        [folderCommandId("local", "Check")]: "Alt+K",
      };
      act(() => {
        writeSavedSetting("keyboard.shortcuts", keys);
        source.put({
          projects: [
            { ...project("a", "Alpha"), commands: [build] },
            { ...project("b"), commands: [build, { name: "Check", line: "check" }] },
          ],
        });
      });
      await press("Edit Build");
      await user.clear(panel.getByLabelText("Name"));
      await user.type(panel.getByLabelText("Name"), "Check");
      expect(panel.getByText(/Check already uses Alt\+K/)).toBeTruthy();
      await press("Save");
      await press("Remove Check");
      expect(readSavedSetting("keyboard.shortcuts")).toEqual(keys);
    });

    test("a full setting explains why a new shortcut cannot be saved", async () => {
      const { user, panel, press } = await openCommands();
      act(() =>
        writeSavedSetting(
          "keyboard.shortcuts",
          Object.fromEntries(Array.from({ length: 64 }, (_, i) => ["saved." + i, "Alt+J"])),
        ),
      );
      await press("Add command");
      await press("Shortcut");
      await user.keyboard("{Control>}{Shift>}u{/Shift}{/Control}");
      expect(panel.getByRole("alert").textContent).toContain("Reset one");
      expect(panel.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
    });

    test("a refused command save keeps the draft for retry with the updated list", async () => {
      const { source, user, panel, press, save } = await openCommands();
      await press("Add command");
      await user.type(panel.getByLabelText("Name"), "Build");
      await user.type(panel.getByLabelText("Command"), "make");
      save.mockResolvedValueOnce(failed("Commands changed."));
      await press("Save");
      expect(panel.getByRole("alert").textContent).toBe("Commands changed.");
      const test = { name: "Test", line: "make test" };
      act(() => source.put({ projects: [{ ...project("a", "Alpha"), commands: [test] }] }));
      await press("Save");
      expect(save).toHaveBeenLastCalledWith("a", {
        expectedCommands: [
          { ...test, setup: false, waitForSetup: false, cleanup: false, page: null },
        ],
        commands: [
          { ...test, setup: false, waitForSetup: false, cleanup: false, page: null },
          {
            name: "Build",
            line: "make",
            setup: false,
            waitForSetup: false,
            cleanup: false,
            page: null,
          },
        ],
      });
    });

    test("a command being added survives losing the connection", async () => {
      const { source, user, panel, press, save } = await openCommands();
      await press("Add command");
      await user.type(panel.getByLabelText("Name"), "Build");
      await user.type(panel.getByLabelText("Command"), "make");
      const connection = vi.spyOn(source, "getConnection").mockReturnValue({
        source: "server",
        state: { state: "connecting", ...onLocal },
        machine: "Computer",
        live: false,
        tooOld: false,
      });
      const refresh = () => act(() => source.put({ projects: [project("a", "Alpha")] }));
      refresh();
      expect(screen.queryByRole("region", { name: "Commands" })).toBeNull();
      connection.mockRestore();
      refresh();
      await press("Save");
      expect(save).toHaveBeenCalledWith("a", {
        expectedCommands: [],
        commands: [
          {
            name: "Build",
            line: "make",
            setup: false,
            waitForSetup: false,
            cleanup: false,
            page: null,
          },
        ],
      });
    });

    test("saving an edit cannot restore a command changed or removed elsewhere", async () => {
      const { source, user, panel, press, save } = await openCommands();
      const change = (name: string, line: string) =>
        act(() =>
          source.put({ projects: [{ ...project("a", "Alpha"), commands: [{ name, line }] }] }),
        );
      change("Build", "make");
      await press("Edit Build");
      const keys = { [folderCommandId("local", "Build")]: "Alt+J" };
      act(() => writeSavedSetting("keyboard.shortcuts", keys));
      await press("Shortcut");
      await user.keyboard("{Backspace}");
      await user.type(panel.getByLabelText("Command"), " all");
      act(() => source.put({ projects: [project("a", "Alpha")] }));
      await press("Save");
      expect(save).not.toHaveBeenCalled();
      expect(panel.getByRole("alert").textContent).toBe("This command changed or was removed.");
      expect(readSavedSetting("keyboard.shortcuts")).toEqual(keys);
      await user.type(panel.getByLabelText("Name"), " all");
      change("Build", "other build");
      await press("Save");
      expect(save).not.toHaveBeenCalled();
      change("Test", "make test");
      await press("Save");
      expect(save).not.toHaveBeenCalled();
    });

    test("Commands adds, edits and removes a line in this folder only", async () => {
      const { user, panel, press, save } = await openCommands();
      await press("Add command");
      await user.type(panel.getByLabelText("Name"), "Build");
      await user.type(panel.getByLabelText("Command"), "make");
      await press("Save");
      expect(save).toHaveBeenCalledWith("a", {
        expectedCommands: [],
        commands: [
          {
            name: "Build",
            line: "make",
            setup: false,
            waitForSetup: false,
            cleanup: false,
            page: null,
          },
        ],
      });
      await press("Edit Build");
      await user.type(panel.getByLabelText("Command"), " all");
      await press("Save");
      expect(await panel.findByText("make all")).toBeTruthy();
      await press("Remove Build");
      expect(save).toHaveBeenLastCalledWith("a", {
        expectedCommands: [
          {
            name: "Build",
            line: "make all",
            setup: false,
            waitForSetup: false,
            cleanup: false,
            page: null,
          },
        ],
        commands: [],
      });
    });
    test("the page of a command is saved, changed and cleared", async () => {
      const { user, panel, press, save } = await openCommands();
      const field = () => panel.getByLabelText<HTMLInputElement>("Page");
      await press("Add command");
      await user.type(panel.getByLabelText("Name"), "Dev");
      await user.type(panel.getByLabelText("Command"), "make dev");
      await user.type(field(), "5173");
      await press("Save");
      const dev = {
        name: "Dev",
        line: "make dev",
        setup: false,
        waitForSetup: false,
        cleanup: false,
        page: "http://localhost:5173/",
      };
      expect(save).toHaveBeenLastCalledWith("a", { expectedCommands: [], commands: [dev] });
      expect(await panel.findByText("localhost:5173")).toBeTruthy();

      await press("Edit Dev");
      expect(field().value).toBe("localhost:5173");
      await user.type(field(), "/admin");
      await press("Save");
      const admin = { ...dev, page: "http://localhost:5173/admin" };
      expect(save).toHaveBeenLastCalledWith("a", { expectedCommands: [dev], commands: [admin] });
      expect(await panel.findByText("localhost:5173/admin")).toBeTruthy();

      await press("Edit Dev");
      await user.clear(field());
      await press("Save");
      expect(save).toHaveBeenLastCalledWith("a", {
        expectedCommands: [admin],
        commands: [{ ...dev, page: null }],
      });
      await waitFor(() => expect(panel.queryByText(/localhost/)).toBeNull());
    });

    test("a page that changed elsewhere while the form was open is not overwritten", async () => {
      const { source, user, panel, press, save } = await openCommands();
      const dev = {
        name: "Dev",
        line: "make dev",
        setup: false,
        waitForSetup: false,
        cleanup: false,
        page: "http://localhost:5173/",
      };
      const put = (...commands: SavedCommand[]) =>
        act(() => source.put({ projects: [{ ...project("a", "Alpha"), commands }] }));
      put(dev);
      await press("Edit Dev");
      await user.type(panel.getByLabelText("Command"), " all");
      const newer = { ...dev, page: "http://localhost:3000/" };
      put(newer);
      await press("Save");
      expect(save).not.toHaveBeenCalled();
      expect(panel.getByRole("alert").textContent).toBe("This command changed or was removed.");
      expect(panel.getByLabelText<HTMLInputElement>("Command").value).toBe("make dev all");

      await press("Cancel");
      await press("Edit Dev");
      const docs = { name: "Docs", line: "make docs" };
      put(newer, {
        ...docs,
        setup: false,
        waitForSetup: false,
        cleanup: false,
        page: "http://localhost:4000/",
      });
      await user.type(panel.getByLabelText("Command"), " all");
      await press("Save");
      expect(save).toHaveBeenLastCalledWith("a", {
        expectedCommands: [
          newer,
          {
            ...docs,
            setup: false,
            waitForSetup: false,
            cleanup: false,
            page: "http://localhost:4000/",
          },
        ],
        commands: [
          { ...newer, line: "make dev all" },
          {
            ...docs,
            setup: false,
            waitForSetup: false,
            cleanup: false,
            page: "http://localhost:4000/",
          },
        ],
      });
    });

    test("a page on another computer is refused on saving, and the draft stays", async () => {
      const { user, panel, press, save } = await openCommands();
      await press("Add command");
      await user.type(panel.getByLabelText("Name"), "Dev");
      await user.type(panel.getByLabelText("Command"), "make dev");
      const field = panel.getByLabelText<HTMLInputElement>("Page");
      await user.type(field, "example.com:5173");
      await press("Save");
      expect(save).not.toHaveBeenCalled();
      expect(panel.getByRole("alert").textContent).toBe(
        "The page takes a port or an address on this session’s computer.",
      );
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(field.value).toBe("example.com:5173");
      expect(panel.getByLabelText<HTMLInputElement>("Command").value).toBe("make dev");
      await user.clear(field);
      expect(field.getAttribute("aria-invalid")).toBe("false");
      expect(panel.queryByRole("alert")).toBeNull();
    });

    test("cleanup transfers only on Save and a changed line needs approval", async () => {
      const { source, user, panel, press, save } = await openCommands();
      const dev = {
        name: "Dev",
        line: "make dev",
        page: "http://localhost:5173/",
        setup: true,
        waitForSetup: true,
        cleanup: true,
      };
      const stop = {
        name: "Stop",
        line: "make stop",
        page: null,
        setup: false,
        waitForSetup: false,
        cleanup: false,
      };
      act(() =>
        source.put({
          projects: [
            { ...project("a", "Alpha"), commands: [dev, { name: stop.name, line: stop.line }] },
          ],
        }),
      );
      expect(panel.getByText("Cleanup")).toBeTruthy();
      const toggle = () =>
        panel.getByRole("switch", { name: "Run in the worktree when archiving" });
      await press("Edit Stop");
      expect(toggle().getAttribute("aria-checked")).toBe("false");
      await user.click(toggle());
      expect(panel.getByText(/replaces Dev/)).toBeTruthy();
      await press("Cancel");
      expect(save).not.toHaveBeenCalled();
      await press("Edit Stop");
      await user.click(toggle());
      await press("Save");
      expect(save).toHaveBeenCalledWith("a", {
        expectedCommands: [dev, stop],
        commands: [
          { ...dev, cleanup: false },
          { ...stop, cleanup: true },
        ],
      });
      await press("Edit Stop");
      expect(toggle().getAttribute("aria-checked")).toBe("true");
      await user.type(panel.getByLabelText("Command"), " all");
      expect(toggle().getAttribute("aria-checked")).toBe("false");
      expect(panel.getByText(/cleanup again to approve/)).toBeTruthy();
      await press("Save");
      await waitFor(() => expect(panel.queryByText("Cleanup")).toBeNull());
    });

    test("review the whole line, transfer setup on Save and approve edits separately", async () => {
      const { source, user, panel, press, save } = await openCommands();
      const dev = {
        name: "Dev",
        line: "make dev",
        page: "http://localhost:5173/",
        setup: true,
        waitForSetup: true,
        cleanup: false,
      };
      act(() => source.put({ projects: [{ ...project("a", "Alpha"), commands: [dev] }] }));
      expect(panel.getByText("Setup")).toBeTruthy();
      await press("Add command");
      const toggle = () => panel.getByRole("switch", { name: "Run when creating a worktree" });
      const wait = () =>
        panel.getByRole("switch", { name: "Wait for setup before starting the agent" });
      expect(toggle().getAttribute("aria-checked")).toBe("false");
      expect(wait().getAttribute("aria-checked")).toBe("false");
      expect(wait().hasAttribute("data-disabled")).toBe(true);
      await user.type(panel.getByLabelText("Name"), "Install");
      const line = "make install --prefix=local";
      await user.type(panel.getByLabelText("Command"), line);
      expect(panel.getByText(line).tagName).toBe("CODE");
      await user.click(toggle());
      expect(panel.getByText(/agent starts alongside/)).toBeTruthy();
      await user.click(wait());
      expect(panel.getByText(/agent waits until/)).toBeTruthy();
      expect(panel.getByText(/stop Dev from running automatically/)).toBeTruthy();
      expect(save).not.toHaveBeenCalled();
      await press("Save");
      const manual = { ...dev, setup: false, waitForSetup: false };
      const install = {
        name: "Install",
        line,
        page: null,
        setup: true,
        waitForSetup: true,
        cleanup: false,
      };
      expect(save).toHaveBeenLastCalledWith("a", {
        expectedCommands: [dev],
        commands: [manual, install],
      });
      await press("Edit Install");
      expect(toggle().getAttribute("aria-checked")).toBe("true");
      await user.type(panel.getByLabelText("Command"), " all");
      expect(toggle().getAttribute("aria-checked")).toBe("false");
      expect(wait().getAttribute("aria-checked")).toBe("false");
      expect(wait().hasAttribute("data-disabled")).toBe(true);
      expect(panel.getByText(/approve the changed command/)).toBeTruthy();
      await user.click(toggle());
      await press("Save");
      const changed = { ...install, line: line + " all", waitForSetup: false };
      expect(save).toHaveBeenLastCalledWith("a", {
        expectedCommands: [manual, install],
        commands: [manual, changed],
      });
      await press("Edit Install");
      await user.click(toggle());
      await press("Save");
      expect(save).toHaveBeenLastCalledWith("a", {
        expectedCommands: [manual, changed],
        commands: [manual, { ...changed, setup: false }],
      });
      await waitFor(() => expect(panel.queryByText("Setup")).toBeNull());
    });

    test("a setup server without waiting still gets approval but no waiting field", async () => {
      const { source, panel, press, save } = await openCommands();
      vi.spyOn(source, "getConnection").mockReturnValue({
        source: "server",
        state: connectedState(1, "1", ["folder-commands", "worktree-setup"]),
        machine: "Computer",
        live: true,
        tooOld: false,
      });
      const command = { name: "Dev", line: "make dev", setup: true };
      act(() => source.put({ projects: [{ ...project("a", "Alpha"), commands: [command] }] }));
      await press("Edit Dev");
      expect(panel.queryByRole("switch", { name: /Wait for setup/ })).toBeNull();
      expect(panel.queryByRole("switch", { name: /when archiving/ })).toBeNull();
      await press("Save");
      expect(save).toHaveBeenCalledWith("a", { commands: [command], expectedCommands: [command] });
    });

    test("without command-pages there is no page, and none is sent", async () => {
      const { source, user, panel, press, save } = await openCommands();
      vi.spyOn(source, "getConnection").mockReturnValue({
        source: "server",
        state: connectedState(1, "1", ["folder-commands"]),
        machine: "Computer",
        live: true,
        tooOld: false,
      });
      const dev = { name: "Dev", line: "make dev" };
      const saved = { ...dev, page: "http://localhost:5173/" };
      act(() => source.put({ projects: [{ ...project("a", "Alpha"), commands: [saved] }] }));
      expect(panel.queryByText("localhost:5173")).toBeNull();
      await press("Edit Dev");
      expect(panel.queryByLabelText("Page")).toBeNull();
      expect(panel.queryByRole("switch")).toBeNull();
      await user.type(panel.getByLabelText("Command"), " all");
      await press("Save");
      expect(save).toHaveBeenLastCalledWith("a", {
        expectedCommands: [dev],
        commands: [{ ...dev, line: "make dev all" }],
      });
    });

    test("Variables changes the project's variables through the source", async () => {
      const { user, source, dialog, open } = await openAlpha();
      const save = vi.spyOn(source, "setProjectVariables");
      const secret = vi.spyOn(source, "setProjectSecret");
      await open();
      await user.click(await screen.findByRole("menuitemcheckbox", { name: "Variables" }));
      const panel = await within(dialog).findByRole("group", { name: "Variables" });
      expect(within(panel).getByText("OPENROUTER_API_KEY")).toBeTruthy();
      expect(within(panel).getByText("Saved")).toBeTruthy();
      await user.click(within(panel).getByRole("button", { name: "Add variable" }));
      const form = within(panel).getByRole("form", { name: "New variable" });
      await user.click(within(form).getByLabelText("Name"));
      await user.paste("API_BASE");
      await user.click(within(form).getByRole("switch", { name: "Secret" }));
      await user.click(within(form).getByLabelText("Value"));
      await user.paste("https://example.test");
      await user.click(within(form).getByRole("button", { name: "Save" }));
      expect(save).toHaveBeenCalledExactlyOnceWith(
        "a",
        [
          { name: "OPENROUTER_API_KEY", secret: true },
          { name: "API_BASE", value: "https://example.test" },
        ],
        ["API_BASE"],
      );
      expect(await within(panel).findByText("https://example.test")).toBeTruthy();
      await user.click(within(panel).getByRole("button", { name: "Remove OPENROUTER_API_KEY" }));
      expect(secret).toHaveBeenCalledExactlyOnceWith("a", "OPENROUTER_API_KEY", null);
      await waitFor(() => expect(within(panel).queryByText("OPENROUTER_API_KEY")).toBeNull());
    });

    async function showVariables(env: AgentVariable[]) {
      const source = createMockSource({
        projects: [{ ...project("a", "Alpha"), env }],
        sessions: [],
      });
      const { user } = renderApp({ source });
      const dialog = await showProjects();
      await user.click(within(dialog).getByRole("button", { name: "Actions for Alpha" }));
      await user.click(await screen.findByRole("menuitemcheckbox", { name: "Variables" }));
      const panel = within(await within(dialog).findByRole("group", { name: "Variables" }));
      return { source, user, panel };
    }

    test("a variable's name and value stay unchanged while saving", async () => {
      const { source, user, panel } = await showVariables([{ name: "MODE", value: "old" }]);
      const reply = deferred<void>();
      const save = source.setProjectVariables;
      vi.spyOn(source, "setProjectVariables").mockImplementationOnce(async (...args) => {
        await reply.promise;
        return save(...args);
      });
      await user.click(panel.getByRole("button", { name: "Edit MODE" }));
      const value = panel.getByLabelText<HTMLInputElement>("Value");
      const name = panel.getByLabelText<HTMLInputElement>("Name");
      await user.clear(value);
      await user.type(value, "new");
      await user.click(panel.getByRole("button", { name: "Save" }));
      await user.type(value, "er");
      await user.type(name, "_NEXT");
      expect([value.value, name.value]).toEqual(["new", "MODE"]);
      await act(async () => reply.resolve());
      expect(panel.queryByRole("form")).toBeNull();
      expect(panel.getByText("new")).toBeTruthy();
    });

    test("a secret is kept until the value in its place is saved", async () => {
      const { source, user, panel } = await showVariables([{ name: "API_TOKEN", secret: true }]);
      const env = () => source.getState()?.projects[0]?.env;
      const secret = () => panel.getByRole("switch", { name: "API_TOKEN is secret" });
      await user.click(secret());
      await user.click(panel.getByRole("button", { name: "Cancel" }));
      expect(env()).toEqual([{ name: "API_TOKEN", secret: true }]);

      const setSecret = vi.spyOn(source, "setProjectSecret");
      await user.click(secret());
      await user.click(panel.getByLabelText("Value"));
      await user.paste("plain");
      await user.click(panel.getByRole("button", { name: "Save" }));
      expect(await panel.findByText("plain")).toBeTruthy();
      expect(env()).toEqual([{ name: "API_TOKEN", value: "plain" }]);
      expect(setSecret).toHaveBeenCalledExactlyOnceWith("a", "API_TOKEN", null);
    });

    async function renameAsSecret() {
      const variables = await showVariables([{ name: "OLD", value: "plain" }]);
      const { user, panel } = variables;
      await user.click(panel.getByRole("switch", { name: "OLD is secret" }));
      fireEvent.change(panel.getByLabelText("Name"), { target: { value: "NEW" } });
      return variables;
    }

    test("keeps the original when saving a renamed secret fails", async () => {
      const { source, user, panel } = await renameAsSecret();
      vi.spyOn(source, "setProjectSecret").mockResolvedValue(failed("The disk is full."));
      await user.click(panel.getByRole("button", { name: "Save" }));
      expect((await panel.findByRole("alert")).textContent).toBe("The disk is full.");
      expect(source.getState()?.projects[0]?.env).toEqual([{ name: "OLD", value: "plain" }]);
    });

    test("skips cleanup when the server replaced the plain variable", async () => {
      const { source, user, panel } = await renameAsSecret();
      vi.spyOn(source, "setProjectSecret").mockResolvedValue({ ok: true, value: "replaced" });
      const save = vi.spyOn(source, "setProjectVariables");
      await user.click(panel.getByRole("button", { name: "Save" }));
      expect(panel.queryByRole("form")).toBeNull();
      expect(save).not.toHaveBeenCalled();
    });

    test("keeps the renamed secret in the full list when removing the original", async () => {
      const { source, user, panel } = await renameAsSecret();
      const secret = vi.spyOn(source, "setProjectSecret");
      const save = vi.spyOn(source, "setProjectVariables");
      await user.click(panel.getByRole("button", { name: "Save" }));
      expect(secret).toHaveBeenCalledExactlyOnceWith("a", "NEW", "plain", "OLD");
      expect(secret).toHaveBeenCalledBefore(save);
      expect(save).toHaveBeenCalledExactlyOnceWith("a", [{ name: "NEW", secret: true }], ["OLD"]);
      expect(source.getState()?.projects[0]?.env).toEqual([{ name: "NEW", secret: true }]);
    });

    test("says both variables remain when removing the original fails", async () => {
      const { source, user, panel } = await renameAsSecret();
      vi.spyOn(source, "setProjectVariables").mockResolvedValue(failed("The disk is full."));
      await user.click(panel.getByRole("button", { name: "Save" }));
      expect((await panel.findByRole("alert")).textContent).toContain("NEW was saved");
      expect(source.getState()?.projects[0]?.env).toEqual([
        { name: "OLD", value: "plain" },
        { name: "NEW", secret: true },
      ]);
    });

    test("names the variables it renames and removes", async () => {
      const { source, user, panel } = await showVariables([
        { name: "API_BASE", value: "x" },
        { name: "API_REGION", value: "north" },
      ]);
      const save = vi.spyOn(source, "setProjectVariables");
      await user.click(panel.getByRole("button", { name: "Edit API_BASE" }));
      const name = panel.getByLabelText("Name");
      await user.clear(name);
      await user.click(name);
      await user.paste("API_URL");
      await user.click(panel.getByRole("button", { name: "Save" }));
      const region = { name: "API_REGION", value: "north" };
      const url = { name: "API_URL", value: "x" };
      expect(save).toHaveBeenLastCalledWith("a", [url, region], ["API_BASE", "API_URL"]);
      await user.click(await panel.findByRole("button", { name: "Remove API_REGION" }));
      expect(save).toHaveBeenLastCalledWith("a", [url], ["API_REGION"]);
    });

    test("removing the variable being edited closes its editor", async () => {
      const { user, panel } = await showVariables([{ name: "A", value: "old" }]);
      await user.click(panel.getByRole("button", { name: "Edit A" }));
      fireEvent.change(panel.getByLabelText("Value"), { target: { value: "new" } });
      await user.click(panel.getByRole("button", { name: "Remove A" }));
      expect(panel.queryByRole("button", { name: "Save" })).toBeNull();
    });

    test("keeps the draft if another app removes the variable", async () => {
      const { source, user, panel } = await showVariables([{ name: "A", value: "old" }]);
      await user.click(panel.getByRole("button", { name: "Edit A" }));
      fireEvent.change(panel.getByLabelText("Value"), { target: { value: "new" } });
      await act(async () => {
        await source.setProjectVariables("a", [], ["A"]);
      });
      const save = vi.spyOn(source, "setProjectVariables");
      await user.click(panel.getByRole("button", { name: "Save" }));
      expect(save).not.toHaveBeenCalled();
      expect(panel.getByRole("alert").textContent).toContain("A was removed");
      expect(panel.getByDisplayValue("new")).toBeTruthy();
    });

    test("says why a variable was not removed", async () => {
      const { source, user, panel } = await showVariables([{ name: "API_BASE", value: "x" }]);
      vi.spyOn(source, "setProjectVariables").mockResolvedValue(failed("The disk is full."));
      await user.click(panel.getByRole("button", { name: "Remove API_BASE" }));
      expect((await panel.findByRole("alert")).textContent).toBe("The disk is full.");
      expect(panel.getByText("API_BASE")).toBeTruthy();
    });

    test("says that MCP preview is unavailable only while its file is open", async () => {
      const source = createMockSource({ projects: [project("a", "Alpha")], sessions: [] });
      vi.spyOn(source, "getState").mockReturnValue({ ...source.getState()!, mcp: undefined });
      const { user } = renderApp({ source });
      const dialog = await showProjects();
      const note = () => within(dialog).queryByText(/^MCP files cannot be read on /);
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
      return within(row).getByRole<HTMLInputElement>("textbox", { name: "Folder name" });
    }

    async function startRename(source: MockSource, name: string) {
      const result = renderApp({ source });
      const dialog = await showProjects();
      const row = rowOf(dialog, name);
      const field = await chooseRename(result.user, row);
      return { ...result, dialog, row, field };
    }

    test("Enter saves a trimmed name, Escape, empty or unchanged text save nothing, focus returns to the row's menu, and moving focus away saves and leaves the focus there", async () => {
      const { source, rename } = setUp();
      const { user, dialog, row, field } = await startRename(source, "Alpha");
      const menu = () => within(row).getByRole("button", { name: /^Actions for / });
      expect(document.activeElement).toBe(field);
      expect(field.value).toBe("Alpha");
      expect([field.selectionStart, field.selectionEnd]).toEqual([0, 5]);

      await user.type(field, "zzz");
      await user.keyboard("{Escape}");
      expect(within(dialog).queryByRole("textbox", { name: "Folder name" })).toBeNull();
      expect(within(dialog).getByText("Alpha")).toBeTruthy();
      expect(screen.getByRole("group", { name: "Folders" })).toBe(dialog);
      await waitFor(() => expect(document.activeElement).toBe(menu()));

      await user.clear(await chooseRename(user, row));
      await user.keyboard("   {Enter}");
      expect(within(dialog).getByText("Alpha")).toBeTruthy();
      await user.clear(await chooseRename(user, row));
      await user.keyboard(" Alpha {Enter}");
      expect(within(dialog).queryByRole("textbox", { name: "Folder name" })).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(menu()));
      expect(rename).not.toHaveBeenCalled();

      await chooseRename(user, row);
      await user.keyboard("  Gamma  {Enter}");
      expect(rename).toHaveBeenCalledExactlyOnceWith("a", "Gamma");
      expect(await within(dialog).findByText("Gamma")).toBeTruthy();
      expect(within(dialog).queryByRole("textbox", { name: "Folder name" })).toBeNull();
      expect(source.getState()!.projects.find((entry) => entry.id === "a")?.name).toBe("Gamma");
      await waitFor(() => expect(document.activeElement).toBe(menu()));

      const again = await chooseRename(user, row);
      await user.clear(again);
      await user.type(again, "Delta");
      await user.tab();
      await waitFor(() => expect(rename).toHaveBeenLastCalledWith("a", "Delta"));
      await within(dialog).findByText("Delta");
      expect(document.activeElement).toBe(
        within(rowOf(dialog, "Delta")).getByRole("combobox", { name: "Trust" }),
      );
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
    await screen.findByRole("group", { name: page === "projects" ? "Folders" : "Worktrees" });
  };

  describe("a project's worktree settings", () => {
    const toggleWorktrees = async (user: ReturnType<typeof renderApp>["user"]) => {
      await user.click(button("Actions for p1"));
      await user.click(await screen.findByRole("menuitemcheckbox", { name: "Worktrees" }));
    };
    const path = (index: number) => input("Ignored path " + index);
    const base = () => screen.getByRole("combobox", { name: "Default base" });

    test("a plain folder on an older server has no Git action", async () => {
      const source = createMockSource({
        projects: [project("p1")],
        sessions: [],
        bases: { p1: null },
      });
      vi.spyOn(source, "getConnection").mockReturnValue({
        source: "server",
        state: connectedState(1),
        live: true,
        tooOld: false,
        machine: "Computer",
      });
      const { user } = renderApp({ source });
      await open("projects");
      await toggleWorktrees(user);
      await within(screen.getByRole("group", { name: "Folders" })).findByText(
        "This folder does not use Git. Sessions work in the folder itself.",
      );
      expect(screen.queryByText("Start Git here")).toBeNull();
    });
    test("a plain folder offers Git and then explains when worktrees are available", async () => {
      const source = createMockSource({
        projects: [project("p1")],
        sessions: [],
        bases: { p1: null },
      });
      const { user } = renderApp({ source });
      await open("projects");
      await toggleWorktrees(user);
      await user.click(button("Start Git here"));
      await screen.findByText("You can use a worktree after the first commit.");
      expect(path(1).value).toBe(".env");
      await user.click(button("Add"));
      expect(path(3).value).toBe("");
      expect(screen.queryByText("Start Git here")).toBeNull();
    });

    test("the sources distinguish a personal folder from a repository worktree", async () => {
      const bases = sampleBases();
      bases.defaults.worktreeByDefaultSource = "personal";
      const source = createMockSource({
        projects: [
          {
            ...project("p1"),
            repositoryDefaults: { icon: "", worktreeByDefault: true, commands: [] },
          },
        ],
        sessions: [],
        bases: { p1: bases },
      });
      const save = vi.spyOn(source, "setWorktreeSettings");
      const { user } = renderApp({ source });
      await open("projects");
      await toggleWorktrees(user);
      expect(await screen.findByText("Icon · whaleshark.json")).toBeTruthy();
      await user.click(await screen.findByText("Work in · Personal"));
      expect(await screen.findByText("✓ Personal · The folder")).toBeTruthy();
      await user.click(screen.getByText("Follow whaleshark.json"));
      expect(save).toHaveBeenCalledWith("p1", { worktreeByDefault: null });
      expect(await screen.findByText("Work in · whaleshark.json")).toBeTruthy();
    });

    test("a folder in a repository keeps its worktree settings without offering Git", async () => {
      const source = createMockSource({
        projects: [project("p1")],
        sessions: [],
        bases: { p1: { ...sampleBases(), insideRepository: true } },
      });
      const { user } = renderApp({ source });
      await open("projects");
      await toggleWorktrees(user);
      await screen.findByText("This folder is inside another Git repository.");
      expect(screen.queryByText("Start Git here")).toBeNull();
      expect(base()).toBeTruthy();
    });

    test.each([
      [1920, 1080],
      [2560, 1440],
      [3840, 2160],
    ])("the selected base shows the branch status first at %d × %d", async (width, height) => {
      const bases = sampleBases();
      bases.current = { branch: null, commit: "abc1234" };
      const source = createMockSource({
        projects: [project("p1")],
        sessions: [],
        bases: { p1: bases },
      });
      const { user } = renderApp({ source, width, height });
      await open("projects");
      await toggleWorktrees(user);
      await user.click(await screen.findByRole("combobox", { name: "Default base" }));
      await user.click(await screen.findByRole("option", { name: "No branch · abc1234" }));
      expect(base().textContent).toBe("No branch · abc1234");
    });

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
      await user.click(path(3));
      await user.paste("config/*.local");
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
  });

  describe("the Worktrees page", () => {
    test.each([false, true])(
      "preparation requires support from the selected computer (%s)",
      async (supported) => {
        const source = createMockSource({ projects: [], sessions: [] });
        vi.spyOn(source, "getConnection").mockReturnValue({
          source: "server",
          state: connectedState(1, "1", supported ? ["worktree-preparation"] : []),
          live: true,
          tooOld: false,
          machine: "Computer",
        });
        const save = vi.spyOn(source, "updateSettings");
        const { user } = renderApp({ source });
        await open("worktrees");
        const toggle = screen.queryByRole("switch", { name: "Prepare worktrees while typing" });
        if (!supported) {
          expect(toggle).toBeNull();
          return;
        }
        expect(toggle?.getAttribute("aria-checked")).toBe("false");
        await user.click(toggle!);
        expect(save).toHaveBeenCalledWith({ prepareWorktrees: true });
      },
    );

    const days = () =>
      screen.getByRole<HTMLInputElement>("textbox", { name: "Suggest worktrees not used for" });
    const sweep = () => screen.getByRole("switch", { name: "Remove merged ones by itself" });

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
      const prefix = input("Fixed word");
      expect(prefix.value).toBe("whaleshark/");
      await user.type(prefix, "..");
      expect(save).not.toHaveBeenCalled();
      await user.tab();
      expect(await screen.findByText(/Use at most 50/)).toBeTruthy();
      expect(prefix.value).toBe("whaleshark/..");
      await user.clear(prefix);
      await user.tab();
      expect(save).toHaveBeenLastCalledWith({ branchPrefix: "", scope: "everywhere" });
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
      const fields = () => [field("Fixed word"), field("Your rules")];
      expect(naming().textContent).toBe("Fixed");
      expect(fields().map((each) => each?.value)).toEqual(["whaleshark/", undefined]);
      await choose("Semantic");
      expect(fields()).toEqual([null, null]);
      expect(screen.getByText(/like feat\/add-search/)).toBeTruthy();
      await choose("Custom");
      expect(fields().map((each) => each?.value)).toEqual([undefined, ""]);
      const text = "Start with the issue number.\nThen a description.";
      await user.click(field("Your rules")!);
      await user.paste(text);
      await user.tab();
      expect(save).toHaveBeenLastCalledWith({ branchInstructions: text, scope: "everywhere" });
      const saves = save.mock.calls.length;
      fireEvent.change(field("Your rules")!, { target: { value: "é".repeat(241) } });
      fireEvent.blur(field("Your rules")!);
      expect(await screen.findByText(/Use at most 480/)).toBeTruthy();
      expect(save).toHaveBeenCalledTimes(saves);
      fireEvent.change(field("Your rules")!, { target: { value: text } });
      fireEvent.blur(field("Your rules")!);
      await choose("Fixed");
      expect(field("Fixed word")!.value).toBe("whaleshark/");
      await choose("Custom");
      expect(field("Your rules")!.value).toBe(text);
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
      expect(screen.getAllByText(/The server on .* is too old for this setting/)).toHaveLength(4);
      expect(screen.queryByRole("textbox", { name: "Suggest worktrees not used for" })).toBeNull();
      expect(sweep().hasAttribute("data-disabled")).toBe(true);
      expect(input("Fixed word").disabled).toBe(true);
    });

    test("days save on blur only when valid, and the sweep sends its boolean alone, following the directory on refusal or change", async () => {
      const { source, user } = renderApp();
      const save = vi.spyOn(source, "updateSettings");
      await open("worktrees");
      const field = days();
      expect(field.value).toBe("14");
      expect(screen.getByText(/never removed for this alone/)).toBeTruthy();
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
      expect(save).toHaveBeenCalledExactlyOnceWith({ worktreeIdleDays: 365, scope: "everywhere" });
      expect(source.getState()?.settings?.worktreeIdleDays).toBe(365);

      const control = sweep();
      expect(control.getAttribute("aria-checked")).toBe("false");
      const description = screen.getByText(/^Once a day/);
      for (const phrase of ["with their branches", "only when everything is committed and pushed"])
        expect(description.textContent?.replace(/\s+/g, " ")).toContain(phrase);
      control.focus();
      await user.keyboard(" ");
      expect(save).toHaveBeenLastCalledWith({ worktreeSweep: true, scope: "everywhere" });
      expect(control.getAttribute("aria-checked")).toBe("true");
      await user.click(control);
      expect(save).toHaveBeenLastCalledWith({ worktreeSweep: false, scope: "everywhere" });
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
  });
});

describe("Windows page", () => {
  describe("port forwarding", () => {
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
    const toggle = () => screen.getByRole("switch", { name: "Allow port forwarding" });

    test("a Linux desktop shows both computer switches when the server offers streams and discovery", async () => {
      const published = {
        ...setting(true),
        data: { ...setting(true).data, discoverSessionPorts: false },
      };
      const { source } = await liveSource({
        entities: [published],
        state: connectedState(1, "1", ["session-servers", "portForwardStreams"]),
      });
      renderApp({ source, desktop: { platform: "linux" } });
      act(() => openSettings("sessions"));
      const discovery = await screen.findByRole("switch", { name: "Find local servers" });
      expect(discovery.getAttribute("aria-checked")).toBe("false");
      expect(toggle().getAttribute("aria-checked")).toBe("true");
    });

    test("Find local servers requires the feature and follows its own computer setting", async () => {
      const published = {
        ...setting(false),
        data: { ...setting(false).data, discoverSessionPorts: true },
      };
      const { source, fake } = await liveSource({
        entities: [published],
        state: connectedState(1, "1", ["session-servers"]),
      });
      const { user } = renderApp({ source, desktop: { platform: "windows" } });
      act(() => openSettings("windows"));
      const discovery = await screen.findByRole("switch", { name: "Find local servers" });
      expect(discovery.getAttribute("aria-checked")).toBe("true");
      expect(toggle().getAttribute("aria-checked")).toBe("false");
      await user.click(discovery);
      expect(fake.requests.find((r) => r.method === "settings.update")?.params).toEqual({
        discoverSessionPorts: false,
      });
      await act(async () => fake.replyTo("settings.update", result({})));
      await act(async () =>
        fake.changed(1, "e1", 1, 2, [
          { ...published, seq: 2, data: { ...published.data, discoverSessionPorts: false } },
        ]),
      );
      expect(discovery.getAttribute("aria-checked")).toBe("false");
      expect(toggle().getAttribute("aria-checked")).toBe("false");
    });

    test("the named machine accepts Space only when its directory publishes a policy, and remains authoritative", async () => {
      const { source, fake } = await liveSource({ entities: [setting()] });
      const { user } = renderApp({ source, desktop: { platform: "windows" } });
      act(() => openSettings("windows"));
      await screen.findByRole("group", { name: "Windows" });
      expect(screen.queryByRole("switch", { name: "Find local servers" })).toBeNull();
      expect((await source.updateSettings({ discoverSessionPorts: true })).ok).toBe(false);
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
