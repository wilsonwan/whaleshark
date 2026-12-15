import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import type { Bases } from "../sessions/data";
import { createMockSource } from "../sessions/mock";
import { folder } from "../sessions/mock-folders";
import { sampleBases } from "../sessions/mock-worktrees";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { openSettings } from "../shell/overlays";
import { deferred } from "../test/agents";
import { renderApp } from "../test/app";
import { project } from "../test/sessions";

const button = (name: string) => {
  const found = screen
    .getAllByRole<HTMLButtonElement>("button", { name })
    .filter((candidate) => !candidate.closest("nav"));
  if (found.length !== 1) throw new Error(`${found.length} buttons named ${name}`);
  return found[0]!;
};
const toggleWorktrees = async (user: ReturnType<typeof renderApp>["user"]) => {
  await user.click(button("Actions for p1"));
  await user.click(await screen.findByRole("menuitemcheckbox", { name: "Worktrees" }));
};
const input = (name: string) => screen.getByRole<HTMLInputElement>("textbox", { name });
const path = (index: number) => input("Ignored path " + index);
const base = () => screen.getByRole("combobox", { name: "Default base" });
const open = async (page: "projects" | "worktrees") => {
  act(() => openSettings(page));
  await screen.findByRole("dialog", { name: page === "projects" ? "Projects" : "Worktrees" });
};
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
  expect(missing.textContent).toBe("gone");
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
  expect((await screen.findByRole("combobox", { name: "Base" })).textContent).toContain("release");
});
test("a copy entry waits for blur, keeps refused text and can be corrected and removed", async () => {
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
});
test("adding stops at thirty entries and removing re-enables it", async () => {
  const bases = sampleBases();
  bases.defaults.copyIgnored = Array.from({ length: 29 }, (_, i) => "file" + i);
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [],
    bases: { p1: bases },
  });
  const { user } = renderApp({ source });
  await open("projects");
  await toggleWorktrees(user);
  await user.click(button("Add"));
  await user.type(path(30), "last");
  await user.tab();
  expect(button("Add").disabled).toBe(true);
  await user.click(button("Remove ignored path 30"));
  expect(button("Add").disabled).toBe(false);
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
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Worktree folder" })).toBeNull());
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
  expect(
    screen
      .getByRole("switch", { name: "Remove merged worktrees automatically" })
      .hasAttribute("data-disabled"),
  ).toBe(true);
  expect(input("Branch name prefix").disabled).toBe(true);
});

test("a blank entry stays local while finished entries and removals are saved", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  const save = vi.spyOn(source, "setWorktreeSettings");
  const { user } = renderApp({ source });
  await open("projects");
  await toggleWorktrees(user);
  await user.click(button("Add"));
  await user.click(button("Remove ignored path 1"));
  expect(save).toHaveBeenCalledExactlyOnceWith("p1", { copyIgnored: [".env.*"] });
  expect(path(2).value).toBe("");
  await user.type(path(1), ".local");
  await user.tab();
  expect(save).toHaveBeenLastCalledWith("p1", { copyIgnored: [".env.*.local"] });
  expect(path(2).value).toBe("");
  await toggleWorktrees(user);
  await toggleWorktrees(user);
  expect(path(1).value).toBe(".env.*.local");
  expect(screen.queryByRole("textbox", { name: "Ignored path 2" })).toBeNull();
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

test("saved ignored paths reveal hidden characters and keep the original on edit", async () => {
  const bases = sampleBases();
  bases.defaults.copyIgnored = ["file\u202ename"];
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [],
    bases: { p1: bases },
  });
  const save = vi.spyOn(source, "setWorktreeSettings");
  const { user } = renderApp({ source });
  await open("projects");
  await toggleWorktrees(user);
  expect(path(1).getAttribute("aria-description")).toBe("file[U+202E]name");
  expect(document.querySelector('[data-hidden-character="U+202E"]')).toBeTruthy();
  await user.type(path(1), "x");
  await user.tab();
  expect(save).toHaveBeenCalledWith("p1", { copyIgnored: ["file\u202enamex"] });
});

test("a saved branch prefix reveals hidden characters and keeps the original on edit", async () => {
  const source = createMockSource({
    projects: [],
    sessions: [],
    settings: {
      defaultProjectTrust: "ask",
      defaultPermissionMode: "auto",
      branchPrefix: "w\u200bs/",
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
  expect(save).toHaveBeenCalledWith({ branchPrefix: "w\u200bs/x" });
});

test("a save during reopening supersedes an older list and refreshes the project default", async () => {
  const bases = sampleBases();
  bases.defaults.worktreeByDefault = true;
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [],
    bases: { p1: bases },
  });
  const saving = deferred<void>();
  const save = source.setWorktreeSettings;
  vi.spyOn(source, "setWorktreeSettings").mockImplementationOnce(async (...args) => {
    await saving.promise;
    return save(...args);
  });
  const { user } = renderApp({ source });
  await screen.findByRole("combobox", { name: "Base" });
  await open("projects");
  await toggleWorktrees(user);
  const toggle = () => screen.getByRole("switch", { name: "Start new sessions in a worktree" });
  await user.click(toggle());
  await toggleWorktrees(user);
  const stale = deferred<Outcome<Bases>>();
  vi.spyOn(source, "listBases").mockReturnValueOnce(stale.promise);
  await toggleWorktrees(user);
  expect(screen.getByText("Loading worktree bases…")).toBeTruthy();
  await act(async () => saving.resolve());
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  await act(async () => stale.resolve(ok(bases)));
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  await user.keyboard("{Escape}");
  const choice = await screen.findByRole("checkbox", { name: "Worktree" });
  expect(choice.getAttribute("aria-checked")).toBe("false");
  expect(choice.hasAttribute("data-disabled")).toBe(false);
});
