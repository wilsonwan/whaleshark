import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { errorCode } from "@whaleshark/protocol";
import { afterEach, expect, test } from "vite-plus/test";
import { appFailures } from "../sessions/project-actions";
import { getCommitDraft, resetCommitDrafts } from "./drafts";
import { createRepository, type MockRepositoryInit } from "./mock-repository";
import type { MockGitOptions } from "./mock-source";
import { openSession, repositoryOf, startOpen } from "../test/git";

afterEach(resetCommitDrafts);

const tools = () => screen.getByRole("complementary", { name: "Tools" });
const button = (name: string) => within(tools()).getByRole("button", { name });
const disabled = (name: string) => button(name).getAttribute("aria-disabled") === "true";
const field = () =>
  within(tools()).getByRole<HTMLTextAreaElement>("textbox", { name: "Commit message" });
const loaded = () => screen.findByRole("button", { name: "Fetch" });
const active = () => document.activeElement?.getAttribute("aria-label");
const activeList = () => document.activeElement!.closest("ul")!.getAttribute("aria-label");
const ctrlEnter = "{Control>}{Enter}{/Control}";
const actionCalls = (git: { calls: readonly { action: string }[] }) =>
  git.calls.filter(
    (call) =>
      call.action !== "status" &&
      call.action !== "diff" &&
      !["account", "getPullRequest", "refreshPullRequest"].includes(call.action),
  );

type App = Awaited<ReturnType<typeof start>>;

async function start(change: MockRepositoryInit = {}, options: Partial<MockGitOptions> = {}) {
  const app = await startOpen({
    repositories: { s1: repositoryOf(change), s2: repositoryOf({ branch: "beta" }) },
    options,
  });
  await loaded();
  return app;
}

async function showRepository(app: App, change: MockRepositoryInit) {
  app.git.edit("s1", (repo) => Object.assign(repo, createRepository(repositoryOf(change))));
  await app.user.click(button("Refresh"));
}

async function tooltip(name: string, reason: string) {
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  act(() => button(name).focus());
  expect(await screen.findByText(reason, { selector: ".floating-layer" })).toBeTruthy();
  act(() => button(name).blur());
  await waitFor(() =>
    expect(screen.queryByText(reason, { selector: ".floating-layer" })).toBeNull(),
  );
}

test("a row's Stage and Unstage send its paths, show the status returned and move focus to the next row", async () => {
  const { git, user } = await start();
  await user.click(button("Stage package.json"));
  await waitFor(() => expect(active()).toBe("notes.txt, untracked"));
  await user.click(button("Stage notes.txt"));
  await waitFor(() => expect(active()).toBe("src/app.ts, modified"));
  expect(activeList()).toBe("Changes, 1");
  expect(
    within(screen.getByRole("list", { name: "Staged, 5" })).getByRole("button", {
      name: "notes.txt, added",
    }),
  ).toBeTruthy();
  await user.click(button("Unstage src/new-name.ts"));
  await screen.findByRole("list", { name: "Staged, 4" });
  expect(actionCalls(git)).toEqual([
    { action: "stage", session: "s1", params: { paths: ["package.json"] } },
    { action: "stage", session: "s1", params: { paths: ["notes.txt"] } },
    {
      action: "unstage",
      session: "s1",
      params: { paths: ["src/new-name.ts", "src/old-name.ts"] },
    },
  ]);
});

test("a file in both lists is staged and unstaged by each list's own button, and Stage all and Unstage all send all and move focus", async () => {
  const { git, user } = await start();
  const changes = within(screen.getByRole("list", { name: "Changes, 3" }));
  await user.click(changes.getByRole("button", { name: "Stage src/app.ts" }));
  await screen.findByRole("list", { name: "Changes, 2" });
  const staged = within(screen.getByRole("list", { name: "Staged, 3" }));
  await user.click(staged.getByRole("button", { name: "Unstage src/app.ts" }));
  await screen.findByRole("list", { name: "Staged, 2" });
  await user.click(button("Stage all"));
  await waitFor(() => expect(screen.queryByRole("list", { name: /^Changes/ })).toBeNull());
  expect(screen.getByRole("list", { name: "Staged, 5" })).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(field()));
  await user.click(button("Unstage all"));
  await waitFor(() => expect(screen.queryByRole("list", { name: /^Staged/ })).toBeNull());
  await waitFor(() => expect(active()).toBe("docs/guide.md, modified"));
  expect(activeList()).toBe("Changes, 6");
  expect(actionCalls(git)).toEqual([
    { action: "stage", session: "s1", params: { paths: ["src/app.ts"] } },
    { action: "unstage", session: "s1", params: { paths: ["src/app.ts"] } },
    { action: "stage", session: "s1", params: { all: true } },
    { action: "unstage", session: "s1", params: { all: true } },
  ]);
});

