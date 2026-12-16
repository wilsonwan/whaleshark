import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { commandById, commands } from "../commands/registry";
import { getLayout } from "../layout/layout";
import { getToolsTab } from "../shell/tools-tab";
import { openSession, repositoryOf, startGit, startOpen } from "../test/git";
import { resetCommitDrafts } from "./drafts";
import type { MockRepositoryInit } from "./mock-repository";

afterEach(resetCommitDrafts);

type App = Awaited<ReturnType<typeof startGit>>;

const tools = () => screen.queryByRole("complementary", { name: "Tools" });
const loaded = () => screen.findByRole("button", { name: "Fetch" });
const actionCalls = (git: { calls: readonly { action: string }[] }) =>
  git.calls.filter(
    (call) =>
      call.action !== "status" &&
      call.action !== "diff" &&
      !["account", "getPullRequest", "refreshPullRequest"].includes(call.action),
  );
const statusReads = (git: { calls: readonly { action: string }[] }) =>
  git.calls.filter((call) => call.action === "status").length;

async function runFromPalette(user: App["user"], title: string) {
  await user.keyboard("{Control>}k{/Control}");
  const input = await screen.findByRole("combobox", { name: "Search commands and sessions" });
  await user.type(input, title);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull());
}

function withSession(change: MockRepositoryInit = {}) {
  return startGit({ repositories: { s1: repositoryOf(change), s2: repositoryOf() } });
}

describe("the commands in the registry", () => {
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

  test("only the general Git commands are available before reading the repository", async () => {
    const { user } = startGit();
    const git = () => commands.filter((command) => command.id.startsWith("git."));
    expect(git().map((command) => command.available())).toEqual(Array(9).fill(false));
    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByRole("combobox"), "git");
    expect(await screen.findByText("No matches for “git”")).toBeTruthy();
    await user.keyboard("{Escape}");
    await openSession("s1");
    expect(git().map((command) => command.available())).toEqual([
      ...Array(6).fill(true),
      false,
      false,
      false,
    ]);
  });
});

describe("Show Git", () => {
  test("with no session open the shortcut does nothing", async () => {
    const { user } = startGit();
    await user.keyboard("{Control>}{Shift>}g{/Shift}{/Control}");
    expect(tools()).toBeNull();
  });

  test("Ctrl+Shift+G opens the tools pane on the Git tab and focuses the file list", async () => {
    const { git, user } = withSession();
    await openSession("s1");
    expect(tools()).toBeNull();
    expect(statusReads(git)).toBe(1);
    await user.keyboard("{Control>}{Shift>}g{/Shift}{/Control}");
    expect(getLayout().state.tools).toBe(true);
    expect(getToolsTab()).toBe("git");
    await loaded();
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("docs/guide.md, modified"),
    );
    expect(document.activeElement!.closest("ul")!.getAttribute("aria-label")).toBe("Staged, 3");
    expect(statusReads(git)).toBe(2);
  });

  test("it moves focus into the file list when the pane is already open", async () => {
    const { user } = await startOpen();
    await loaded();
    await user.click(screen.getByRole("textbox", { name: "Commit message" }));
    await user.keyboard("{Control>}{Shift>}g{/Shift}{/Control}");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("docs/guide.md, modified");
  });

  test("it focuses the first row of Conflicts when there are conflicts", async () => {
    const { user } = await startOpen({
      repositories: {
        s1: repositoryOf({
          files: [
            { path: "z.ts", head: "1\n", conflict: "both-modified", worktree: "x\n" },
            { path: "a.ts", head: "1\n", index: "2\n", worktree: "2\n" },
          ],
        }),
        s2: repositoryOf(),
      },
    });
    await loaded();
    await user.keyboard("{Control>}{Shift>}g{/Shift}{/Control}");
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "z.ts, conflicted, both modified",
    );
  });

  test("it focuses the view when nothing is listed", async () => {
    const { user } = await startOpen({
      repositories: { s1: repositoryOf({ files: [] }), s2: repositoryOf() },
    });
    await loaded();
    await user.keyboard("{Control>}{Shift>}g{/Shift}{/Control}");
    expect(tools()!.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
  });

  test("from the palette it opens the pane and focuses the file list", async () => {
    const { user } = withSession();
    await openSession("s1");
    await runFromPalette(user, "Show Git");
    await loaded();
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("docs/guide.md, modified"),
    );
  });
});

