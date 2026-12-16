import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { errorCode } from "@whaleshark/protocol";
import { resetCommitDrafts } from "./drafts";
import type { MockFile, MockRepositoryInit } from "./mock-repository";
import { sampleGitRepositories } from "./sample-repositories";
import { openSession, repositoryOf, showGitTab, startGit, startOpen } from "../test/git";
import { session } from "../test/sessions";

afterEach(resetCommitDrafts);

const tools = () => screen.getByRole("complementary", { name: "Tools" });
const list = (name: string) => screen.getByRole("list", { name });
const row = (listName: string, name: string) =>
  within(list(listName)).getByRole("button", { name });
const button = (name: string) => within(tools()).getByRole("button", { name });
const text = (value: string) => within(tools()).getByText(value);
const notices = () => tools().textContent;

function openWith(change: MockRepositoryInit) {
  return startOpen({ repositories: { s1: repositoryOf(change), s2: repositoryOf() } });
}

const loaded = () => screen.findByRole("button", { name: "Fetch" });

describe("where the view is", () => {
  test("no scroll area takes a share of the pane as its own maximum height", async () => {
    await startOpen();
    await loaded();
    const percent = /(^|\s)max-h-\[\d+%\]/;
    const scrollers = [...tools().querySelectorAll<HTMLElement>("*")].filter((element) =>
      element.firstElementChild?.className.toString().includes("max-h-[inherit]"),
    );
    expect(scrollers.length).toBeGreaterThan(0);
    expect(scrollers.filter((element) => percent.test(element.className))).toEqual([]);
  });

  test("the tools pane has a Git tab, chosen", async () => {
    startGit();
    await showGitTab();
    expect(screen.getByRole("tab", { name: "Git" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getAllByRole("tab")).toHaveLength(7);
  });

  test("with no session open it says to open one, and reads nothing", async () => {
    const { git } = startGit();
    await showGitTab();
    expect(text("Open a session to see its Git status")).toBeTruthy();
    expect(git.calls).toEqual([]);
  });

  test("with a session open it shows that session's Git state", async () => {
    const { git } = await startOpen({
      repositories: { s1: repositoryOf({ branch: "alpha" }), s2: repositoryOf({ branch: "beta" }) },
    });
    await within(tools()).findByText("alpha");
    expect(git.calls.filter((c) => c.action !== "account").map((c) => c.session)).toEqual([
      "s1",
      "s1",
      "s1",
    ]);
  });

  test("a hidden tools pane reads only the composer's branch until it is shown", async () => {
    const { git } = startGit();
    await openSession("s1");
    expect(git.calls.map((c) => c.action)).toEqual(["status"]);
    expect(await within(screen.getByRole("main")).findByTitle("main")).toBeTruthy();
    await showGitTab();
    await within(tools()).findByText("main");
    expect(git.calls.map((c) => c.action)).toEqual([
      "status",
      "status",
      "getPullRequest",
      "refreshPullRequest",
      "account",
    ]);
  });

  test("when the open session changes it shows the new session's state", async () => {
    await startOpen({
      repositories: { s1: repositoryOf({ branch: "alpha" }), s2: repositoryOf({ branch: "beta" }) },
    });
    await within(tools()).findByText("alpha");
    await openSession("s2");
    await within(tools()).findByText("beta");
    expect(screen.queryByText("alpha")).toBeNull();
    await openSession("s1");
    await within(tools()).findByText("alpha");
  });
});

describe("the branch and the upstream", () => {
  test.each<[string, MockRepositoryInit, string, string]>([
    ["a branch", {}, "main", "origin/main, 1 ahead"],
    ["a detached HEAD", { branch: null }, `Detached at ${"1".repeat(7)}`, "origin/main, 1 ahead"],
    ["a branch with no commit", { head: null, files: [] }, "main", "origin/main, 1 ahead"],
    ["no upstream", { upstream: null }, "main", "No upstream"],
    [
      "an upstream that is level",
      { upstream: { name: "origin/main", ahead: 0, behind: 0 } },
      "main",
      "origin/main, up to date",
    ],
    [
      "an upstream that is ahead and behind",
      { upstream: { name: "origin/main", ahead: 2, behind: 1 } },
      "main",
      "origin/main, 2 ahead, 1 behind",
    ],
    [
      "an upstream that is only behind",
      { upstream: { name: "origin/main", ahead: 0, behind: 3 } },
      "main",
      "origin/main, 3 behind",
    ],
    [
      "an upstream gone from the remote",
      { upstream: { name: "origin/main", gone: true } },
      "main",
      "origin/main is gone from the remote",
    ],
  ])("%s", async (_name, change, branch, upstream) => {
    await openWith(change);
    await loaded();
    expect(text(branch)).toBeTruthy();
    expect(text(upstream)).toBeTruthy();
  });

  test("a branch with no commit says so", async () => {
    await openWith({ head: null, files: [] });
    await loaded();
    expect(text("No commits yet")).toBeTruthy();
  });
});

describe("the notices", () => {
  const agentWorking =
    "The agent is working in this folder. Its changes show here when its turn ends, or when you refresh.";

  test("say the agent is working while its turn runs, and stop when it ends", async () => {
    const { sessions } = await startOpen({
      sessions: [session("s1", { state: "working" }), session("s2")],
    });
    await loaded();
    expect(text(agentWorking)).toBeTruthy();
    act(() => sessions.put({ sessions: [session("s1", { state: "idle" })] }));
    expect(within(tools()).queryByText(agentWorking)).toBeNull();
  });

  test("say the agent is working while it needs the user", async () => {
    const { needing } = await import("../test/sessions");
    await startOpen({ sessions: [needing("s1"), session("s2")] });
    await loaded();
    expect(text(agentWorking)).toBeTruthy();
  });

  test("name an operation in progress", async () => {
    await openWith({ operation: "cherry-pick" });
    await loaded();
    expect(
      text(
        "A cherry-pick is in progress. Commit, pull and push are off until it is finished in a terminal or by the agent.",
      ),
    ).toBeTruthy();
  });

  test("say where the repository is when it is not the session's folder", async () => {
    await openWith({ folder: "/home/dev/code/whaleshark/apps/web" });
    await loaded();
    expect(notices()).toContain("Showing the whole repository at /home/dev/code/whaleshark.");
  });

  test("give the numbers of a truncated list", async () => {
    await openWith({
      report: {
        truncated: true,
        counts: { conflicted: 0, staged: 3, unstaged: 2, untracked: 5226 },
      },
    });
    await loaded();
    expect(text("Showing 5 of 5,231 changed files.")).toBeTruthy();
    expect(list("Changes, 5,228")).toBeTruthy();
  });

  test("show counts as at least when Git's output was cut short", async () => {
    await openWith({
      report: {
        truncated: true,
        complete: false,
        counts: { conflicted: 0, staged: 3, unstaged: 2, untracked: 5226 },
      },
    });
    await loaded();
    expect(text("Showing 5 of 5,231+ changed files.")).toBeTruthy();
    expect(list("Changes, 5,228+")).toBeTruthy();
    expect(list("Staged, 3+")).toBeTruthy();
  });

  test("count the files whose names are not shown", async () => {
    await openWith({ report: { unlisted: 3 } });
    await loaded();
    expect(
      text("3 files whose names are not UTF-8 are not shown. Stage all still takes them."),
    ).toBeTruthy();
  });

  test("keep a list whose files are all beyond the listed ones, with Stage all", async () => {
    await openWith({
      files: [],
      report: { counts: { conflicted: 0, staged: 0, unstaged: 0, untracked: 1 }, unlisted: 1 },
    });
    await loaded();
    expect(within(list("Changes, 1")).queryAllByRole("listitem")).toHaveLength(0);
    expect(button("Stage all").getAttribute("aria-disabled")).toBe("false");
    expect(within(tools()).queryByText("No changes")).toBeNull();
  });

  test("say nothing for a quiet repository", async () => {
    await openWith({});
    await loaded();
    expect(notices()).not.toMatch(/in progress|working|whole repository|Showing|not UTF-8/);
  });
});

describe("the file lists", () => {
  test("hold Staged and Changes with their counts, a file in both, and a rename", async () => {
    await openWith({});
    await loaded();
    expect(
      within(list("Staged, 3"))
        .getAllByRole("button", { name: /, / })
        .map((item) => item.getAttribute("aria-label")),
    ).toEqual([
      "docs/guide.md, modified",
      "src/app.ts, modified",
      "src/new-name.ts, renamed from src/old-name.ts",
    ]);
    expect(
      within(list("Changes, 3"))
        .getAllByRole("button", { name: /, / })
        .map((item) => item.getAttribute("aria-label")),
    ).toEqual(["src/app.ts, modified", "package.json, modified", "notes.txt, untracked"]);
    expect(screen.queryByRole("list", { name: /^Conflicts/ })).toBeNull();
  });

  test("a row shows its letter, its name and its folder, and a rename the old path", async () => {
    await openWith({});
    await loaded();
    const renamed = row("Staged, 3", "src/new-name.ts, renamed from src/old-name.ts");
    expect(within(renamed).getByText("R")).toBeTruthy();
    expect(within(renamed).getByText("new-name.ts")).toBeTruthy();
    expect(within(renamed).getByText("src")).toBeTruthy();
    expect(renamed.textContent).toContain("src/old-name.ts");
    expect(within(row("Changes, 3", "notes.txt, untracked")).getByText("U")).toBeTruthy();
  });

  test("give each kind of change its letter", async () => {
    await openWith({
      files: [
        { path: "added.ts", index: "a\n", worktree: "a\n" },
        { path: "removed.ts", head: "r\n" },
        { path: "missing.ts", head: "m\n", index: "m\n" },
        { path: "changed.ts", head: "1\n", index: "1\n", worktree: "2\n" },
        { path: "untracked.ts", worktree: "u\n" },
        { path: "clash.ts", head: "c\n", conflict: "both-modified", worktree: "x\n" },
      ],
    });
    await loaded();
    const letters = (listName: string) =>
      within(list(listName))
        .getAllByRole("button", { name: /, / })
        .map(
          (item) =>
            `${item.getAttribute("aria-label")}: ${item.querySelector("[aria-hidden]")!.textContent}`,
        );
    expect(letters("Conflicts, 1")).toEqual(["clash.ts, conflicted, both modified: !"]);
    expect(letters("Staged, 2")).toEqual(["added.ts, added: A", "removed.ts, deleted: D"]);
    expect(letters("Changes, 3")).toEqual([
      "changed.ts, modified: M",
      "missing.ts, deleted: D",
      "untracked.ts, untracked: U",
    ]);
  });

  test("a file both staged and not staged has two Show in Changes buttons with different names", async () => {
    await openWith({ files: [{ path: "both.ts", head: "1\n", index: "2\n", worktree: "3\n" }] });
    await loaded();
    const names = screen
      .getAllByRole("button", { name: /^Show .*both\.ts in Changes$/ })
      .map((button) => button.getAttribute("aria-label"));
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
  });

  test("a conflicted row says which kind of conflict it is in its tooltip", async () => {
    const { user } = await openWith({
      files: [{ path: "clash.ts", head: "c\n", conflict: "deleted-by-them" }],
    });
    await loaded();
    await user.hover(row("Conflicts, 1", "clash.ts, conflicted, deleted by them"));
    expect(await screen.findByText("Conflicted: deleted by them")).toBeTruthy();
    expect(within(tools()).queryByRole("button", { name: "Stage all" })).toBeNull();
    expect(
      within(list("Conflicts, 1")).getByRole("button", { name: "Stage clash.ts" }),
    ).toBeTruthy();
  });

  test("an odd name shows as visible codes, never as itself", async () => {
    const path = "odd\nname‮.txt";
    const files: MockFile[] = [{ path, worktree: "x\n" }];
    await openWith({ files });
    await loaded();
    const odd = row("Changes, 1", "odd\\nname[U+202E].txt, untracked");
    expect(odd.textContent).toContain("odd\\nname");
    expect(odd.textContent).not.toContain("\n");
    expect(
      [...odd.querySelectorAll<HTMLElement>("[data-hidden-character]")].map(
        (mark) => mark.dataset.hiddenCharacter,
      ),
    ).toEqual(["U+202E"]);
    expect(
      within(list("Changes, 1")).getByRole("button", { name: "Stage odd\\nname[U+202E].txt" }),
    ).toBeTruthy();
  });

  test("a clean repository omits empty lists", async () => {
    await openWith({ files: [] });
    await loaded();
    expect(within(tools()).queryByText("No changes")).toBeNull();
    expect(within(tools()).queryByRole("list")).toBeNull();
  });

  test("a list holds as many rows as were listed, and the count is the status's", async () => {
    await openWith({
      files: Array.from({ length: 30 }, (_, index) => ({ path: `f${index}.txt`, worktree: "x\n" })),
      report: { counts: { untracked: 5000 } },
    });
    await loaded();
    expect(
      within(list("Changes, 5,000")).getAllByRole("button", { name: /, untracked$/ }),
    ).toHaveLength(30);
  });
});

describe("the states of the view", () => {
  test("loading, until the first read ends", async () => {
    const { git } = await startOpen({ options: { hold: ["status"] } });
    expect(await screen.findByText("Loading the Git status")).toBeTruthy();
    act(() => git.pending()[0]!.release());
    await loaded();
    expect(screen.queryByText("Loading the Git status")).toBeNull();
  });

  test("a folder that is not a repository, with no actions", async () => {
    await startOpen({ repositories: { s1: null, s2: null } });
    expect(await screen.findByText("This folder is not a Git repository.")).toBeTruthy();
    expect(within(tools()).queryByRole("button", { name: "Fetch" })).toBeNull();
    expect(within(tools()).queryByRole("textbox", { name: "Commit message" })).toBeNull();
  });

  test("Git unavailable shows the server's message with Try again", async () => {
    const { git, user } = await startOpen({
      options: {
        failures: [
          {
            action: "status",
            code: errorCode.gitUnavailable,
            message: "Git is not installed.",
            once: true,
          },
        ],
      },
    });
    expect(await screen.findByText("Git is not installed.")).toBeTruthy();
    await user.click(button("Try again"));
    await loaded();
    expect(screen.queryByText("Git is not installed.")).toBeNull();
    expect(git.calls.filter((call) => call.action === "status")).toHaveLength(2);
  });

  test("any other failed read shows its message with Try again", async () => {
    const { user } = await startOpen({
      options: {
        failures: [
          { action: "status", code: errorCode.timedOut, message: "Too slow.", once: true },
        ],
      },
    });
    expect(await screen.findByText("Too slow.")).toBeTruthy();
    await user.click(button("Try again"));
    await loaded();
  });

  test("not connected from the start says so, and shows the status once connected", async () => {
    const { git } = await startOpen({ options: { connected: false } });
    expect(await screen.findByText("Not connected")).toBeTruthy();
    expect(within(tools()).queryByRole("button", { name: "Fetch" })).toBeNull();
    act(() => git.setConnected(true));
    await loaded();
    expect(screen.queryByText("Not connected")).toBeNull();
  });

  test("losing and finding the connection keeps focus where it was", async () => {
    const { git, user } = await startOpen();
    await loaded();
    const field = screen.getByRole("textbox", { name: "Commit message" });
    await user.click(field);
    await user.type(field, "Half a thought");
    act(() => git.setConnected(false));
    await screen.findByText("Not connected");
    expect(document.activeElement).toBe(field);
    act(() => git.setConnected(true));
    await waitFor(() => expect(screen.queryByText("Not connected")).toBeNull());
    expect(document.activeElement).toBe(field);
  });

  test("losing the connection keeps the last status shown, with its actions disabled", async () => {
    const { git } = await startOpen();
    await loaded();
    act(() => git.setConnected(false));
    expect(await screen.findByText("Not connected")).toBeTruthy();
    expect(text("main")).toBeTruthy();
    for (const name of ["Fetch", "Pull", "Push", "Refresh", "Commit", "Stage all", "Unstage all"]) {
      expect(button(name).getAttribute("aria-disabled")).toBe("true");
    }
    expect(button("Stage notes.txt").getAttribute("aria-disabled")).toBe("true");
    act(() => git.setConnected(true));
    await waitFor(() => expect(screen.queryByText("Not connected")).toBeNull());
    expect(button("Fetch").getAttribute("aria-disabled")).toBe("false");
  });
});

describe("the diff", () => {
  const repositories = () => sampleGitRepositories(["s1", "s2"]);

  async function chosen(rowName: string, listName: RegExp | string) {
    const app = await startOpen({ repositories: repositories() });
    await loaded();
    const items = screen.getByRole("list", { name: listName });
    await app.user.click(within(items).getByRole("button", { name: rowName }));
    return app;
  }

  test("shows the lines of the staged side for a staged row, under the path and its counts", async () => {
    await chosen("src/app.ts, modified", /^Staged/);
    const region = await screen.findByRole("region", { name: "Diff of src/app.ts" });
    expect(region.textContent).toContain("app line four, staged");
    expect(region.textContent).not.toContain("app line ten, changed");
    expect(within(tools()).getByText("+1 −1")).toBeTruthy();
  });

  test("shows the unstaged side for a row of Changes", async () => {
    await chosen("src/app.ts, modified", /^Changes/);
    const region = await screen.findByRole("region", { name: "Diff of src/app.ts" });
    expect(region.textContent).toContain("app line ten, changed");
    expect(region.textContent).not.toContain("app line four, staged");
  });

  test("a binary file says so", async () => {
    await chosen("assets/icon.png, untracked", /^Changes/);
    expect(await screen.findByText("Binary file")).toBeTruthy();
  });

  test("a change too large to show says so, with its counts when known", async () => {
    const app = await chosen("data/export.json, modified", /^Changes/);
    expect(await screen.findByText("This change is too large to show here.")).toBeTruthy();
    expect(within(tools()).getByText("+12,000 −3,000")).toBeTruthy();
    await app.user.click(
      within(screen.getByRole("list", { name: /^Changes/ })).getByRole("button", {
        name: "data/dump.sql, untracked",
      }),
    );
    await waitFor(() => expect(within(tools()).queryByText("+12,000 \u22123,000")).toBeNull());
    expect(await screen.findByText("This change is too large to show here.")).toBeTruthy();
    expect(within(tools()).queryByText(/^\+/)).toBeNull();
  });

  test("a file that is not UTF-8 text says so", async () => {
    await chosen("data/notes.txt, modified", /^Changes/);
    expect(
      await screen.findByText("This file is not UTF-8 text, so its lines are not shown."),
    ).toBeTruthy();
  });

  test("a pure rename says it has no changes to its lines", async () => {
    await chosen("src/session-name.ts, renamed from src/old-name.ts", /^Staged/);
    expect(
      await screen.findByText(/Renamed from\s*src\/old-name\.ts, with no changes to its lines\./),
    ).toBeTruthy();
  });

  test("says it is loading until the diff arrives", async () => {
    const { git, user } = await startOpen({ options: { hold: ["diff"] } });
    await loaded();
    await user.click(row("Changes, 3", "package.json, modified"));
    expect(await screen.findByText("Loading the diff")).toBeTruthy();
    act(() => git.pending()[0]!.release());
    expect(await screen.findByRole("region", { name: "Diff of package.json" })).toBeTruthy();
    expect(screen.queryByText("Loading the diff")).toBeNull();
  });

  test("an empty new file says it is empty, not that it has no changes", async () => {
    const { user } = await openWith({ files: [{ path: "empty.txt", worktree: "" }] });
    await loaded();
    await user.click(row("Changes, 1", "empty.txt, untracked"));
    expect(await screen.findByText("An empty file is added.")).toBeTruthy();
    expect(within(tools()).queryByText(/has no changes here now/)).toBeNull();
  });

  test("a file that has no change on its side now says so", async () => {
    const { git, user } = await startOpen();
    await loaded();
    await user.click(row("Changes, 3", "package.json, modified"));
    await screen.findByRole("region", { name: "Diff of package.json" });
    act(() =>
      git.edit("s1", (repo) => {
        repo.files.find((file) => file.path === "package.json")!.worktree = "{}\n";
      }),
    );
    await user.click(button("Refresh"));
    expect(await screen.findByText("package.json has no changes here now.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Diff of package.json" })).toBeNull();
  });

  test("an answer of not found is the same text, not a failure", async () => {
    const { user } = await startOpen({
      options: { failures: [{ action: "diff", code: errorCode.notFound, message: "Gone." }] },
    });
    await loaded();
    await user.click(row("Changes, 3", "package.json, modified"));
    expect(await screen.findByText("package.json has no changes here now.")).toBeTruthy();
    expect(screen.queryByText("Gone.")).toBeNull();
    expect(within(tools()).queryByRole("button", { name: "Try again" })).toBeNull();
  });

  test("a failure shows its message with Try again", async () => {
    const { git, user } = await startOpen();
    await loaded();
    const remove = git.fail({
      action: "diff",
      code: errorCode.gitFailed,
      message: "Git could not diff.",
    });
    await user.click(row("Changes, 3", "package.json, modified"));
    expect(await screen.findByText("Git could not diff.")).toBeTruthy();
    remove();
    await user.click(button("Try again"));
    expect(await screen.findByRole("region", { name: "Diff of package.json" })).toBeTruthy();
  });

  test("is read again after a status read while the row is still listed", async () => {
    const { git, user } = await startOpen();
    await loaded();
    await user.click(row("Changes, 3", "package.json, modified"));
    const region = await screen.findByRole("region", { name: "Diff of package.json" });
    expect(region.textContent).not.toContain("four");
    act(() =>
      git.edit("s1", (repo) => {
        repo.files.find((file) => file.path === "package.json")!.worktree = "{\n  four\n}\n";
      }),
    );
    await user.click(button("Refresh"));
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Diff of package.json" }).textContent).toContain(
        "four",
      ),
    );
  });

  test("shows the path with visible codes", async () => {
    await startOpen({
      repositories: {
        s1: repositoryOf({ files: [{ path: "a\tb.txt", worktree: "x\n" }] }),
        s2: repositoryOf(),
      },
    });
    await loaded();
    const odd = within(screen.getByRole("list", { name: "Changes, 1" })).getByRole("button", {
      name: /^a\\tb\.txt/,
    });
    odd.click();
    expect(await screen.findByRole("region", { name: "Diff of a\\tb.txt" })).toBeTruthy();
    expect(within(tools()).getAllByText(/a\\tb\.txt/).length).toBeGreaterThan(1);
  });
});