test("the commit box keeps a draft per session, keeps the message on a failure, and commits by Ctrl+Enter or the button", async () => {
  const { git, user } = await start();
  expect(field().tagName).toBe("TEXTAREA");
  expect(disabled("Commit")).toBe(true);
  await user.click(field());
  await user.keyboard(ctrlEnter);
  expect(screen.getByText("Write a commit message")).toBeTruthy();
  await user.type(field(), "  ");
  await user.keyboard(ctrlEnter);
  expect(actionCalls(git)).toEqual([]);
  expect(disabled("Commit")).toBe(true);
  await tooltip("Commit", "Write a commit message");

  await user.clear(field());
  await user.type(field(), "Subject{Enter}Body");
  expect(field().value).toBe("Subject\nBody");
  expect(disabled("Commit")).toBe(false);
  await openSession("s2");
  await within(tools()).findByText("beta");
  expect(field().value).toBe("");
  await user.type(field(), "B");
  await openSession("s1");
  await within(tools()).findByText("main");
  expect(field().value).toBe("Subject\nBody");
  expect(getCommitDraft("s2")).toBe("B");

  git.fail({
    action: "commit",
    code: errorCode.gitFailed,
    message: "The pre-commit hook failed: lint.",
    once: true,
  });
  await user.click(field());
  await user.keyboard(ctrlEnter);
  const failure = await screen.findByText("The pre-commit hook failed: lint.");
  expect(failure.closest("[aria-live=polite]")).toBeTruthy();
  expect(field().closest("div")!.parentElement!.contains(failure)).toBe(true);
  expect(field().value).toBe("Subject\nBody");
  expect(getCommitDraft("s1")).toBe("Subject\nBody");
  expect(disabled("Commit")).toBe(false);

  await user.click(button("Commit"));
  expect(await screen.findByText(/^Committed [0-9a-f]{7}\.$/)).toBeTruthy();
  expect(screen.queryByText("The pre-commit hook failed: lint.")).toBeNull();
  expect(field().value).toBe("");
  expect(getCommitDraft("s1")).toBe("");
  expect(screen.queryByRole("list", { name: /^Staged/ })).toBeNull();
  expect(actionCalls(git)).toEqual([
    { action: "commit", session: "s1", params: { message: "Subject\nBody" } },
    { action: "commit", session: "s1", params: { message: "Subject\nBody" } },
  ]);
});

test("Fetch is always on, and Pull, Push and Commit say why they are off for each state of the repository", async () => {
  const app = await start({ upstream: null });
  const { git, user } = app;
  await user.type(field(), "Work");
  expect(disabled("Pull")).toBe(true);
  await tooltip("Pull", "This branch has no upstream");
  expect(disabled("Push")).toBe(false);

  await showRepository(app, { branch: null });
  await tooltip("Pull", "HEAD is detached");
  await tooltip("Push", "HEAD is detached");

  await showRepository(app, { operation: "rebase" });
  await tooltip("Pull", "A rebase is in progress");

  await showRepository(app, { upstream: null, branch: null, operation: "merge" });
  await waitFor(() => expect(disabled("Push")).toBe(true));
  expect(disabled("Fetch")).toBe(false);

  await showRepository(app, { operation: "merge" });
  await tooltip("Push", "A merge is in progress");
  await tooltip("Commit", "A merge is in progress");

  await showRepository(app, {
    files: [
      { path: "a.txt", head: "1\n", index: "2\n", worktree: "2\n" },
      { path: "b.txt", head: "1\n", conflict: "both-modified", worktree: "x\n" },
    ],
  });
  await tooltip("Commit", "Resolve the conflicts first");

  await showRepository(app, { files: [{ path: "a.txt", worktree: "x\n" }] });
  await tooltip("Commit", "Stage files to commit");
  await user.click(field());
  await user.keyboard(ctrlEnter);
  expect(screen.getByText("Stage files to commit").closest("[aria-live]")).toBeTruthy();
  await user.click(button("Stage a.txt"));
  await screen.findByRole("list", { name: "Staged, 1" });
  await waitFor(() => expect(active()).toBe("a.txt, added"));
  expect(screen.queryByText("Stage files to commit")).toBeNull();
  expect(actionCalls(git)).toEqual([
    { action: "stage", session: "s1", params: { paths: ["a.txt"] } },
  ]);
});

