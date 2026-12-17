import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vite-plus/test";
import { errorCode } from "@whaleshark/protocol";
import { resetCommitDrafts } from "./drafts";
import { createRepository, type MockFile, type MockRepositoryInit } from "./mock-repository";
import type { MockGitSource } from "./mock-source";
import { sampleGitRepositories } from "./sample-repositories";
import { openSession, repositoryOf, showGitTab, startGit, startOpen } from "../test/git";
import { needing, session } from "../test/sessions";

afterEach(resetCommitDrafts);

const tools = () => screen.getByRole("complementary", { name: "Tools" });
const list = (name: string | RegExp) => screen.getByRole("list", { name });
const row = (listName: string | RegExp, name: string) =>
  within(list(listName)).getByRole("button", { name });
const button = (name: string) => within(tools()).getByRole("button", { name });
const text = (value: string) => within(tools()).getByText(value);
const notices = () => tools().textContent;
const loaded = () => screen.findByRole("button", { name: "Fetch" });
const statusReads = (git: MockGitSource) =>
  git.calls.filter((call) => call.action === "status").map((call) => call.session);
const focusWindow = () => {
  window.dispatchEvent(new Event("focus"));
};
const agentWorking =
  "The agent is working in this folder. Its changes show here when its turn ends, or when you refresh.";

type App = Awaited<ReturnType<typeof startOpen>>;

async function showRepository(app: App, change: MockRepositoryInit) {
  app.git.edit("s1", (repo) => Object.assign(repo, createRepository(repositoryOf(change))));
  await app.user.click(button("Refresh"));
}

