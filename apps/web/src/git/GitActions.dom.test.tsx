import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { errorCode } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { useFastClock } from "../test/fast-clock";
import { commandById, commands, runCommand } from "../commands/registry";
import { getLayout } from "../layout/layout";
import { getToolsTab } from "../shell/tools-tab";
import { getCommitDraft, resetCommitDrafts } from "./drafts";
import { createRepository, type MockRepositoryInit } from "./mock-repository";
import type { MockGitOptions, MockGitSource } from "./mock-source";
import { openSession, repositoryOf, startGit, showGitTab, startOpen } from "../test/git";

beforeEach(useFastClock);

afterEach(resetCommitDrafts);

const tools = () => screen.getByRole("complementary", { name: "Tools" });
const button = (name: string) => within(tools()).getByRole("button", { name });
const commitStep = "Commit 3 staged files and push to main";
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
      !["account", "getPullRequest", "refreshPullRequest", "writeMessage", "baseFiles"].includes(
        call.action,
      ),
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

test("a row's Stage sends its paths, shows the status returned and moves focus to the next row", async () => {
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
  expect(actionCalls(git)).toEqual([
    { action: "stage", session: "s1", params: { paths: ["package.json"] } },
    { action: "stage", session: "s1", params: { paths: ["notes.txt"] } },
  ]);
});
test("a renamed row's Unstage sends both its paths and shows the status returned", async () => {
  const { git, user } = await start();
  await user.click(button("Unstage src/new-name.ts"));
  await screen.findByRole("list", { name: "Staged, 2" });
  expect(actionCalls(git)).toEqual([
    {
      action: "unstage",
      session: "s1",
      params: { paths: ["src/new-name.ts", "src/old-name.ts"] },
    },
  ]);
});

test("conflicts block bulk actions until each resolved file is staged", async () => {
  const { user, git } = await start({
    files: [
      { path: "a.txt", head: "1", index: "2", worktree: "3" },
      { path: "b.txt", head: "1", conflict: "both-modified", worktree: "2" },
    ],
  });
  expect(disabled("Stage all")).toBe(true);
  expect(disabled("Unstage all")).toBe(true);
  await user.click(button("Other ways to commit"));
  const all = await screen.findByRole("menuitem", { name: /^Commit all files/ });
  expect(all.getAttribute("aria-disabled")).toBe("true");
  expect(within(all).getByText("Resolve the conflicts first")).toBeTruthy();
  await user.keyboard("{Escape}");
  await user.click(button("Stage b.txt"));
  await waitFor(() => expect(disabled("Stage all")).toBe(false));
  expect(disabled("Unstage all")).toBe(false);
  expect(actionCalls(git)).toEqual([
    { action: "stage", session: "s1", params: { paths: ["b.txt"] } },
  ]);
});