test("the running action shows that it runs, every action is off meanwhile, and Push then says what it pushed", async () => {
  const { git, user } = await start({}, { hold: ["push"] });
  expect(screen.getByText("origin/main, 1 ahead")).toBeTruthy();
  await user.type(field(), "Work");
  await user.click(button("Push"));
  await waitFor(() => expect(git.pending()).toHaveLength(1));
  expect(button("Push").getAttribute("aria-busy")).toBe("true");
  expect(button("Fetch").getAttribute("aria-busy")).toBeNull();
  for (const name of ["Fetch", "Pull", "Push", "Stage all", "Commit"]) {
    expect(disabled(name)).toBe(true);
  }
  expect(disabled("Refresh")).toBe(false);
  await tooltip("Fetch", "Another Git action is running");
  await tooltip("Commit", "Another Git action is running");
  await user.click(button("Stage notes.txt"));
  await user.click(button("Stage all"));
  await user.click(button("Fetch"));
  await user.click(button("Commit"));
  expect(actionCalls(git)).toHaveLength(1);
  act(() => git.pending()[0]!.release());
  expect(await screen.findByText("Pushed main to origin/main.")).toBeTruthy();
  expect(screen.getByText("origin/main, up to date")).toBeTruthy();
  expect(button("Push").getAttribute("aria-busy")).toBeNull();
  expect(disabled("Fetch")).toBe(false);
});

test("Fetch and Pull say what they did, announced politely each time, and Pull shows the new counts", async () => {
  const { user } = await start({ upstream: { name: "origin/main", ahead: 0, behind: 2 } });
  await user.click(button("Fetch"));
  const first = await screen.findByText("Fetched.");
  expect(first.closest("[aria-live=polite]")).toBeTruthy();
  await user.click(button("Fetch"));
  await waitFor(() => expect(screen.getByText("Fetched.")).not.toBe(first));
  expect(first.isConnected).toBe(false);
  expect(screen.getByText("origin/main, 2 behind")).toBeTruthy();
  await user.click(button("Pull"));
  expect(await screen.findByText(/^Pulled to [0-9a-f]{7}\.$/)).toBeTruthy();
  expect(screen.getByText("origin/main, up to date")).toBeTruthy();
  await user.click(button("Pull"));
  expect(await screen.findByText("Already up to date.")).toBeTruthy();
});

test("a failure shows the server's message, leaves focus and the lists as they were, and stays shown when the read after it fails too", async () => {
  const { git, user } = await start();
  git.fail({
    action: "stage",
    code: errorCode.gitBusy,
    message: "Another Git action is running in this folder.",
    once: true,
  });
  await user.click(button("Stage package.json"));
  expect(await screen.findByText("Another Git action is running in this folder.")).toBeTruthy();
  expect(document.activeElement).toBe(button("Stage package.json"));
  expect(screen.getByRole("list", { name: "Changes, 3" })).toBeTruthy();

  git.fail({
    action: "pull",
    code: errorCode.diverged,
    message: "main and origin/main have each gained commits. Merge or rebase.",
    once: true,
  });
  await user.click(button("Pull"));
  const diverged = "main and origin/main have each gained commits. Merge or rebase.";
  expect(await screen.findByText(diverged)).toBeTruthy();

  git.fail({
    action: "push",
    code: errorCode.rejected,
    message: "The remote has commits you lack.",
    once: true,
  });
  git.fail({
    action: "status",
    code: "timed_out",
    message: "Git did not answer in time.",
    once: true,
  });
  await user.click(button("Push"));
  expect(await screen.findByText("Git did not answer in time.")).toBeTruthy();
  expect(within(tools()).getByText("The remote has commits you lack.")).toBeTruthy();
  expect(screen.queryByText(diverged)).toBeNull();
});