describe("Git: Commit", () => {
  test("opens the tab and focuses the commit message, from the palette", async () => {
    const { user } = withSession();
    await openSession("s1");
    await runFromPalette(user, "Git: Commit");
    await loaded();
    const field = within(tools()!).getByRole("textbox", { name: "Commit message" });
    await waitFor(() => expect(document.activeElement).toBe(field));
  });

  test("focuses the commit message when the pane is already open", async () => {
    const { user } = await startOpen();
    await loaded();
    await runFromPalette(user, "Git: Commit");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(tools()!).getByRole("textbox", { name: "Commit message" }),
      ),
    );
  });
});

describe("Git: Refresh, Fetch, Pull and Push", () => {
  test("Refresh reads the status again", async () => {
    const { git, user } = await startOpen();
    await loaded();
    await runFromPalette(user, "Git: Refresh");
    await waitFor(() => expect(statusReads(git)).toBe(2));
  });

  test("Refresh with the pane hidden shows it, which reads the status once", async () => {
    const { git, user } = withSession();
    await openSession("s1");
    expect(statusReads(git)).toBe(1);
    await runFromPalette(user, "Git: Refresh");
    await loaded();
    expect(getLayout().state.tools).toBe(true);
    expect(statusReads(git)).toBe(2);
  });

  test("Fetch, Pull and Push do what their buttons do", async () => {
    const { git, user } = await startOpen();
    await loaded();
    await runFromPalette(user, "Git: Fetch");
    expect(await screen.findByText("Fetched.")).toBeTruthy();
    await runFromPalette(user, "Git: Pull");
    expect(await screen.findByText("Already up to date.")).toBeTruthy();
    await runFromPalette(user, "Git: Push");
    expect(await screen.findByText("Pushed main to origin/main.")).toBeTruthy();
    expect(actionCalls(git).map((call) => call.action)).toEqual(["fetch", "pull", "push"]);
  });

  test("with the pane hidden an action waits for the first read, then runs", async () => {
    const { git, user } = withSession();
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

  test("an action whose button is disabled does nothing", async () => {
    const { git, user } = await startOpen({
      repositories: {
        s1: repositoryOf({ upstream: null, operation: "merge" }),
        s2: repositoryOf(),
      },
    });
    await loaded();
    await runFromPalette(user, "Git: Pull");
    await runFromPalette(user, "Git: Push");
    await act(async () => {});
    expect(actionCalls(git)).toEqual([]);
  });

  test("an action does nothing while another runs", async () => {
    const { git, user } = await startOpen({ options: { hold: ["fetch"] } });
    await loaded();
    await runFromPalette(user, "Git: Fetch");
    await waitFor(() => expect(git.pending()).toHaveLength(1));
    await runFromPalette(user, "Git: Push");
    await act(async () => {});
    expect(actionCalls(git)).toHaveLength(1);
    act(() => git.pending()[0]!.release());
    await screen.findByText("Fetched.");
  });

  test("an action waits for the first read of a pane opened for it, and does not run if the read fails", async () => {
    const { git, user } = startGit({
      options: { failures: [{ action: "status", code: "x", message: "No status." }] },
    });
    await openSession("s1");
    await runFromPalette(user, "Git: Push");
    expect(await screen.findByText("No status.")).toBeTruthy();
    expect(actionCalls(git)).toEqual([]);
  });
});

test("Git: Publish opens the hidden pane and focuses Title from the palette", async () => {
  const { user, git } = await startOpen({ options: { hold: ["generate"] } });
  await user.click(screen.getByRole("button", { name: "Tools pane" }));
  await runFromPalette(user, "Git: Publish");
  const title = await screen.findByRole("textbox", { name: "Title" });
  await waitFor(() => expect(document.activeElement).toBe(title));
  await runFromPalette(user, "Git: Publish");
  await waitFor(() => expect(document.activeElement).toBe(title));
  expect(actionCalls(git)).toStrictEqual([
    { action: "generate", session: "s1", params: { includeChanges: true } },
  ]);
});