test("Include cannot stage all files during a conflict", async () => {
  await start({
    files: [
      { path: ".env", worktree: "x", leftOut: true },
      { path: "b.txt", head: "1", conflict: "both-modified", worktree: "2" },
    ],
  });
  expect(disabled("Include")).toBe(true);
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

test("a commit without a message is refused and says what is missing", async () => {
  const { git, user } = await start();
  expect(field().tagName).toBe("TEXTAREA");
  expect(disabled(commitStep)).toBe(true);
  await user.click(field());
  await user.keyboard(ctrlEnter);
  expect(screen.getByText("Write a commit message")).toBeTruthy();
  await user.type(field(), "  ");
  await user.keyboard(ctrlEnter);
  expect(actionCalls(git)).toEqual([]);
  expect(disabled(commitStep)).toBe(true);
  await tooltip(commitStep, "Write a commit message");
});

test("the commit box keeps a draft per session", async () => {
  const { user } = await start();
  await user.click(field());
  await user.paste("Subject\nBody");
  expect(field().value).toBe("Subject\nBody");
  expect(disabled(commitStep)).toBe(false);
  await openSession("s2");
  await showGitTab();
  await within(tools()).findByText("beta");
  expect(field().value).toBe("");
  await user.type(field(), "B");
  await openSession("s1");
  await within(tools()).findByText("main");
  expect(field().value).toBe("Subject\nBody");
  expect(getCommitDraft("s2")).toBe("B");
});

test("a commit by Ctrl+Enter that fails keeps the message, and the next one from the menu uses it up", async () => {
  const { git, user } = await start();
  fireEvent.change(field(), { target: { value: "Subject\nBody" } });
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
  expect(disabled(commitStep)).toBe(false);

  await user.click(button("Other ways to commit"));
  await user.click(await screen.findByRole("menuitem", { name: /^Commit only/ }));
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

test("Fetch, Pull, Push and Commit say why they are off for each state of the repository", async () => {
  const app = await start({ upstream: null });
  const { git, user } = app;
  await user.type(field(), "Work");
  expect(disabled("Pull")).toBe(true);
  await tooltip("Pull", "This branch has no upstream");
  expect(disabled("Push")).toBe(false);

  await showRepository(app, { branch: null });
  await tooltip("Pull", "HEAD is detached");

  await showRepository(app, { operation: "merge" });
  await tooltip("Push", "A merge is in progress");
  expect(disabled("Fetch")).toBe(false);
  await tooltip(commitStep, "A merge is in progress");

  await showRepository(app, {
    files: [
      { path: "a.txt", head: "1\n", index: "2\n", worktree: "2\n" },
      { path: "b.txt", head: "1\n", conflict: "both-modified", worktree: "x\n" },
    ],
  });
  await tooltip("Commit and push to main", "Resolve the conflicts first");

  git.supportsGitHubCreation = () => false;
  await showRepository(app, { remote: null, upstream: null });
  for (const name of ["Fetch", "Pull", "Push"])
    await tooltip(name, "This repository has no remote");

  await showRepository(app, { head: null, upstream: null });
  await tooltip("Push", "Make a commit first");

  await showRepository(app, { files: [{ path: "a.txt", worktree: "x\n" }] });
  await user.click(field());
  await user.keyboard(ctrlEnter);
  expect(await screen.findByText(/^Committed [0-9a-f]{7}\.$/)).toBeTruthy();
  expect(actionCalls(git)).toEqual([
    { action: "commit", session: "s1", params: { message: "Work", all: true } },
  ]);
});

test.each(["fetch", "pull", "push"] as const)(
  "Stop interrupts %s and reads the folder",
  async (action) => {
    const { git, user } = await start({}, { hold: [action] });
    const runs: string[] = [];
    git.canStop = () => true;
    git.stop = async (run) => {
      runs.push(run);
      git.fail({ action, code: errorCode.gitInterrupted, message: "Transfer stopped." });
      git.pending()[0]!.release();
      return { ok: true, value: {} };
    };
    await user.click(button(action[0]!.toUpperCase() + action.slice(1)));
    const reads = () => git.calls.filter((call) => call.action === "status").length;
    const before = reads();
    await user.click(button("Stop"));
    expect(await screen.findByText("Transfer stopped.")).toBeTruthy();
    expect(runs).toHaveLength(1);
    expect(reads()).toBeGreaterThan(before);
  },
);

test("Stop stays available when a status refresh fails during a push", async () => {
  const { git, user } = await start({}, { hold: ["push"] });
  git.canStop = () => true;
  git.stop = async () => {
    git.fail({ action: "push", code: errorCode.gitInterrupted, message: "Push stopped." });
    git.pending()[0]!.release();
    return { ok: true, value: {} };
  };
  await user.click(button("Push"));
  git.fail({
    action: "status",
    code: errorCode.gitFailed,
    message: "Could not read status.",
    once: true,
  });
  await user.click(button("Refresh"));
  await screen.findByText("Could not read status.");
  await user.click(button("Stop"));
  await screen.findByText("Push stopped.");
  expect(disabled("Push")).toBe(false);
});

test("a successful push from the main button ends quietly", async () => {
  const { git, user } = await start({ files: [] }, { hold: ["push"] });
  git.canStop = () => true;
  git.stop = async () => ({ ok: true, value: {} });
  await user.click(button("Push 1 commit to main"));
  expect(button("Stop")).toBeTruthy();
  expect(disabled("Push")).toBe(true);
  act(() => git.pending()[0]!.release());
  await screen.findByText("origin/main, up to date");
  expect(screen.queryByText("Pushed main to origin/main.")).toBeNull();
});

test("a commit finishes before Stop is offered for its push", async () => {
  const { git, user } = await start({}, { hold: ["commit", "push"] });
  git.canStop = () => true;
  git.stop = async () => ({ ok: true, value: {} });
  await user.type(field(), "Work");
  await user.click(button(commitStep));
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  expect(git.pending()[0]?.action).toBe("commit");
  act(() => git.pending()[0]!.release());
  await waitFor(() => expect(git.pending()[0]?.action).toBe("push"));
  expect(button("Stop")).toBeTruthy();
  act(() => git.pending()[0]!.release());
  await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
});

test("the running action shows that it runs, every action is off meanwhile, and Push then says what it pushed", async () => {
  const { git, user } = await start({}, { hold: ["push"] });
  expect(screen.getByText("origin/main, 1 ahead")).toBeTruthy();
  await user.type(field(), "Work");
  await user.click(button("Push"));
  await waitFor(() => expect(git.pending()).toHaveLength(1));
  expect(button("Push").getAttribute("aria-busy")).toBe("true");
  expect(button("Fetch").getAttribute("aria-busy")).toBeNull();
  for (const name of ["Fetch", "Pull", "Push", "Stage all", "Pushing…"]) {
    expect(disabled(name)).toBe(true);
  }
  expect(disabled("Refresh")).toBe(false);
  await tooltip("Fetch", "Another Git action is running");
  await tooltip("Pushing…", "Another Git action is running");
  await user.click(button("Stage notes.txt"));
  await user.click(button("Stage all"));
  await user.click(button("Fetch"));
  await user.click(button("Pushing…"));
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

test("a late Stage reply leaves Space in the commit message", async () => {
  const { git, user } = await start({}, { hold: ["stage"] });
  act(() => button("notes.txt, untracked").focus());
  await user.keyboard(" ");
  await user.type(field(), "Add");
  await act(async () => git.pending()[0]!.release());
  await screen.findByRole("list", { name: "Staged, 4" });
  await user.keyboard(" ");
  expect(field().value).toBe("Add ");
  expect(actionCalls(git)).toHaveLength(1);
});

test("a late Unstage all reply leaves focus in the commit message", async () => {
  const { git, user } = await start({}, { hold: ["unstage"] });
  await user.click(button("Unstage all"));
  await user.click(field());
  await act(async () => git.pending()[0]!.release());
  await screen.findByRole("list", { name: "Changes, 6" });
  expect(active()).toBe("Commit message");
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

  await user.keyboard("[Space>]");
  await screen.findByRole("list", { name: "Staged, 4" });
  await waitFor(() => expect(active()).toBe("package.json, modified"));
  expect(fireEvent.keyDown(second, { key: " ", repeat: true })).toBe(false);
  await user.keyboard("[/Space]");
  expect(actionCalls(git)).toHaveLength(1);
  expect(screen.queryByRole("region", { name: /^Diff of/ })).toBeNull();
  const staged = within(screen.getByRole("list", { name: "Staged, 4" }));
  act(() => staged.getByRole("button", { name: "notes.txt, added" }).focus());
  await user.keyboard(" ");
  await screen.findByRole("list", { name: "Staged, 3" });
  await waitFor(() => expect(activeList()).toBe("Staged, 3"));
  expect(actionCalls(git).map((call) => call.action)).toEqual(["stage", "unstage"]);
  expect(screen.queryByRole("region", { name: /^Diff of/ })).toBeNull();

  act(() => rowIn("package.json, modified").focus());
  await user.keyboard("{Enter}");
  expect(await screen.findByRole("region", { name: "Diff of package.json" })).toBeTruthy();
  expect(rowIn("package.json, modified").getAttribute("aria-current")).toBe("true");
});

const openTools = () => screen.queryByRole("complementary", { name: "Tools" });
const showGit = "{Control>}{Shift>}g{/Shift}{/Control}";
const statusReads = (git: MockGitSource) =>
  git.calls.filter((call) => call.action === "status").length;

async function runFromPalette(user: App["user"], title: string) {
  await user.keyboard("{Control>}k{/Control}");
  const input = await screen.findByRole("combobox", { name: "Search sessions and commands" });
  await user.type(input, title);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull());
}

async function run(id: string) {
  await act(async () => {
    runCommand(commandById(id));
  });
}

async function hidePane(user: App["user"]) {
  await user.click(screen.getByRole("button", { name: "Tools pane" }));
  await waitFor(() => expect(openTools()).toBeNull());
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
  await user.keyboard(showGit);
  expect(openTools()).toBeNull();

  await openSession("s1");
  expect(gitCommands().map((command) => command.available())).toEqual([
    ...Array(6).fill(true),
    false,
    false,
    false,
  ]);
  expect(openTools()).toBeNull();
  expect(statusReads(git)).toBe(1);
  await user.keyboard(showGit);
  expect(getLayout().state.tools).toBe(true);
  expect(getToolsTab()).toBe("git");
  await loaded();
  await waitFor(() => expect(active()).toBe("docs/guide.md, modified"));
  expect(document.activeElement!.closest("ul")!.getAttribute("aria-label")).toBe("Staged, 3");
  expect(statusReads(git)).toBe(2);

  await user.click(field());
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
  await waitFor(() => expect(within(tools()).queryByRole("list")).toBeNull());
  await user.keyboard(showGit);
  expect(tools().contains(document.activeElement)).toBe(true);
  expect(document.activeElement).not.toBe(document.body);
});

test("Git: Commit from the palette focuses the message, and Refresh opens the hidden pane with one read", async () => {
  const { git, user } = startGit();
  await openSession("s1");
  await runFromPalette(user, "Git: Commit");
  await loaded();
  await waitFor(() => expect(document.activeElement).toBe(field()));

  await hidePane(user);
  const hiddenReads = statusReads(git);
  await run("git.refresh");
  await loaded();
  expect(getLayout().state.tools).toBe(true);
  await waitFor(() => expect(statusReads(git)).toBe(hiddenReads + 1));
  await act(async () => {});
  expect(statusReads(git)).toBe(hiddenReads + 1);
});

test("the Fetch and Pull commands do what their buttons do, and Push does nothing while Fetch runs", async () => {
  const { git } = await startOpen({ options: { hold: ["fetch"] } });
  await loaded();
  await run("git.fetch");
  await waitFor(() => expect(git.pending()).toHaveLength(1));
  await run("git.push");
  await act(async () => {});
  expect(actionCalls(git)).toHaveLength(1);
  act(() => git.pending()[0]!.release());
  expect(await screen.findByText("Fetched.")).toBeTruthy();
  git.setHold([]);
  await run("git.pull");
  expect(await screen.findByText("Already up to date.")).toBeTruthy();
  expect(actionCalls(git).map((call) => call.action)).toEqual(["fetch", "pull"]);
});

test("with the pane hidden an action waits for the first read, then runs", async () => {
  const { git } = startGit();
  git.setHold(["status"]);
  await openSession("s1");
  await run("git.fetch");
  expect(getLayout().state.tools).toBe(true);
  expect(actionCalls(git)).toEqual([]);
  git.setHold([]);
  act(() => git.pending()[0]!.release());
  expect(await screen.findByText("Fetched.")).toBeTruthy();
  expect(
    git.calls
      .filter(
        (c) =>
          !["account", "getPullRequest", "refreshPullRequest", "writeMessage"].includes(c.action),
      )
      .map((c) => c.action),
  ).toEqual(["status", "fetch"]);
});

test("a folder without a remote starts private and keeps the choice after a failure", async () => {
  const { user, git } = await start({
    root: "/work/garden",
    head: "a".repeat(40),
    branch: "main",
    remote: null,
    upstream: null,
  });
  expect(commandById("git.push").title).toBe("Git: Put on GitHub");
  await user.click(button("Put on GitHub"));
  const name = await screen.findByRole<HTMLInputElement>("textbox", { name: "Name" });
  expect(name.value).toBe("garden");
  expect(screen.getByRole("radio", { name: "Private" }).getAttribute("aria-checked")).toBe("true");
  await user.click(screen.getByRole("combobox", { name: "Owner" }));
  await user.click(await screen.findByRole("option", { name: "team" }));
  await user.click(screen.getByRole("radio", { name: "Public" }));
  expect(screen.getByText("Everyone can read all files and their history.")).toBeTruthy();
  git.fail({
    action: "putOnGitHub",
    once: true,
    code: errorCode.gitFailed,
    message: "Could not push.",
  });
  await user.click(button("Put on GitHub"));
  await screen.findByText("Could not push.");
  await user.click(button("Put on GitHub"));
  await screen.findByRole("button", { name: "Push" });
  expect(
    git.calls.filter((call) => call.action === "putOnGitHub").map((call) => call.params),
  ).toEqual(
    Array(2).fill({
      owner: "team",
      name: "garden",
      private: false,
      checkout: { root: "/work/garden", branch: "main", head: "a".repeat(40) },
    }),
  );
});