test("in a list Up, Down, Home and End move between rows, Enter shows the diff, and Space stages or unstages without one", async () => {
  const { git, user } = await start();
  const changes = () => screen.getByRole("list", { name: "Changes, 3" });
  const rowIn = (name: string) => within(changes()).getByRole("button", { name });
  const first = rowIn("src/app.ts, modified");
  const second = rowIn("package.json, modified");
  expect(first.tabIndex).toBe(0);
  expect(second.tabIndex).toBe(-1);
  act(() => first.focus());
  await user.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(second);
  expect(second.tabIndex).toBe(0);
  expect(first.tabIndex).toBe(-1);
  await user.keyboard("{ArrowDown}{ArrowDown}");
  expect(document.activeElement).toBe(rowIn("notes.txt, untracked"));
  await user.keyboard("{ArrowUp}");
  expect(document.activeElement).toBe(second);
  await user.keyboard("{Home}");
  expect(document.activeElement).toBe(first);
  await user.keyboard("{End}");
  expect(document.activeElement).toBe(rowIn("notes.txt, untracked"));

  expect(fireEvent.keyUp(rowIn("notes.txt, untracked"), { key: " " })).toBe(false);
  expect(fireEvent.keyUp(rowIn("notes.txt, untracked"), { key: "a" })).toBe(true);

  await user.keyboard(" ");
  await screen.findByRole("list", { name: "Staged, 4" });
  expect(screen.queryByRole("region", { name: /^Diff of/ })).toBeNull();
  const staged = within(screen.getByRole("list", { name: "Staged, 4" }));
  act(() => staged.getByRole("button", { name: "notes.txt, added" }).focus());
  await user.keyboard(" ");
  await screen.findByRole("list", { name: "Staged, 3" });
  expect(actionCalls(git).map((call) => call.action)).toEqual(["stage", "unstage"]);
  expect(screen.queryByRole("region", { name: /^Diff of/ })).toBeNull();

  act(() => rowIn("package.json, modified").focus());
  await user.keyboard("{Enter}");
  expect(await screen.findByRole("region", { name: "Diff of package.json" })).toBeTruthy();
  expect(rowIn("package.json, modified").getAttribute("aria-current")).toBe("true");
});

test("a push of a session no longer open never shows its result in the next session's view", async () => {
  const { git, user } = await start({}, { hold: ["push"] });
  await user.click(button("Push"));
  await waitFor(() => expect(git.pending()).toHaveLength(1));
  await openSession("s2");
  await within(tools()).findByText("beta");
  expect(disabled("Push")).toBe(false);
  act(() => git.pending()[0]!.release());
  await Promise.resolve();
  await act(async () => {});
  expect(screen.queryByText(/^Pushed/)).toBeNull();
  await openSession("s1");
  await within(tools()).findByText("main");
  expect(screen.queryByText(/^Pushed/)).toBeNull();
});

test("a status read held while a write ends is ignored when it answers", async () => {
  const { git, user } = await start();
  await user.click(button("Stage notes.txt"));
  await screen.findByRole("list", { name: "Staged, 4" });
  git.setHold(["status"]);
  await user.click(button("Refresh"));
  await waitFor(() => expect(git.pending()).toHaveLength(1));
  git.setHold([]);
  await user.click(button("Unstage notes.txt"));
  await screen.findByRole("list", { name: "Staged, 3" });
  act(() => git.pending()[0]!.release());
  await act(async () => {});
  expect(screen.getByRole("list", { name: "Staged, 3" })).toBeTruthy();
  expect(screen.getByRole("list", { name: "Changes, 3" })).toBeTruthy();
});

test("a dropped connection fails the commit and keeps the message, Commit says it is not connected, and connecting again reads the status", async () => {
  const { git, user } = await start({}, { hold: ["commit"] });
  await user.type(field(), "Fix it");
  await user.click(button("Commit"));
  await waitFor(() => expect(git.pending()).toHaveLength(1));
  act(() => git.setConnected(false));
  expect(await screen.findByText(appFailures.connection_lost)).toBeTruthy();
  expect(field().value).toBe("Fix it");
  await screen.findByText("Not connected");
  await tooltip("Commit", "Not connected");
  const reads = git.calls.filter((call) => call.action === "status").length;
  act(() => git.setConnected(true));
  await waitFor(() =>
    expect(git.calls.filter((call) => call.action === "status").length).toBeGreaterThan(reads),
  );
  await waitFor(() => expect(screen.queryByText("Not connected")).toBeNull());
  expect(field().value).toBe("Fix it");
  expect(disabled("Commit")).toBe(false);
});
