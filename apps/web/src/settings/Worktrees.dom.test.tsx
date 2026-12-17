import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands/registry";
import { readDesktop } from "../desktop/desktop";
import { noMachine } from "../desktop/server";
import { chooseSource } from "../sessions/choose";
import { createMockSource } from "../sessions/mock";
import { folder } from "../sessions/mock-folders";
import { sampleBases } from "../sessions/mock-worktrees";
import { failed, type Outcome } from "../sessions/project-actions";
import { openSettings } from "../shell/overlays";
import { deferred } from "../test/agents";
import { renderApp } from "../test/app";
import { fakeMachines } from "../test/machines";
import { project } from "../test/sessions";
import { connectedState, fakeServer, liveSource, machine, onLocal, result } from "../test/server";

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
    expect(save).toHaveBeenCalledWith("p1", { defaultBase: { kind: "local", branch: "release" } });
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

  test("a delayed switch save reaches a reopened group without losing an edit", async () => {
    const source = createMockSource({ projects: [project("p1")], sessions: [] });
    const pending = deferred<void>();
    const save = source.setWorktreeSettings;
    vi.spyOn(source, "setWorktreeSettings").mockImplementationOnce(async (...args) => {
      await pending.promise;
      return save(...args);
    });
    const { user } = renderApp({ source });
    const toggle = () => screen.getByRole("switch", { name: "Start new sessions in a worktree" });
    await open("projects");
    await toggleWorktrees(user);
    await user.click(toggle());
    await toggleWorktrees(user);
    await toggleWorktrees(user);
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    await user.click(button("Add"));
    await user.type(path(3), "draft");
    await act(async () => pending.resolve());
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(path(3).value).toBe("draft");
    expect(document.activeElement).toBe(path(3));
  });
});

describe("the Worktrees page", () => {
  const days = () =>
    screen.getByRole<HTMLInputElement>("textbox", { name: "Propose worktrees not used for" });
  const sweep = () => screen.getByRole("switch", { name: "Remove merged worktrees automatically" });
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
