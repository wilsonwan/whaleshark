import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { errorCode } from "@whaleshark/protocol";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { appFailures } from "../sessions/project-actions";
import { getCommitDraft, resetCommitDrafts } from "./drafts";
import type { MockRepositoryInit } from "./mock-repository";
import type { MockGitOptions } from "./mock-source";
import { openSession, repositoryOf, startOpen } from "../test/git";

afterEach(resetCommitDrafts);

const tools = () => screen.getByRole("complementary", { name: "Tools" });
const button = (name: string) => within(tools()).getByRole("button", { name });
const disabled = (name: string) => button(name).getAttribute("aria-disabled") === "true";
const field = () =>
  within(tools()).getByRole<HTMLTextAreaElement>("textbox", { name: "Commit message" });
const loaded = () => screen.findByRole("button", { name: "Fetch" });
const actionCalls = (git: { calls: readonly { action: string }[] }) =>
  git.calls.filter(
    (call) =>
      call.action !== "status" &&
      call.action !== "diff" &&
      !["account", "getPullRequest", "refreshPullRequest"].includes(call.action),
  );

async function start(change: MockRepositoryInit = {}, options: Partial<MockGitOptions> = {}) {
  const app = await startOpen({
    repositories: { s1: repositoryOf(change), s2: repositoryOf({ branch: "beta" }) },
    options,
  });
  await loaded();
  return app;
}

async function tooltip(
  user: Awaited<ReturnType<typeof start>>["user"],
  name: string,
  reason: string,
) {
  await user.hover(button(name));
  expect(await screen.findByText(reason, { selector: ".floating-layer" })).toBeTruthy();
  await user.unhover(button(name));
}

