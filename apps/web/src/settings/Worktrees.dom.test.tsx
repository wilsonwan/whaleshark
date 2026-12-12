import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import { folder } from "../sessions/mock-folders";
import { sampleBases } from "../sessions/mock-worktrees";
import { failed } from "../sessions/project-actions";
import { openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { project } from "../test/sessions";

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const input = (name: string) => screen.getByRole<HTMLInputElement>("textbox", { name });
const path = (index: number) => input("Ignored path " + index);
const base = () => screen.getByRole("combobox", { name: "Default base" });
const open = async (page: "projects" | "general") => {
  act(() => openSettings(page));
  await screen.findByRole("dialog", { name: page === "projects" ? "Projects" : "General" });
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
  await user.click(button("Worktrees"));
  expect(await screen.findByText("Try later")).toBeTruthy();
  await user.click(button("Try again"));
  expect(base().textContent).toContain("gone");
  await user.click(base());
  await user.click(await screen.findByRole("option", { name: "Automatic" }));
  expect(save).toHaveBeenCalledWith("p1", { defaultBase: null });
  await user.click(base());
  await user.click(await screen.findByRole("option", { name: "release" }));
  expect(save).toHaveBeenCalledWith("p1", { defaultBase: { kind: "local", branch: "release" } });
  await user.click(screen.getByRole("switch", { name: "Start new sessions in a worktree" }));
  expect(save).toHaveBeenCalledWith("p1", { worktreeByDefault: true });
  await user.click(button("Worktrees"));
  await user.click(button("Worktrees"));
  expect(base().textContent).toContain("release");
  await user.keyboard("{Escape}");
  expect((await screen.findByRole("combobox", { name: "Base" })).textContent).toContain("release");
});
test("a copy entry waits for blur, keeps refused text and can be corrected and removed", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  const save = vi.spyOn(source, "setWorktreeSettings");
  const { user } = renderApp({ source });
  await open("projects");
  await user.click(button("Worktrees"));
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
  await user.click(button("Worktrees"));
  await user.click(button("Worktrees"));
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
  await user.click(button("Worktrees"));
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
  await user.click(button("Worktrees"));
  expect(
    await within(screen.getByRole("dialog")).findByText(
      "This project's folder is not in a Git repository",
    ),
  ).toBeTruthy();
  expect(screen.queryByText("Default base")).toBeNull();
});
test("General uses the folder browser without adding a project, and keeps refused paths and prefixes", async () => {
  const source = createMockSource({
    projects: [],
    sessions: [],
    folders: { home: "/home", root: folder({ home: folder({ trees: folder() }) }) },
  });
  const add = vi.spyOn(source, "addProject");
  const save = vi.spyOn(source, "updateSettings");
  const { user } = renderApp({ source });
  await open("general");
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
test("older servers explain both unavailable settings", async () => {
  renderApp({
    source: createMockSource({
      projects: [],
      sessions: [],
      settings: { defaultProjectTrust: "ask", defaultPermissionMode: "auto" },
    }),
  });
  await open("general");
  expect(screen.getAllByText(/setting is unavailable/)).toHaveLength(2);
  expect(input("Branch name prefix").disabled).toBe(true);
});
