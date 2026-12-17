import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vite-plus/test";
import { commandById, commands } from "../commands/registry";
import { getLayout } from "../layout/layout";
import { getToolsTab } from "../shell/tools-tab";
import { openSession, repositoryOf, startGit, startOpen } from "../test/git";
import { resetCommitDrafts } from "./drafts";
import { createRepository, type MockRepositoryInit } from "./mock-repository";
import type { MockGitSource } from "./mock-source";

afterEach(resetCommitDrafts);

type App = ReturnType<typeof startGit>;

const tools = () => screen.queryByRole("complementary", { name: "Tools" });
const loaded = () => screen.findByRole("button", { name: "Fetch" });
const toolsButton = (name: string) => within(tools()!).getByRole("button", { name });
const commitField = () => within(tools()!).getByRole("textbox", { name: "Commit message" });
const active = () => document.activeElement?.getAttribute("aria-label");
const showGit = "{Control>}{Shift>}g{/Shift}{/Control}";
const actionCalls = (git: { calls: readonly { action: string }[] }) =>
  git.calls.filter(
    (call) =>
      call.action !== "status" &&
      call.action !== "diff" &&
      !["account", "getPullRequest", "refreshPullRequest"].includes(call.action),
  );
const statusReads = (git: MockGitSource) =>
  git.calls.filter((call) => call.action === "status").length;

async function runFromPalette(user: App["user"], title: string) {
  await user.keyboard("{Control>}k{/Control}");
  const input = await screen.findByRole("combobox", { name: "Search commands and sessions" });
  await user.type(input, title);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull());
}

async function showRepository(app: App, change: MockRepositoryInit) {
  app.git.edit("s1", (repo) => Object.assign(repo, createRepository(repositoryOf(change))));
  await app.user.click(toolsButton("Refresh"));
}

async function hidePane(user: App["user"]) {
  await user.click(screen.getByRole("button", { name: "Tools pane" }));
  await waitFor(() => expect(tools()).toBeNull());
}

test("Show Git has the shortcut Ctrl+Shift+G, and the rest have none", () => {
  expect(commandById("git.show").shortcut).toBe("Ctrl+Shift+G");
  const titles = commands.filter((command) => command.id.startsWith("git.")).map((c) => c.title);
  expect(titles).toEqual([
    "Show Git",
    "Git: Refresh",
    "Git: Fetch",
    "Git: Pull",
    "Git: Push",
    "Git: Commit",
    "Git: Publish",
    "Git: Refresh pull request",
    "Git: Open pull request on GitHub",
  ]);
  expect(
    commands.filter((command) => command.id.startsWith("git.") && command.shortcut),
  ).toHaveLength(1);
});

test("Show Git does nothing with no session, then opens the Git tab and focuses the first conflict, the first row, or the view", async () => {
  const app = startGit();
  const { git, user } = app;
  const gitCommands = () => commands.filter((command) => command.id.startsWith("git."));
  expect(gitCommands().map((command) => command.available())).toEqual(Array(9).fill(false));
  await user.keyboard("{Control>}k{/Control}");
  await user.type(await screen.findByRole("combobox"), "git");
  expect(await screen.findByText("No matches for “git”")).toBeTruthy();
  await user.keyboard("{Escape}");
  await user.keyboard(showGit);
  expect(tools()).toBeNull();

  await openSession("s1");
  expect(gitCommands().map((command) => command.available())).toEqual([
    ...Array(6).fill(true),
    false,
    false,
    false,
  ]);
  expect(tools()).toBeNull();
  expect(statusReads(git)).toBe(1);
  await user.keyboard(showGit);
  expect(getLayout().state.tools).toBe(true);
  expect(getToolsTab()).toBe("git");
  await loaded();
  await waitFor(() => expect(active()).toBe("docs/guide.md, modified"));
  expect(document.activeElement!.closest("ul")!.getAttribute("aria-label")).toBe("Staged, 3");
  expect(statusReads(git)).toBe(2);

  await user.click(commitField());
  await user.keyboard(showGit);
  expect(active()).toBe("docs/guide.md, modified");

  await showRepository(app, {
    files: [
      { path: "z.ts", head: "1\n", conflict: "both-modified", worktree: "x\n" },
      { path: "a.ts", head: "1\n", index: "2\n", worktree: "2\n" },
    ],
  });
  await screen.findByRole("button", { name: "z.ts, conflicted, both modified" });
  await user.keyboard(showGit);
  expect(active()).toBe("z.ts, conflicted, both modified");

  await showRepository(app, { files: [] });
  await waitFor(() => expect(within(tools()!).queryByRole("list")).toBeNull());
  await user.keyboard(showGit);
  expect(tools()!.contains(document.activeElement)).toBe(true);
  expect(document.activeElement).not.toBe(document.body);
});