describe("stage and unstage", () => {
  test("a row's Stage sends its path and shows the status returned", async () => {
    const { git, user } = await start();
    await user.click(button("Stage notes.txt"));
    await screen.findByRole("list", { name: "Staged, 4" });
    expect(actionCalls(git)).toEqual([
      { action: "stage", session: "s1", params: { paths: ["notes.txt"] } },
    ]);
    expect(screen.getByRole("list", { name: "Changes, 2" })).toBeTruthy();
    expect(
      within(screen.getByRole("list", { name: "Staged, 4" })).getByRole("button", {
        name: "notes.txt, added",
      }),
    ).toBeTruthy();
  });

  test("a row's Unstage of a staged rename sends both paths", async () => {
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

  test("a file in both lists is staged and unstaged by each list's own button", async () => {
    const { git, user } = await start();
    const changes = within(screen.getByRole("list", { name: "Changes, 3" }));
    await user.click(changes.getByRole("button", { name: "Stage src/app.ts" }));
    await screen.findByRole("list", { name: "Changes, 2" });
    expect(screen.getByRole("list", { name: "Staged, 3" })).toBeTruthy();
    const staged = within(screen.getByRole("list", { name: "Staged, 3" }));
    await user.click(staged.getByRole("button", { name: "Unstage src/app.ts" }));
    await screen.findByRole("list", { name: "Staged, 2" });
    expect(actionCalls(git).map((call) => call.action)).toEqual(["stage", "unstage"]);
  });

  test("Stage all sends all and Unstage all sends all", async () => {
    const { git, user } = await start();
    await user.click(button("Stage all"));
    await waitFor(() => expect(screen.queryByRole("list", { name: /^Changes/ })).toBeNull());
    expect(screen.getByRole("list", { name: "Staged, 5" })).toBeTruthy();
    await user.click(button("Unstage all"));
    await waitFor(() => expect(screen.queryByRole("list", { name: /^Staged/ })).toBeNull());
    expect(actionCalls(git)).toEqual([
      { action: "stage", session: "s1", params: { all: true } },
      { action: "unstage", session: "s1", params: { all: true } },
    ]);
  });

  test("a click while an action runs sends nothing", async () => {
    const { git, user } = await start({}, { hold: ["stage"] });
    await user.click(button("Stage notes.txt"));
    await waitFor(() => expect(git.pending()).toHaveLength(1));
    await user.click(button("Stage package.json"));
    await user.click(button("Stage all"));
    await user.click(button("Fetch"));
    await user.click(button("Commit"));
    expect(actionCalls(git)).toHaveLength(1);
    act(() => git.pending()[0]!.release());
    await waitFor(() => expect(disabled("Stage all")).toBe(false));
  });

  test("a failure shows the server's message on the notice line", async () => {
    const { user } = await start(
      {},
      {
        failures: [
          {
            action: "stage",
            code: errorCode.gitBusy,
            message: "Another Git action is running in this folder.",
          },
        ],
      },
    );
    await user.click(button("Stage notes.txt"));
    expect(await screen.findByText("Another Git action is running in this folder.")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Changes, 3" })).toBeTruthy();
  });
});

describe("the commit box", () => {
  test("is a multi-line field named Commit message, and a Commit button", async () => {
    await start();
    expect(field().tagName).toBe("TEXTAREA");
    expect(button("Commit")).toBeTruthy();
  });

  test("Commit is possible with a message, a staged file, no conflict and no operation", async () => {
    const { user } = await start();
    expect(disabled("Commit")).toBe(true);
    await user.type(field(), "Fix it");
    expect(disabled("Commit")).toBe(false);
    await user.clear(field());
    await user.type(field(), "  ");
    expect(disabled("Commit")).toBe(true);
  });

  test("says why it is disabled, for each reason", async () => {
    const { user } = await start();
    await tooltip(user, "Commit", "Write a commit message");
  });

  test("says to stage files when none is staged", async () => {
    const { user } = await start({ files: [{ path: "a.txt", worktree: "x\n" }] });
    await user.type(field(), "Work");
    await tooltip(user, "Commit", "Stage files to commit");
  });

  test("says to resolve conflicts first", async () => {
    const { user } = await start({
      files: [
        { path: "a.txt", head: "1\n", index: "2\n", worktree: "2\n" },
        { path: "b.txt", head: "1\n", conflict: "both-modified", worktree: "x\n" },
      ],
    });
    await user.type(field(), "Work");
    await tooltip(user, "Commit", "Resolve the conflicts first");
  });

  test("names the operation in progress", async () => {
    const { user } = await start({ operation: "merge" });
    await user.type(field(), "Work");
    await tooltip(user, "Commit", "A merge is in progress");
  });

  test("says when another action is running", async () => {
    const { git, user } = await start({}, { hold: ["fetch"] });
    await user.type(field(), "Work");
    await user.click(button("Fetch"));
    await waitFor(() => expect(git.pending()).toHaveLength(1));
    await tooltip(user, "Commit", "Another Git action is running");
    act(() => git.pending()[0]!.release());
  });

  test("says when the app is not connected", async () => {
    const { git, user } = await start();
    await user.type(field(), "Work");
    act(() => git.setConnected(false));
    await screen.findByText("Not connected");
    await tooltip(user, "Commit", "Not connected");
  });

  test("the button commits, clears the field and says what was committed", async () => {
    const { git, user } = await start();
    await user.type(field(), "Fix it");
    await user.click(button("Commit"));
    expect(await screen.findByText(/^Committed [0-9a-f]{7}\.$/)).toBeTruthy();
    expect(field().value).toBe("");
    expect(getCommitDraft("s1")).toBe("");
    expect(actionCalls(git)).toEqual([
      { action: "commit", session: "s1", params: { message: "Fix it" } },
    ]);
    expect(screen.queryByRole("list", { name: /^Staged/ })).toBeNull();
  });

  test("Ctrl+Enter commits, and a new line is Enter", async () => {
    const { git, user } = await start();
    await user.type(field(), "Subject{Enter}Body");
    expect(field().value).toBe("Subject\nBody");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await screen.findByText(/^Committed /);
    expect(actionCalls(git)).toEqual([
      { action: "commit", session: "s1", params: { message: "Subject\nBody" } },
    ]);
  });

  test("Ctrl+Enter with an empty message sends nothing and says why", async () => {
    const { git, user } = await start();
    await user.click(field());
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(actionCalls(git)).toEqual([]);
    expect(screen.getByText("Write a commit message")).toBeTruthy();
    await user.type(field(), "  ");
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(actionCalls(git)).toEqual([]);
  });

  test("Ctrl+Enter sends nothing when nothing is staged, and says so below the field", async () => {
    const { git, user } = await start({ files: [{ path: "a.txt", worktree: "x\n" }] });
    await user.type(field(), "Work");
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(actionCalls(git)).toEqual([]);
    expect(screen.getByText("Stage files to commit").closest("[aria-live]")).toBeTruthy();
    await user.click(button("Stage a.txt"));
    await screen.findByRole("list", { name: "Staged, 1" });
    expect(screen.queryByText("Stage files to commit")).toBeNull();
  });

  test("a failure keeps the message and shows below the field, announced politely", async () => {
    const { user } = await start(
      {},
      {
        failures: [
          {
            action: "commit",
            code: errorCode.gitFailed,
            message: "The pre-commit hook failed: lint.",
          },
        ],
      },
    );
    await user.type(field(), "Fix it");
    await user.click(button("Commit"));
    const failure = await screen.findByText("The pre-commit hook failed: lint.");
    expect(failure.closest("[aria-live=polite]")).toBeTruthy();
    expect(field().value).toBe("Fix it");
    expect(getCommitDraft("s1")).toBe("Fix it");
    expect(field().closest("div")!.parentElement!.contains(failure)).toBe(true);
    expect(disabled("Commit")).toBe(false);
  });

  test("a hook's failure can be followed by a commit that works", async () => {
    const { git, user } = await start();
    const remove = git.fail({
      action: "commit",
      code: errorCode.gitFailed,
      message: "Hook says no.",
    });
    await user.type(field(), "Fix it");
    await user.click(button("Commit"));
    await screen.findByText("Hook says no.");
    remove();
    await user.click(button("Commit"));
    await screen.findByText(/^Committed /);
    expect(screen.queryByText("Hook says no.")).toBeNull();
  });

  test("the draft is kept for each session, in memory", async () => {
    const { user } = await start();
    await user.type(field(), "For Alpha");
    await openSession("s2");
    await within(screen.getByRole("complementary", { name: "Tools" })).findByText("beta");
    expect(field().value).toBe("");
    await user.type(field(), "For Beta");
    await openSession("s1");
    await within(screen.getByRole("complementary", { name: "Tools" })).findByText("main");
    expect(field().value).toBe("For Alpha");
    expect(getCommitDraft("s2")).toBe("For Beta");
  });
});

describe("fetch, pull and push", () => {
  test("Fetch is enabled whatever the repository's state", async () => {
    await start({ upstream: null, branch: null, operation: "merge" });
    expect(disabled("Fetch")).toBe(false);
  });

  test("Pull is disabled with no upstream, with a detached HEAD and during an operation", async () => {
    const none = await start({ upstream: null });
    expect(disabled("Pull")).toBe(true);
    await tooltip(none.user, "Pull", "This branch has no upstream");
    expect(disabled("Push")).toBe(false);
    none.unmount();
    const detached = await start({ branch: null });
    expect(disabled("Pull")).toBe(true);
    await tooltip(detached.user, "Pull", "HEAD is detached");
    detached.unmount();
    const operating = await start({ operation: "rebase" });
    expect(disabled("Pull")).toBe(true);
    await tooltip(operating.user, "Pull", "A rebase is in progress");
  });

  test("Push is disabled with a detached HEAD and during an operation, and not for no upstream", async () => {
    const detached = await start({ branch: null });
    expect(disabled("Push")).toBe(true);
    await tooltip(detached.user, "Push", "HEAD is detached");
    detached.unmount();
    const operating = await start({ operation: "merge" });
    expect(disabled("Push")).toBe(true);
    await tooltip(operating.user, "Push", "A merge is in progress");
  });

  test("the running one shows that it runs, and every action is off meanwhile", async () => {
    const { git, user } = await start({}, { hold: ["push"] });
    await user.click(button("Push"));
    await waitFor(() => expect(git.pending()).toHaveLength(1));
    expect(button("Push").getAttribute("aria-busy")).toBe("true");
    expect(button("Push").querySelector("[data-pending]")).toBeTruthy();
    expect(button("Fetch").getAttribute("aria-busy")).toBeNull();
    for (const name of ["Fetch", "Pull", "Push", "Stage all"]) {
      expect(disabled(name)).toBe(true);
    }
    expect(disabled("Refresh")).toBe(false);
    await tooltip(user, "Fetch", "Another Git action is running");
    act(() => git.pending()[0]!.release());
    await screen.findByText("Pushed main to origin/main.");
    expect(button("Push").getAttribute("aria-busy")).toBeNull();
    expect(disabled("Fetch")).toBe(false);
  });

  test("a failure stays shown when the read after it fails too", async () => {
    const { git, user } = await start();
    git.fail({ action: "push", code: "rejected", message: "The remote has commits you lack." });
    git.fail({ action: "status", code: "timed_out", message: "Git did not answer in time." });
    await user.click(button("Push"));
    expect(await screen.findByText("Git did not answer in time.")).toBeTruthy();
    expect(within(tools()).getByText("The remote has commits you lack.")).toBeTruthy();
  });

  test("Fetch says it fetched", async () => {
    const { user } = await start();
    await user.click(button("Fetch"));
    expect(await screen.findByText("Fetched.")).toBeTruthy();
  });

  test("Pull says what it pulled to, or that it is up to date, and shows the new counts", async () => {
    const { user } = await start({ upstream: { name: "origin/main", ahead: 0, behind: 2 } });
    expect(screen.getByText("origin/main, 2 behind")).toBeTruthy();
    await user.click(button("Pull"));
    expect(await screen.findByText(/^Pulled to [0-9a-f]{7}\.$/)).toBeTruthy();
    expect(screen.getByText("origin/main, up to date")).toBeTruthy();
    await user.click(button("Pull"));
    expect(await screen.findByText("Already up to date.")).toBeTruthy();
  });

  test("Push says what it pushed, and the upstream is then level", async () => {
    const { user } = await start();
    expect(screen.getByText("origin/main, 1 ahead")).toBeTruthy();
    await user.click(button("Push"));
    expect(await screen.findByText("Pushed main to origin/main.")).toBeTruthy();
    expect(screen.getByText("origin/main, up to date")).toBeTruthy();
  });

  test("a failure of pull or push shows the server's message as given", async () => {
    const { user } = await start(
      {},
      {
        failures: [
          {
            action: "pull",
            code: errorCode.diverged,
            message: "main and origin/main have each gained commits. Merge or rebase.",
          },
          { action: "push", code: errorCode.rejected, message: "The remote refused the push." },
        ],
      },
    );
    await user.click(button("Pull"));
    expect(
      await screen.findByText("main and origin/main have each gained commits. Merge or rebase."),
    ).toBeTruthy();
    await user.click(button("Push"));
    expect(await screen.findByText("The remote refused the push.")).toBeTruthy();
    expect(
      screen.queryByText("main and origin/main have each gained commits. Merge or rebase."),
    ).toBeNull();
  });

  test("another action's busy message is shown as the server gave it", async () => {
    const { user } = await start(
      {},
      {
        failures: [
          {
            action: "fetch",
            code: errorCode.gitBusy,
            message: "Another Git action is running in this folder.",
          },
        ],
      },
    );
    await user.click(button("Fetch"));
    expect(await screen.findByText("Another Git action is running in this folder.")).toBeTruthy();
  });

  test("results and failures are announced politely, and the same words again are announced again", async () => {
    const { user } = await start();
    await user.click(button("Fetch"));
    const first = await screen.findByText("Fetched.");
    expect(first.closest("[aria-live=polite]")).toBeTruthy();
    await user.click(button("Fetch"));
    await waitFor(() => expect(screen.getByText("Fetched.")).not.toBe(first));
    expect(first.isConnected).toBe(false);
  });

  test("a server without Git support says to update it", async () => {
    const { user } = await start(
      {},
      {
        failures: [
          {
            action: "push",
            code: errorCode.unknownMethod,
            message: "This server has no Git support yet. Update the server.",
          },
        ],
      },
    );
    await user.click(button("Push"));
    expect(
      await screen.findByText("This server has no Git support yet. Update the server."),
    ).toBeTruthy();
  });
});

describe("focus after an action", () => {
  const active = () => document.activeElement?.getAttribute("aria-label");

  test("Stage on a row moves focus to the next row of its list, then the one before", async () => {
    const { user } = await start();
    await user.click(button("Stage package.json"));
    await waitFor(() => expect(active()).toBe("notes.txt, untracked"));
    await user.click(button("Stage notes.txt"));
    await waitFor(() => expect(active()).toBe("src/app.ts, modified"));
    expect(document.activeElement!.closest("ul")!.getAttribute("aria-label")).toBe("Changes, 1");
  });

  test("Stage on the last row of a list moves focus to the row in its new place", async () => {
    const { user } = await start({ files: [{ path: "a.txt", worktree: "x\n" }] });
    await user.click(button("Stage a.txt"));
    await waitFor(() => expect(active()).toBe("a.txt, added"));
  });

  test("Stage all moves focus to the commit message, and Unstage all to the first changed row", async () => {
    const { user } = await start();
    await user.click(button("Stage all"));
    await waitFor(() => expect(document.activeElement).toBe(field()));
    await user.click(button("Unstage all"));
    await waitFor(() => expect(active()).toBe("docs/guide.md, modified"));
    expect(document.activeElement!.closest("ul")!.getAttribute("aria-label")).toBe("Changes, 6");
  });

  test("a failed action leaves focus where it was", async () => {
    const { user } = await start(
      {},
      { failures: [{ action: "stage", code: "x", message: "No." }] },
    );
    await user.click(button("Stage package.json"));
    await screen.findByText("No.");
    expect(document.activeElement).toBe(button("Stage package.json"));
  });
});

describe("the keys in a list", () => {
  const changes = () => screen.getByRole("list", { name: "Changes, 3" });
  const rowIn = (name: string) => within(changes()).getByRole("button", { name });

  test("Up and Down move between rows, and the list has one place in the tab order", async () => {
    const { user } = await start();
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
  });

  test("Enter shows the row's diff", async () => {
    const { user } = await start();
    act(() => rowIn("package.json, modified").focus());
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("region", { name: "Diff of package.json" })).toBeTruthy();
    expect(rowIn("package.json, modified").getAttribute("aria-current")).toBe("true");
  });

  test("the release of Space is kept from clicking the row, as Firefox would", async () => {
    await start();
    expect(fireEvent.keyUp(rowIn("notes.txt, untracked"), { key: " " })).toBe(false);
    expect(fireEvent.keyUp(rowIn("notes.txt, untracked"), { key: "a" })).toBe(true);
  });

  test("Space stages a row of Changes and unstages a row of Staged, and shows no diff", async () => {
    const { git, user } = await start();
    act(() => rowIn("notes.txt, untracked").focus());
    await user.keyboard(" ");
    await screen.findByRole("list", { name: "Staged, 4" });
    expect(screen.queryByRole("region", { name: /^Diff of/ })).toBeNull();
    const staged = within(screen.getByRole("list", { name: "Staged, 4" }));
    act(() => staged.getByRole("button", { name: "notes.txt, added" }).focus());
    await user.keyboard(" ");
    await screen.findByRole("list", { name: "Staged, 3" });
    expect(actionCalls(git).map((call) => call.action)).toEqual(["stage", "unstage"]);
    expect(screen.queryByRole("region", { name: /^Diff of/ })).toBeNull();
  });
});

describe("the names of the controls", () => {
  test("each button has its name, and each row's button names its path", async () => {
    await start();
    for (const name of [
      "Fetch",
      "Pull",
      "Push",
      "Refresh",
      "Commit",
      "Stage all",
      "Unstage all",
      "Stage notes.txt",
      "Unstage docs/guide.md",
    ]) {
      expect(button(name)).toBeTruthy();
    }
    expect(screen.getByRole("tab", { name: "Git" })).toBeTruthy();
  });
});

describe("a session that is no longer open", () => {
  test("its push's result never shows in the next session's view", async () => {
    const { git, user } = await start({}, { hold: ["push"] });
    await user.click(button("Push"));
    await waitFor(() => expect(git.pending()).toHaveLength(1));
    await openSession("s2");
    await within(screen.getByRole("complementary", { name: "Tools" })).findByText("beta");
    expect(disabled("Push")).toBe(false);
    act(() => git.pending()[0]!.release());
    await Promise.resolve();
    await act(async () => {});
    expect(screen.queryByText("Pushed main to origin/main.")).toBeNull();
    expect(screen.queryByText(/^Pushed/)).toBeNull();
    await openSession("s1");
    await within(screen.getByRole("complementary", { name: "Tools" })).findByText("main");
    expect(screen.queryByText(/^Pushed/)).toBeNull();
  });
});

describe("a status that is older than a write", () => {
  test("a read held while a write ends is ignored when it answers", async () => {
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
});

describe("a connection that drops", () => {
  test("a commit's failure says so and keeps the message, and connecting again reads the status", async () => {
    const { git, user } = await start({}, { hold: ["commit"] });
    await user.type(field(), "Fix it");
    await user.click(button("Commit"));
    await waitFor(() => expect(git.pending()).toHaveLength(1));
    act(() => git.setConnected(false));
    expect(await screen.findByText(appFailures.connection_lost)).toBeTruthy();
    expect(field().value).toBe("Fix it");
    const reads = git.calls.filter((call) => call.action === "status").length;
    act(() => git.setConnected(true));
    await waitFor(() =>
      expect(git.calls.filter((call) => call.action === "status").length).toBeGreaterThan(reads),
    );
    await waitFor(() => expect(screen.queryByText("Not connected")).toBeNull());
    expect(field().value).toBe("Fix it");
    expect(disabled("Commit")).toBe(false);
  });
});