test("the Git tab asks for a session; hidden, it reads only the composer's branch; shown, it follows the open session", async () => {
  const { git, user } = startGit({
    repositories: {
      s1: repositoryOf({ branch: "alpha" }),
      s2: repositoryOf({ branch: "beta" }),
      s3: null,
    },
    sessions: [
      session("s1", { title: "Alpha" }),
      session("s2", { title: "Beta" }),
      session("s3", { title: "Gamma" }),
    ],
  });
  const toolsPane = () => screen.getByRole("button", { name: "Tools pane" });
  await showGitTab();
  expect(screen.getByRole("tab", { name: "Git" }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getAllByRole("tab")).toHaveLength(7);
  expect(text("Open a session to see its Git status")).toBeTruthy();
  expect(git.calls).toEqual([]);

  await user.click(toolsPane());
  expect(screen.queryByRole("complementary", { name: "Tools" })).toBeNull();
  await openSession("s1");
  expect(git.calls.map((c) => c.action)).toEqual(["status"]);
  expect(await within(screen.getByRole("main")).findByTitle("alpha")).toBeTruthy();
  act(focusWindow);
  await act(async () => {});
  expect(statusReads(git)).toEqual(["s1", "s1"]);

  await user.click(toolsPane());
  await within(tools()).findByText("alpha");
  expect(git.calls.map((c) => c.action)).toEqual([
    "status",
    "status",
    "status",
    "getPullRequest",
    "refreshPullRequest",
    "account",
  ]);
  expect(git.calls.filter((c) => c.action !== "account").map((c) => c.session)).toEqual([
    "s1",
    "s1",
    "s1",
    "s1",
    "s1",
  ]);

  await openSession("s2");
  await within(tools()).findByText("beta");
  expect(screen.queryByText("alpha")).toBeNull();
  expect(statusReads(git)).toEqual(["s1", "s1", "s1", "s2"]);
  await openSession("s1");
  await within(tools()).findByText("alpha");

  await openSession("s3");
  expect(await screen.findByText("This folder is not a Git repository.")).toBeTruthy();
  expect(within(tools()).queryByRole("button", { name: "Fetch" })).toBeNull();
  expect(within(tools()).queryByRole("textbox", { name: "Commit message" })).toBeNull();
});

test("the status is read again on focus, on reconnecting, at a turn's end, on Refresh, and after a write only when needed", async () => {
  const { git, sessions, user } = await startOpen();
  await loaded();
  expect(statusReads(git)).toHaveLength(1);

  act(focusWindow);
  await waitFor(() => expect(statusReads(git)).toHaveLength(2));

  act(() => git.setConnected(false));
  await screen.findByText("Not connected");
  expect(statusReads(git)).toHaveLength(2);
  act(() => git.setConnected(true));
  await waitFor(() => expect(statusReads(git)).toHaveLength(3));
  await waitFor(() => expect(screen.queryByText("Not connected")).toBeNull());

  act(() => sessions.put({ sessions: [session("s1", { state: "working" })] }));
  expect(await within(tools()).findByText(agentWorking)).toBeTruthy();
  act(() => sessions.put({ sessions: [session("s1", { state: "working", title: "Renamed" })] }));
  expect(statusReads(git)).toHaveLength(3);
  act(() => sessions.put({ sessions: [session("s1", { state: "idle" })] }));
  expect(within(tools()).queryByText(agentWorking)).toBeNull();
  await waitFor(() => expect(statusReads(git)).toHaveLength(4));

  act(() => sessions.put({ sessions: [needing("s1")] }));
  expect(await within(tools()).findByText(agentWorking)).toBeTruthy();
  act(() => sessions.put({ sessions: [session("s1", { state: "idle" })] }));
  await waitFor(() => expect(statusReads(git)).toHaveLength(5));

  await user.click(button("Refresh"));
  await waitFor(() => expect(statusReads(git)).toHaveLength(6));

  await user.click(button("Stage notes.txt"));
  await screen.findByRole("list", { name: "Staged, 4" });
  await user.click(button("Fetch"));
  await screen.findByText("Fetched.");
  expect(statusReads(git)).toHaveLength(6);

  git.omitStatusAfterWrites(true);
  await user.click(button("Unstage notes.txt"));
  await screen.findByRole("list", { name: "Staged, 3" });
  expect(statusReads(git)).toHaveLength(7);
  git.omitStatusAfterWrites(false);

  git.fail({ action: "fetch", code: "x", message: "No." });
  await user.click(button("Fetch"));
  await screen.findByText("No.");
  await waitFor(() => expect(statusReads(git)).toHaveLength(8));
});

test("the status loads once however many reasons come meanwhile, and its header and notices tell its state", async () => {
  const app = await startOpen({ options: { hold: ["status"] } });
  const { git } = app;
  expect(await screen.findByText("Loading the Git status")).toBeTruthy();
  act(focusWindow);
  expect(git.pending()).toHaveLength(1);
  git.setHold([]);
  act(() => git.pending()[0]!.release());
  await loaded();
  expect(screen.queryByText("Loading the Git status")).toBeNull();
  await waitFor(() => expect(statusReads(git)).toHaveLength(2));

  git.setHold(["status"]);
  act(() => {
    focusWindow();
    focusWindow();
    button("Refresh").click();
    focusWindow();
  });
  await waitFor(() => expect(git.pending()).toHaveLength(1));
  expect(statusReads(git)).toHaveLength(3);
  act(() => git.pending()[0]!.release());
  await waitFor(() => expect(git.pending()).toHaveLength(1));
  git.setHold([]);
  act(() => git.pending()[0]!.release());
  await act(async () => {});
  expect(statusReads(git)).toHaveLength(4);
  expect(git.pending()).toHaveLength(0);

  const cases: [MockRepositoryInit, string, string][] = [
    [{}, "main", "origin/main, 1 ahead"],
    [{ branch: null }, `Detached at ${"1".repeat(7)}`, "origin/main, 1 ahead"],
    [{ head: null, files: [] }, "main", "origin/main, 1 ahead"],
    [{ upstream: null }, "main", "No upstream"],
    [{ upstream: { name: "origin/main", ahead: 0, behind: 0 } }, "main", "origin/main, up to date"],
    [
      { upstream: { name: "origin/main", ahead: 2, behind: 1 } },
      "main",
      "origin/main, 2 ahead, 1 behind",
    ],
    [{ upstream: { name: "origin/main", ahead: 0, behind: 3 } }, "main", "origin/main, 3 behind"],
    [
      { upstream: { name: "origin/main", gone: true } },
      "main",
      "origin/main is gone from the remote",
    ],
  ];
  for (const [change, branch, upstream] of cases) {
    await showRepository(app, change);
    await waitFor(() => {
      expect(text(branch)).toBeTruthy();
      expect(text(upstream)).toBeTruthy();
      expect(within(tools()).queryByText("No commits yet") !== null).toBe(change.head === null);
    });
  }

  await showRepository(app, {});
  await waitFor(() => expect(text("origin/main, 1 ahead")).toBeTruthy());
  expect(notices()).not.toMatch(/in progress|working|whole repository|Showing|not UTF-8/);

  await showRepository(app, { operation: "cherry-pick" });
  expect(
    await within(tools()).findByText(
      "A cherry-pick is in progress. Commit, pull and push are off until it is finished in a terminal or by the agent.",
    ),
  ).toBeTruthy();

  await showRepository(app, { folder: "/home/dev/code/whaleshark/apps/web" });
  await waitFor(() =>
    expect(notices()).toContain("Showing the whole repository at /home/dev/code/whaleshark."),
  );

  const counts = { conflicted: 0, staged: 3, unstaged: 2, untracked: 5226 };
  await showRepository(app, { report: { truncated: true, counts } });
  expect(await within(tools()).findByText("Showing 5 of 5,231 changed files.")).toBeTruthy();
  expect(list("Changes, 5,228")).toBeTruthy();

  await showRepository(app, { report: { truncated: true, complete: false, counts } });
  expect(await within(tools()).findByText("Showing 5 of 5,231+ changed files.")).toBeTruthy();
  expect(list("Changes, 5,228+")).toBeTruthy();
  expect(list("Staged, 3+")).toBeTruthy();

  await showRepository(app, { report: { unlisted: 3 } });
  expect(
    await within(tools()).findByText(
      "3 files whose names are not UTF-8 are not shown. Stage all still takes them.",
    ),
  ).toBeTruthy();

  await showRepository(app, {
    files: [],
    report: { counts: { conflicted: 0, staged: 0, unstaged: 0, untracked: 1 }, unlisted: 1 },
  });
  expect(
    within(await screen.findByRole("list", { name: "Changes, 1" })).queryAllByRole("listitem"),
  ).toHaveLength(0);
  expect(button("Stage all").getAttribute("aria-disabled")).toBe("false");
  expect(within(tools()).queryByText("No changes")).toBeNull();
});

test("the file lists name each file, its kind of change and its folder", async () => {
  const app = await startOpen();
  await loaded();
  const labels = (listName: string) =>
    within(list(listName))
      .getAllByRole("button", { name: /, / })
      .map((item) => item.getAttribute("aria-label"));
  expect(labels("Staged, 3")).toEqual([
    "docs/guide.md, modified",
    "src/app.ts, modified",
    "src/new-name.ts, renamed from src/old-name.ts",
  ]);
  expect(labels("Changes, 3")).toEqual([
    "src/app.ts, modified",
    "package.json, modified",
    "notes.txt, untracked",
  ]);
  expect(screen.queryByRole("list", { name: /^Conflicts/ })).toBeNull();
  const renamed = row("Staged, 3", "src/new-name.ts, renamed from src/old-name.ts");
  expect(within(renamed).getByText("R")).toBeTruthy();
  expect(within(renamed).getByText("new-name.ts")).toBeTruthy();
  expect(within(renamed).getByText("src")).toBeTruthy();
  expect(renamed.textContent).toContain("src/old-name.ts");
  expect(within(row("Changes, 3", "notes.txt, untracked")).getByText("U")).toBeTruthy();

  await showRepository(app, {
    files: [
      { path: "added.ts", index: "a\n", worktree: "a\n" },
      { path: "removed.ts", head: "r\n" },
      { path: "missing.ts", head: "m\n", index: "m\n" },
      { path: "changed.ts", head: "1\n", index: "1\n", worktree: "2\n" },
      { path: "untracked.ts", worktree: "u\n" },
      { path: "clash.ts", head: "c\n", conflict: "both-modified", worktree: "x\n" },
    ],
  });
  const letters = (listName: string) =>
    within(list(listName))
      .getAllByRole("button", { name: /, / })
      .map(
        (item) =>
          `${item.getAttribute("aria-label")}: ${item.querySelector("[aria-hidden]")!.textContent}`,
      );
  await screen.findByRole("list", { name: "Conflicts, 1" });
  expect(letters("Conflicts, 1")).toEqual(["clash.ts, conflicted, both modified: !"]);
  expect(letters("Staged, 2")).toEqual(["added.ts, added: A", "removed.ts, deleted: D"]);
  expect(letters("Changes, 3")).toEqual([
    "changed.ts, modified: M",
    "missing.ts, deleted: D",
    "untracked.ts, untracked: U",
  ]);

  await showRepository(app, {
    files: [{ path: "both.ts", head: "1\n", index: "2\n", worktree: "3\n" }],
  });
  const showButtons = await screen.findAllByRole("button", {
    name: /^Show .*both\.ts in Changes$/,
  });
  const names = showButtons.map((item) => item.getAttribute("aria-label"));
  expect(names).toHaveLength(2);
  expect(new Set(names).size).toBe(2);

  const files: MockFile[] = [{ path: "odd\nname‮.txt", worktree: "x\n" }];
  await showRepository(app, { files });
  const odd = await waitFor(() => row("Changes, 1", "odd\\nname[U+202E].txt, untracked"));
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

  await showRepository(app, {
    files: Array.from({ length: 30 }, (_, index) => ({ path: `f${index}.txt`, worktree: "x\n" })),
    report: { counts: { untracked: 5000 } },
  });
  await screen.findByRole("list", { name: "Changes, 5,000" });
  expect(
    within(list("Changes, 5,000")).getAllByRole("button", { name: /, untracked$/ }),
  ).toHaveLength(30);

  await showRepository(app, { files: [] });
  await waitFor(() => expect(within(tools()).queryByRole("list")).toBeNull());
  expect(within(tools()).queryByText("No changes")).toBeNull();

  await showRepository(app, {
    files: [{ path: "clash.ts", head: "c\n", conflict: "deleted-by-them" }],
  });
  await app.user.hover(
    await waitFor(() => row("Conflicts, 1", "clash.ts, conflicted, deleted by them")),
  );
  expect(await screen.findByText("Conflicted: deleted by them")).toBeTruthy();
  expect(within(tools()).queryByRole("button", { name: "Stage all" })).toBeNull();
  expect(within(list("Conflicts, 1")).getByRole("button", { name: "Stage clash.ts" })).toBeTruthy();
});

test("not connected from the start says so; a failed read offers Try again; a lost connection keeps the last status and focus with its actions off", async () => {
  const { git, user } = await startOpen({ options: { connected: false } });
  expect(await screen.findByText("Not connected")).toBeTruthy();
  expect(within(tools()).queryByRole("button", { name: "Fetch" })).toBeNull();
  act(() => git.setConnected(true));
  await loaded();
  expect(screen.queryByText("Not connected")).toBeNull();

  git.fail({
    action: "status",
    code: errorCode.gitUnavailable,
    message: "Git is not installed.",
    once: true,
  });
  const reads = statusReads(git).length;
  await user.click(button("Refresh"));
  expect(await screen.findByText("Git is not installed.")).toBeTruthy();
  await user.click(button("Try again"));
  await loaded();
  expect(screen.queryByText("Git is not installed.")).toBeNull();
  expect(statusReads(git)).toHaveLength(reads + 2);

  const field = screen.getByRole("textbox", { name: "Commit message" });
  await user.click(field);
  await user.type(field, "Half a thought");
  act(() => git.setConnected(false));
  expect(await screen.findByText("Not connected")).toBeTruthy();
  expect(document.activeElement).toBe(field);
  expect(text("main")).toBeTruthy();
  for (const name of ["Fetch", "Pull", "Push", "Refresh", "Commit", "Stage all", "Unstage all"]) {
    expect(button(name).getAttribute("aria-disabled")).toBe("true");
  }
  expect(button("Stage notes.txt").getAttribute("aria-disabled")).toBe("true");
  act(() => git.setConnected(true));
  await waitFor(() => expect(screen.queryByText("Not connected")).toBeNull());
  expect(document.activeElement).toBe(field);
  expect(button("Fetch").getAttribute("aria-disabled")).toBe("false");
});

test("the diff loads, follows the status, fails with Try again, and shows the chosen row's side or why its lines are not shown", async () => {
  const app = await startOpen({ options: { hold: ["diff"] } });
  const { git, user } = app;
  await loaded();
  await user.click(row("Changes, 3", "package.json, modified"));
  expect(await screen.findByText("Loading the diff")).toBeTruthy();
  git.setHold([]);
  act(() => git.pending()[0]!.release());
  const region = await screen.findByRole("region", { name: "Diff of package.json" });
  expect(screen.queryByText("Loading the diff")).toBeNull();
  expect(region.textContent).not.toContain("four");

  const setPackage = (worktree: string) =>
    act(() =>
      git.edit("s1", (repo) => {
        repo.files.find((file) => file.path === "package.json")!.worktree = worktree;
      }),
    );
  setPackage("{\n  four\n}\n");
  await user.click(button("Refresh"));
  await waitFor(() =>
    expect(screen.getByRole("region", { name: "Diff of package.json" }).textContent).toContain(
      "four",
    ),
  );
  const notFound = git.fail({ action: "diff", code: errorCode.notFound, message: "Gone." });
  setPackage("{\n  five\n}\n");
  await user.click(button("Refresh"));
  expect(await screen.findByText("package.json has no changes here now.")).toBeTruthy();
  expect(screen.queryByText("Gone.")).toBeNull();
  expect(within(tools()).queryByRole("button", { name: "Try again" })).toBeNull();
  notFound();
  await user.click(button("Refresh"));
  expect(await screen.findByRole("region", { name: "Diff of package.json" })).toBeTruthy();

  setPackage("{}\n");
  await user.click(button("Refresh"));
  expect(await screen.findByText("package.json has no changes here now.")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Diff of package.json" })).toBeNull();

  const failure = git.fail({
    action: "diff",
    code: errorCode.gitFailed,
    message: "Git could not diff.",
  });
  await user.click(row(/^Changes/, "notes.txt, untracked"));
  expect(await screen.findByText("Git could not diff.")).toBeTruthy();
  failure();
  await user.click(button("Try again"));
  expect(await screen.findByRole("region", { name: "Diff of notes.txt" })).toBeTruthy();

  await showRepository(app, { files: [{ path: "empty.txt", worktree: "" }] });
  await user.click(await waitFor(() => row("Changes, 1", "empty.txt, untracked")));
  expect(await screen.findByText("An empty file is added.")).toBeTruthy();
  expect(within(tools()).queryByText(/has no changes here now/)).toBeNull();

  await showRepository(app, { files: [{ path: "a\tb.txt", worktree: "x\n" }] });
  await user.click(
    await waitFor(() => within(list("Changes, 1")).getByRole("button", { name: /^a\\tb\.txt/ })),
  );
  expect(await screen.findByRole("region", { name: "Diff of a\\tb.txt" })).toBeTruthy();
  expect(within(tools()).getAllByText(/a\\tb\.txt/).length).toBeGreaterThan(1);

  app.git.edit("s1", (repo) =>
    Object.assign(repo, createRepository(sampleGitRepositories(["s1"]).s1!)),
  );
  await user.click(button("Refresh"));
  await screen.findByRole("list", { name: /^Staged/ });
  const choose = (rowName: string, listName: RegExp) => user.click(row(listName, rowName));

  await choose("src/app.ts, modified", /^Staged/);
  const staged = await screen.findByRole("region", { name: "Diff of src/app.ts" });
  expect(staged.textContent).toContain("app line four, staged");
  expect(staged.textContent).not.toContain("app line ten, changed");
  expect(within(tools()).getByText("+1 −1")).toBeTruthy();

  await choose("src/app.ts, modified", /^Changes/);
  await waitFor(() => {
    const region = screen.getByRole("region", { name: "Diff of src/app.ts" });
    expect(region.textContent).toContain("app line ten, changed");
    expect(region.textContent).not.toContain("app line four, staged");
  });

  await choose("assets/icon.png, untracked", /^Changes/);
  expect(await screen.findByText("Binary file")).toBeTruthy();

  await choose("data/export.json, modified", /^Changes/);
  expect(await screen.findByText("This change is too large to show here.")).toBeTruthy();
  expect(within(tools()).getByText("+12,000 −3,000")).toBeTruthy();
  await choose("data/dump.sql, untracked", /^Changes/);
  await waitFor(() => expect(within(tools()).queryByText("+12,000 −3,000")).toBeNull());
  expect(await screen.findByText("This change is too large to show here.")).toBeTruthy();
  expect(within(tools()).queryByText(/^\+/)).toBeNull();

  await choose("data/notes.txt, modified", /^Changes/);
  expect(
    await screen.findByText("This file is not UTF-8 text, so its lines are not shown."),
  ).toBeTruthy();

  await choose("src/session-name.ts, renamed from src/old-name.ts", /^Staged/);
  expect(
    await screen.findByText(/Renamed from\s*src\/old-name\.ts, with no changes to its lines\./),
  ).toBeTruthy();
});