test("from the palette Show Git, Git: Commit, Git: Refresh and Git: Publish open the hidden pane once and focus their place", async () => {
  const { git, user } = startGit({ options: { hold: ["generate"] } });
  await openSession("s1");
  await runFromPalette(user, "Show Git");
  await loaded();
  await waitFor(() => expect(active()).toBe("docs/guide.md, modified"));

  await hidePane(user);
  await runFromPalette(user, "Git: Commit");
  await loaded();
  await waitFor(() => expect(document.activeElement).toBe(commitField()));

  await hidePane(user);
  const hiddenReads = statusReads(git);
  await runFromPalette(user, "Git: Refresh");
  await loaded();
  expect(getLayout().state.tools).toBe(true);
  await waitFor(() => expect(statusReads(git)).toBe(hiddenReads + 1));
  await act(async () => {});
  expect(statusReads(git)).toBe(hiddenReads + 1);

  await user.click(screen.getByRole("button", { name: "docs/guide.md, modified" }));
  await runFromPalette(user, "Git: Commit");
  await waitFor(() => expect(document.activeElement).toBe(commitField()));
  await runFromPalette(user, "Git: Refresh");
  await waitFor(() => expect(statusReads(git)).toBe(hiddenReads + 2));

  await hidePane(user);
  await runFromPalette(user, "Git: Publish");
  const title = await screen.findByRole("textbox", { name: "Title" });
  await waitFor(() => expect(document.activeElement).toBe(title));
  await runFromPalette(user, "Git: Publish");
  await waitFor(() => expect(document.activeElement).toBe(title));
  expect(actionCalls(git)).toStrictEqual([
    { action: "generate", session: "s1", params: { includeChanges: true } },
  ]);
});

test("Fetch, Pull and Push from the palette do what their buttons do, and nothing while another runs or their button is off", async () => {
  const app = await startOpen({ options: { hold: ["fetch"] } });
  const { git, user } = app;
  await loaded();
  await runFromPalette(user, "Git: Fetch");
  await waitFor(() => expect(git.pending()).toHaveLength(1));
  await runFromPalette(user, "Git: Push");
  await act(async () => {});
  expect(actionCalls(git)).toHaveLength(1);
  act(() => git.pending()[0]!.release());
  expect(await screen.findByText("Fetched.")).toBeTruthy();
  git.setHold([]);
  await runFromPalette(user, "Git: Pull");
  expect(await screen.findByText("Already up to date.")).toBeTruthy();
  await runFromPalette(user, "Git: Push");
  expect(await screen.findByText("Pushed main to origin/main.")).toBeTruthy();
  expect(actionCalls(git).map((call) => call.action)).toEqual(["fetch", "pull", "push"]);

  await showRepository(app, { upstream: null, operation: "merge" });
  await waitFor(() => expect(toolsButton("Push").getAttribute("aria-disabled")).toBe("true"));
  await runFromPalette(user, "Git: Pull");
  await runFromPalette(user, "Git: Push");
  await act(async () => {});
  expect(actionCalls(git)).toHaveLength(3);
});

test("with the pane hidden an action waits for the first read, then runs", async () => {
  const { git, user } = startGit();
  git.setHold(["status"]);
  await openSession("s1");
  await runFromPalette(user, "Git: Fetch");
  expect(getLayout().state.tools).toBe(true);
  expect(actionCalls(git)).toEqual([]);
  git.setHold([]);
  act(() => git.pending()[0]!.release());
  expect(await screen.findByText("Fetched.")).toBeTruthy();
  expect(
    git.calls
      .filter((c) => !["account", "getPullRequest", "refreshPullRequest"].includes(c.action))
      .map((c) => c.action),
  ).toEqual(["status", "fetch"]);
});

test("an action does not run if the first read of a pane opened for it fails", async () => {
  const { git, user } = startGit({
    options: { failures: [{ action: "status", code: "x", message: "No status." }] },
  });
  await openSession("s1");
  await runFromPalette(user, "Git: Push");
  expect(await screen.findByText("No status.")).toBeTruthy();
  expect(actionCalls(git)).toEqual([]);
});
