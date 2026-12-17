import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands/registry";
import type { FilesReadResult } from "../files/source";
import { createMockGitSource } from "../git/mock-source";
import type { GitStatus } from "../git/source";
import type { CleanupPlan, CleanupResult, MoveResult, WorktreeCheck } from "../sessions/data";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { createAgentSource, deferred, openSession, queueEntry } from "../test/agents";
import { renderApp } from "../test/app";
import {
  click,
  field as searchField,
  item as fileItem,
  page,
  start as startFiles,
  type,
} from "../test/files";
import { repositoryOf, showGitTab } from "../test/git";
import { minute, needing, project, session, T0, useFakeClock } from "../test/sessions";
import { folderOwner } from "../sessions/model";
import { draftFor, uploaded } from "../composer/drafts";
import { createMockSource } from "../sessions/mock";
import { openSettings } from "../shell/overlays";
import { plan, proposal } from "../test/cleanup";
import {
  connectedState,
  liveSource,
  machine,
  restart,
  result,
  sessionEntity,
} from "../test/server";

describe("moving a session to a worktree", () => {
  afterEach(() => vi.useRealTimers());
  const command = commandById("session.moveToWorktree");
  const tree = { state: "ready", branch: "topic" } as const;
  const moved = session("a", { worktree: tree });
  const paths = Array.from({ length: 20 }, (_, i) =>
    i === 19 ? "x".repeat(4095) + "\t" : "file" + i,
  );
  const moveResult: MoveResult = {
    session: moved,
    moved: { paths: 32, untrackedBytes: 4 },
    copied: {
      files: 1,
      bytes: 5,
      skippedCount: 7,
      skipped: [{ path: ".env\t", reason: "link" }],
      limit: "bytes",
    },
    left: { count: 22, paths },
    submodules: { count: 23, paths: paths.map((p) => p.replace("file", "module")) },
  };
  const dialog = () => screen.getByRole("dialog", { name: "Move to worktree" });
  const button = (name = "Move") =>
    within(dialog()).getByRole<HTMLButtonElement>("button", { name });
  const field = () => within(dialog()).getByRole<HTMLInputElement>("textbox", { name: "Branch" });
  const row = () => screen.getByRole("button", { name: /^Session a,/ });
  const item = () => screen.findByRole("menuitem", { name: "Move to worktree…" });
  const head = "a".repeat(64);
  async function setup(id = "b") {
    const source = createAgentSource({ sessions: [session("a"), session("b")] });
    const git = createMockGitSource({
      repositories: { a: repositoryOf({ head, branch: null }), b: repositoryOf() },
    });
    const move = vi.spyOn(source, "moveToWorktree");
    const { user } = renderApp({ source, git });
    await openSession(id);
    const start = async () => {
      fireEvent.contextMenu(row());
      await user.click(await item());
      await waitFor(() => expect(document.activeElement).toBe(field()));
    };
    return { source, git, move, user, start };
  }
  test("preview follows the other row, ignores a cancelled read and accepts a detached commit", async () => {
    const { git, start, user, move } = await setup();
    const late = deferred<Outcome<GitStatus>>();
    const status = vi.spyOn(git, "status").mockReturnValueOnce(late.promise);
    await start();
    expect(status).toHaveBeenCalledWith("a");
    expect(button().disabled).toBe(true);
    expect(dialog().textContent).toContain("test machine");
    expect(dialog().textContent).toContain("/code/p1");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(row()));
    await start();
    await act(async () => late.resolve(ok({ folder: "old", repository: null })));
    expect(dialog().textContent).not.toContain("not a Git repository");
    expect(dialog().textContent).toContain(head);
    expect(button().disabled).toBe(false);
    await user.click(button("Cancel"));
    expect(move).not.toHaveBeenCalled();
  });
  test("keyboard confirmation enforces trimmed bytes and a directory change cannot hide the pending report", async () => {
    const { start, user, source, move } = await setup();
    const pending = deferred<Outcome<MoveResult>>();
    move.mockReturnValueOnce(pending.promise);
    await start();
    const branch = "🐋".repeat(50);
    fireEvent.change(field(), { target: { value: branch + "x" } });
    expect(field().value).toBe(branch + "x");
    expect(dialog().textContent).toContain("200 UTF-8 bytes");
    expect(button().disabled).toBe(true);
    await user.keyboard("{Enter}");
    expect(move).not.toHaveBeenCalled();
    fireEvent.change(field(), { target: { value: " " + branch + " " } });
    await user.keyboard("{Enter}");
    await user.dblClick(button());
    await user.keyboard("{Escape}");
    expect(move).toHaveBeenCalledExactlyOnceWith("a", branch);
    expect(button().disabled).toBe(true);
    expect(button("Cancel").disabled).toBe(true);
    expect(dialog().textContent).toContain("Closing the app does not cancel");
    act(() => source.put({ sessions: [{ ...moved, title: "Newer" }] }));
    await act(async () => pending.resolve(ok(moveResult)));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("main").textContent).toContain("Session b");
    expect(screen.getByText("Moved 32 paths into the worktree.")).toBeTruthy();
    expect(screen.getByText("Left in the original folder (22)")).toBeTruthy();
    expect(screen.getByText("Submodules with changes (23)")).toBeTruthy();
    for (const text of [
      "2 more",
      "3 more",
      "6 more skipped",
      "100 MiB",
      "symbolic link",
      "x".repeat(4095) + "\\t",
    ])
      expect(document.body.textContent).toContain(text);
    expect(source.getState()?.sessions.find((s) => s.id === "a")?.title).toBe("Newer");
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/Moved 32/)).toBeNull();
  });
  test("palette move keeps the row locked after success until its worktree arrives", async () => {
    const { user, move, source } = await setup("a");
    move.mockResolvedValueOnce(ok(moveResult));
    row().focus();
    await user.keyboard("{Control>}k{/Control}");
    await user.type(
      await screen.findByRole("combobox", { name: "Search commands and sessions" }),
      "move to worktree",
    );
    await user.keyboard("{Enter}");
    await waitFor(() => expect(document.activeElement).toBe(field()));
    await user.type(field(), "   ");
    await user.dblClick(button());
    expect(move).toHaveBeenCalledExactlyOnceWith("a", undefined);
    await waitFor(() => expect(document.activeElement).toBe(row()));
    expect(command.available()).toBe(false);
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    fireEvent.contextMenu(row());
    expect((await item()).getAttribute("aria-description")).toBe("A move is in progress");
    act(() => source.put({ sessions: [moved] }));
    expect(command.available()).toBe(false);
  });
  test("the same folder blocks the row and command, including holds and other project ids", async () => {
    const { source, start, user, move } = await setup("a");
    const reason = "A session is working in this folder";
    act(() =>
      source.put({
        projects: [project("p2", "alias", "/code/p1")],
        sessions: [
          session("b", { project: "p2", hold: { reason: "building", until: Date.now() + 60000 } }),
        ],
      }),
    );
    expect(command.available()).toBe(false);
    fireEvent.contextMenu(row());
    expect((await item()).getAttribute("aria-description")).toBe(reason);
    expect((await item()).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText(reason)).toBeTruthy();
    await user.keyboard("{Escape}");
    act(() => source.put({ sessions: [needing("b", "approval", 1, { worktree: tree })] }));
    expect(command.available()).toBe(true);
    await start();
    for (const next of [needing("b"), session("a", { state: "working" }), moved]) {
      act(() => source.put({ sessions: [session("b"), next] }));
      expect(button().disabled).toBe(true);
      await user.click(button());
    }
    expect(move).not.toHaveBeenCalled();
  });
  test("no repository or commit blocks confirmation, a failed preview still allows the server to check", async () => {
    const { git, user, move, start } = await setup();
    const status = vi
      .spyOn(git, "status")
      .mockResolvedValueOnce(ok({ folder: "/", repository: null }));
    await start();
    expect(dialog().textContent).toContain("not a Git repository");
    expect(button().disabled).toBe(true);
    await user.click(button("Cancel"));
    git.edit("a", (repo) => {
      repo.head = null;
    });
    await start();
    expect(dialog().textContent).toContain("no commit");
    expect(button().disabled).toBe(true);
    await user.click(button("Cancel"));
    status.mockResolvedValueOnce(failed("offline"));
    await start();
    expect(dialog().textContent).toContain("server will check");
    await user.click(button());
    expect(move).toHaveBeenCalledOnce();
    expect(screen.getByText("Moved 3 paths into the worktree.")).toBeTruthy();
    expect(screen.getByText("docs/guide.md")).toBeTruthy();
    expect(screen.getByText("vendor/theme")).toBeTruthy();
  });
  test("a changed checkout requires a fresh preview and confirmation, branch errors focus the field", async () => {
    const { start, user, move, git } = await setup();
    await start();
    move.mockResolvedValueOnce(failed("Nothing to move", "invalid_params"));
    await user.click(button());
    expect((await within(dialog()).findByRole("alert")).textContent).toBe("Nothing to move");
    const next = deferred<Outcome<GitStatus>>();
    vi.spyOn(git, "status").mockReturnValueOnce(next.promise);
    move.mockResolvedValueOnce(failed("retry", "changed"));
    await user.dblClick(button());
    expect(dialog().textContent).toContain(
      "Files changed during the move. Nothing was moved. Try again.",
    );
    expect(button().disabled).toBe(true);
    await act(async () => next.resolve(failed("offline")));
    expect(move).toHaveBeenCalledTimes(2);
    for (const code of ["branch_exists", "invalid_branch"]) {
      move.mockResolvedValueOnce(failed("Choose another branch", code));
      await user.click(button());
      expect(document.activeElement).toBe(field());
    }
    for (const code of ["session_busy", "git_failed"]) {
      const reason = code + " Recovery pending in another project.";
      move.mockResolvedValueOnce(failed(reason, code));
      fireEvent.click(button());
      await screen.findByText(reason);
    }
    move.mockResolvedValueOnce(failed("a".repeat(2000) + "!", "git_failed"));
    await user.click(button());
    expect(within(dialog()).getByText("a".repeat(2000))).toBeTruthy();
    move.mockResolvedValueOnce(failed("🐋".repeat(2000) + "overflow", "git_failed"));
    await user.click(button());
    expect(dialog().textContent).toContain("🐋".repeat(2000));
    expect(dialog().textContent).not.toContain("overflow");
    move.mockResolvedValueOnce(failed("not known", "unknown_method"));
    await user.click(button());
    expect(dialog().textContent).toContain("Update the server");
  });
  test("a timed-out move is never repeated after reconnect", async () => {
    const { start, user, move, source } = await setup();
    act(() => source.put({ sessions: [session("a", { parent: "b" })] }));
    await user.click(screen.getByRole("button", { name: "Show subagents of Session b" }));
    await start();
    move.mockResolvedValueOnce(failed("failure", "timeout"));
    await user.click(button());
    expect(button().disabled).toBe(true);
    act(() => source.reconnect());
    expect(button().disabled).toBe(true);
    expect(dialog().textContent).toContain("outcome of the move is unknown");
    act(() => source.put({ sessions: [session("b", { worktree: tree })] }));
    expect(dialog().textContent).toContain("Directory branch topic");
    await user.keyboard("{Escape}");
    expect(move).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("Branch reveals hidden characters, keeps Ctrl+K and composing Enter, and a changed folder blocks dispatch", async () => {
    const { source, start, user, move } = await setup();
    await start();
    fireEvent.change(field(), { target: { value: "hidden\u202e" } });
    expect(field().getAttribute("aria-description")).toBe("hidden[U+202E]");
    await user.keyboard("{Control>}k{/Control}");
    expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
    expect(document.activeElement).toBe(field());
    for (const init of [{ isComposing: true }, { keyCode: 229, isComposing: false }])
      fireEvent.keyDown(field(), { key: "Enter", ...init });
    expect(move).not.toHaveBeenCalled();
    act(() => source.put({ projects: [project("p1", "new", "/another")] }));
    expect(button().disabled).toBe(true);
    await user.click(button());
    expect(move).not.toHaveBeenCalled();
  });

  const relocated = session("s1", { worktree: { branch: "moved", state: "ready" } });

  test("a remote move while Git is shown discards old Files reads and searches", async () => {
    const data = { "old.txt": { text: "before" } };
    const { source, files } = await startFiles(data);
    const late = deferred<Outcome<FilesReadResult>>();
    files.read.mockReturnValueOnce(late.promise);
    await click(fileItem(/^old.txt/));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    type("before");
    await showGitTab();
    const searches = files.search.mock.calls.length;
    const lists = files.list.mock.calls.length;
    Object.assign(data, { "new.txt": { text: "after" } });
    await act(async () => source.put({ sessions: [relocated] }));
    await act(async () => vi.advanceTimersByTimeAsync(301));
    const focused = document.activeElement;
    await act(async () => late.resolve(ok(page("obsolete text"))));
    expect(document.activeElement).toBe(focused);
    expect(files.list).toHaveBeenCalledTimes(lists);
    await click(screen.getByRole("tab", { name: "Files" }));
    expect(files.search).toHaveBeenCalledTimes(searches);
    expect(searchField().value).toBe("");
    expect(fileItem(/^new.txt/)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "old.txt" })).toBeNull();
    expect(document.body.textContent).not.toContain("obsolete text");
  });

  test("folder ownership stops at the nearest known worktree or eight parents on this machine", () => {
    const chain = Array.from({ length: 10 }, (_, i) =>
      session(String(i), { parent: String(i + 1) }),
    );
    const first = chain[0]!;
    chain[9] = session("9", { worktree: tree });
    expect(folderOwner(first, chain)).toBe(chain[8]);
    chain[8] = session("8", { worktree: { ...tree, state: "removed" } });
    expect(folderOwner(first, chain)).toBe(chain[8]);
    chain[2] = session("2", { worktree: { ...tree, state: "missing" } });
    expect(folderOwner(first, chain)).toBe(chain[2]);
    chain[2] = session("2", { machine: "elsewhere", worktree: tree });
    expect(folderOwner(first, chain)).toBe(chain[1]);
    expect(folderOwner(first, [])).toBe(first);
    expect(folderOwner(moved, chain)).toBe(moved);
  });
});

describe("a session's worktree", () => {
  const branch = "test\u200fbranch";
  const branchButton = () => screen.getByRole("button", { name: "Branch test[U+200F]branch" });
  const row = () => screen.getByRole("button", { name: /^Session a,/ });
  const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
  const task = (state: "ready" | "missing" | "removed") =>
    session("a", { worktree: { state, branch } });
  test("a worktree has a labelled branch and copyable details, preserving the row description", async () => {
    const entry = task("ready");
    entry.pullRequest = { number: 12, state: "open", checks: "passed", failed: 0, pending: 0 };
    const source = createAgentSource({ sessions: [entry] });
    const read = source.worktreeDetails.bind(source);
    let failNext = false;
    const details = vi.spyOn(source, "worktreeDetails").mockImplementation(async (id) => {
      if (!failNext) return read(id);
      failNext = false;
      return failed("No details");
    });
    const { user } = renderApp({ source });
    await openSession();
    const description = document.getElementById(
      row().getAttribute("aria-describedby")!,
    )?.textContent;
    expect(description).toContain("pull request 12, open, checks passed");
    expect(description).toContain("Worktree · test[U+200F]branch");
    expect(row().getAttribute("aria-label")).not.toContain("branch");
    expect(branchButton().textContent).toBe(branch);
    expect(branchButton().querySelector('[data-hidden-character="U+200F"]')).toBeTruthy();
    await user.click(branchButton());
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByText("Remove worktree…")).toBeTruthy();
    failNext = true;
    await user.click(within(menu).getByText("Worktree details"));
    const dialog = await screen.findByRole("dialog", { name: "Worktree details" });
    expect(dialog.textContent).toContain("No details");
    await user.click(button("Try again"));
    expect(details).toHaveBeenCalledWith("a");
    for (const value of [
      "/home/dev/.whaleshark/worktrees/a",
      "Session folder",
      branch,
      "origin/main",
      "a".repeat(40),
      "Ready",
      "Created",
    ])
      expect(dialog.textContent).toContain(value);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(branchButton()));
  });
  test("a missing worktree blocks button, Enter, Send now, steer and queue, keeps Stop and recovers on ready", async () => {
    const state = "missing";
    const source = createAgentSource({ sessions: [task(state)] });
    source.setQueue("a", [queueEntry("one")]);
    const { user } = renderApp({ source });
    await openSession();
    const now = await screen.findByRole("button", { name: "Send now" });
    expect(now.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(now);
    expect(source.unqueue).not.toHaveBeenCalled();
    expect(screen.getByRole("list", { name: "Queued messages" }).textContent).toContain(
      "Message one",
    );
    await user.type(message(), "hello{Enter}{Alt>}{Enter}{/Alt}");
    expect(button("Send").getAttribute("aria-description")).toContain(state);
    fireEvent.click(button("Send"));
    act(() =>
      source.put({ sessions: [session("a", { state: "working", worktree: { branch, state } })] }),
    );
    expect(button("Steer").getAttribute("aria-disabled")).toBe("true");
    await user.keyboard("{Enter}{Alt>}{Enter}{/Alt}");
    expect(source.send).not.toHaveBeenCalled();
    expect(button("Stop").disabled).toBe(false);
    await user.click(branchButton());
    const menu = await screen.findByRole("menu");
    expect(
      within(menu)
        .getByRole("menuitem", { name: "Remove worktree…" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    await user.keyboard("{Escape}");
    act(() => source.put({ sessions: [task("ready")] }));
    await user.click(button("Send"));
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "hello", "start");
  });
  test("the removed notice opens New session on the same project", async () => {
    const source = createMockSource({
      projects: [project("p1"), project("p2")],
      sessions: [{ ...task("removed"), project: "p2" }],
    });
    const { user } = renderApp({ source });
    await openSession();
    const main = within(screen.getByRole("main"));
    await user.click(main.getByRole("button", { name: "New session" }));
    expect(screen.getByRole("combobox", { name: "Project" }).textContent).toContain("p2");
  });
  test("a worktree_missing race restores the message and its attachments", async () => {
    const source = createAgentSource({ sessions: [task("ready")] });
    const { user } = renderApp({ source });
    await openSession();
    const pending = deferred<Outcome<void>>();
    source.send.mockReturnValueOnce(pending.promise);
    const draft = draftFor("a", "local");
    act(() =>
      draft.update({
        chips: uploaded([{ id: "a", name: "note", kind: "file", size: 1, mediaType: null }]),
      }),
    );
    await user.type(message(), "first{Enter}");
    expect(source.send).toHaveBeenCalledWith("a", "first", "start", ["a"]);
    await act(async () => pending.resolve(failed("Worktree gone", "worktree_missing")));
    expect(await screen.findByText("Worktree gone")).toBeTruthy();
    expect(message().value).toBe("first");
    expect(draft.read().chips).toHaveLength(1);
  });
  describe("removing a worktree", () => {
    const tree = { branch: "topic", state: "ready" } as const;
    const task = session("a", { worktree: tree });
    const branch = () => screen.getByRole("button", { name: "Branch topic" });
    const row = () => screen.getByRole("button", { name: /^Session a,/ });
    const dialog = () => screen.getByRole("dialog", { name: "Remove worktree" });
    const button = (name: string) =>
      within(dialog()).getByRole<HTMLButtonElement>("button", { name });
    const tick = () =>
      within(dialog()).getByRole("checkbox", { name: "Also delete the branch topic" });
    const remove = "Remove worktree";
    const lose = "Remove and lose these changes";
    const commit = "a".repeat(40);
    const first = "1".repeat(64);
    const second = "2".repeat(64);
    function report(change: Partial<WorktreeCheck> = {}): WorktreeCheck {
      return {
        present: true,
        changed: { count: 0, paths: [] },
        untracked: { count: 0, paths: [] },
        ignoredChanged: { count: 0, paths: [] },
        unpushed: { count: 0, more: false, commits: [] },
        operation: null,
        locked: null,
        submodules: false,
        branch: { name: "topic", tip: commit, delete: true },
        head: commit,
        fingerprint: first,
        ...change,
      };
    }
    const unpushed = report({
      branch: { name: "topic", tip: commit, delete: false },
      unpushed: { count: 1, more: false, commits: [{ id: "1234", subject: "First" }] },
    });
    async function setup(check = report()) {
      const source = createAgentSource({ sessions: [task, session("b")] });
      const checks = vi.spyOn(source, "checkWorktree").mockResolvedValue(ok(check));
      const removes = vi.spyOn(source, "removeWorktree");
      const { user } = renderApp({ source });
      await openSession();
      const start = async () => {
        await user.click(branch());
        await user.click(await screen.findByRole("menuitem", { name: "Remove worktree…" }));
        await screen.findByRole("dialog", { name: "Remove worktree" });
      };
      return { source, checks, removes, user, start };
    }
    test("Cancel starts focused, Escape ignores a late check and returns focus, and a failed check retries", async () => {
      const { start, user, checks, removes } = await setup();
      const late = deferred<Outcome<WorktreeCheck>>();
      checks.mockReturnValueOnce(late.promise).mockResolvedValueOnce(failed("Cannot check"));
      await start();
      await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
      expect(button(remove).disabled).toBe(true);
      await user.keyboard("{Escape}");
      await waitFor(() => expect(document.activeElement).toBe(branch()));
      await start();
      expect(await screen.findByText("Cannot check")).toBeTruthy();
      await act(async () => late.resolve(ok(unpushed)));
      expect(button(remove).disabled).toBe(true);
      await user.click(button("Try again"));
      expect(await screen.findByText("No changes reported")).toBeTruthy();
      expect(dialog().textContent).toContain("plans to delete");
      expect(dialog().textContent).toContain("agent and terminals");
      expect(dialog().textContent).toContain("nested ignored repositories");
      await user.click(button("Cancel"));
      expect(removes).not.toHaveBeenCalled();
    });
    test("only the displayed report's fingerprint and explicit tick are submitted once, even across an early directory change", async () => {
      const { source, start, user, removes } = await setup(unpushed);
      const late = deferred<Outcome<{ removed: true; folderLeft: true }>>();
      removes
        .mockResolvedValueOnce(
          ok({
            removed: false,
            check: {
              ...unpushed,
              fingerprint: second,
              unpushed: { count: 1, more: false, commits: [{ id: "abcd", subject: "New commit" }] },
            },
          }),
        )
        .mockReturnValueOnce(late.promise);
      await start();
      expect(dialog().textContent).toContain("plans to keep");
      expect(button(remove).disabled).toBe(false);
      expect(tick().getAttribute("aria-checked")).toBe("false");
      await user.click(tick());
      await user.click(button(lose));
      expect(removes).toHaveBeenCalledExactlyOnceWith("a", first, true);
      expect(
        await screen.findByText("The worktree changed since the check. Review it again."),
      ).toBeTruthy();
      expect(dialog().textContent).toContain("New commit");
      expect(tick().getAttribute("aria-checked")).toBe("false");
      await user.dblClick(button(remove));
      expect(removes).toHaveBeenCalledTimes(2);
      expect(removes).toHaveBeenLastCalledWith("a", second, false);
      expect(button(remove).disabled).toBe(true);
      await user.keyboard("{Escape}");
      expect(dialog()).toBeTruthy();
      act(() =>
        source.put({ sessions: [session("a", { worktree: { ...tree, state: "removed" } })] }),
      );
      await act(async () => late.resolve(ok({ removed: true, folderLeft: true })));
      expect(await screen.findByText(/Files remain at the worktree path/)).toBeTruthy();
      expect(screen.getByText(/This session's worktree was removed/)).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    test("the report covers all file lists, capped commits and a different HEAD, revealing controls", async () => {
      const paths = Array.from({ length: 20 }, (_, i) => "src/file" + i);
      const { start } = await setup({
        ...unpushed,
        head: "b".repeat(40),
        changed: { count: 21, paths },
        ignoredChanged: { count: 2, paths: [".env\tlocal", ".env"] },
        untracked: { count: 4, paths: ["new\u202e"] },
        unpushed: {
          count: 1000,
          more: true,
          commits: Array.from({ length: 10 }, (_, i) => ({
            id: "abcd" + i,
            subject: "part\n" + i,
          })),
        },
      });
      await start();
      const report = within(dialog());
      for (const name of [
        "Changed files (21)",
        "Changed ignored files (2)",
        "Untracked files (4)",
        "Unpushed commits (more than 1,000)",
      ])
        expect(report.getByRole("heading", { name })).toBeTruthy();
      for (const text of [
        "1 more",
        "3 more",
        "src/file19",
        ".env\\tlocal",
        "abcd9 part\\n9",
        commit,
        "b".repeat(40),
        "may not preserve",
      ])
        expect(dialog().textContent).toContain(text);
      expect(dialog().querySelector('[data-hidden-character="U+202E"]')).toBeTruthy();
      expect(button(lose).disabled).toBe(false);
    });
    test("a hold and a running turn block removal while reviewing, and a busy refusal keeps the report", async () => {
      const { source, removes, start, user } = await setup();
      await start();
      for (const current of [
        session("a", { state: "working", worktree: tree }),
        needing("a", "approval", undefined, { worktree: tree }),
      ]) {
        act(() => source.put({ sessions: [current] }));
        expect(button(remove).disabled).toBe(true);
        expect(dialog().textContent).toContain("The session is working");
      }
      act(() => source.put({ sessions: [task] }));
      for (const code of ["session_busy", "git_busy"]) {
        removes.mockResolvedValueOnce(failed(code, code));
        await user.click(button(remove));
        expect(dialog().textContent).toContain(code);
        expect(button(remove).disabled).toBe(false);
      }
    });
    test("a reconnect discards the report", async () => {
      const { start, source, removes } = await setup();
      await start();
      act(() => source.reconnect());
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(removes).not.toHaveBeenCalled();
    });
    test("the missing notice uses the check's presence independently of a missing branch", async () => {
      const { source, checks, user } = await setup({
        ...unpushed,
        branch: { name: "topic", tip: null, delete: false },
      });
      act(() =>
        source.put({ sessions: [session("a", { worktree: { ...tree, state: "missing" } })] }),
      );
      const action = () => screen.getByRole("button", { name: "Remove worktree…" });
      await user.click(action());
      expect(dialog().textContent).toContain("whole worktree");
      expect(dialog().textContent).toContain("recorded branch is gone");
      expect(within(dialog()).queryByRole("checkbox")).toBeNull();
      expect(button(lose).disabled).toBe(false);
      await user.click(button("Cancel"));
      checks.mockResolvedValueOnce(ok(report({ present: false, head: null })));
      await user.click(action());
      expect(dialog().textContent).toContain("cannot identify");
      expect(dialog().textContent).toContain("leave any files");
      expect(dialog().textContent).toContain("plans to delete");
    });
    test("an archived row opens the same dialog and reports leftover files over another session", async () => {
      const source = createMockSource({
        projects: [project("p1")],
        sessions: [{ ...task, archivedAt: 1 }, session("b")],
      });
      const removeCall = vi
        .spyOn(source, "removeWorktree")
        .mockResolvedValue(ok({ removed: true, folderLeft: true }));
      const { user } = renderApp({ source });
      await openSession("b");
      await user.click(screen.getByRole("button", { name: /^Archived/ }));
      fireEvent.contextMenu(row());
      await user.click(await screen.findByRole("menuitem", { name: "Remove worktree…" }));
      await screen.findByText("No changes reported");
      await user.click(button(remove));
      expect(removeCall).toHaveBeenCalledExactlyOnceWith("a", "a".repeat(64), false);
      expect(await screen.findByText(/Files remain at the worktree path/)).toBeTruthy();
      expect(screen.getByRole("main").textContent).toContain("Session b");
    });
  });
});

describe("cleaning up worktrees", () => {
  const command = commandById("worktrees.cleanup");
  const name = "Clean up worktrees";
  const again = "Make the plan again";
  const dialog = () => screen.getByRole("dialog", { name });
  const button = (name: string) =>
    within(dialog()).getByRole<HTMLButtonElement>("button", { name });
  const box = (name: string) => within(dialog()).getByRole("checkbox", { name });
  const remove = (title: string) => box("Remove the worktree of " + title);
  const deleting = () => box("Also delete the branch topic/a");
  const checked = (box: HTMLElement) => box.getAttribute("aria-checked");
  const kept = {
    ...proposal("a"),
    branchKept: true,
    unpushed: { count: 1, more: false, commits: [{ id: "aaaaaaa", subject: "Incomplete fix" }] },
  };
  const review = { ...plan, proposed: [kept, proposal("b")] };

  function setup(value: CleanupPlan = review) {
    const source = createMockSource({
      projects: [project("p1", "Repo")],
      sessions: [session("a"), session("b")],
    });
    const check = vi.spyOn(source, "cleanupPlan").mockResolvedValue(ok(value));
    const clean = vi.spyOn(source, "cleanUp");
    const { user } = renderApp({ source });
    return { source, check, clean, user };
  }

  async function start() {
    await act(async () => {
      expect(runCommand(command)).toBe(true);
    });
    await screen.findByRole("dialog", { name });
  }

  afterEach(() => vi.useRealTimers());

  test("the keyboard hands focus from the palette to Cancel and back to the original control", async () => {
    const { user, check, clean } = setup();
    const trigger = screen.getByRole("button", { name: "Search" });
    trigger.focus();
    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    await waitFor(() => expect(document.activeElement).toBe(within(palette).getByRole("combobox")));
    await user.keyboard("clean up worktrees{Enter}");
    await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
    expect(check).toHaveBeenCalledTimes(1);
    const first = remove("Session a");
    first.focus();
    await user.keyboard(" ");
    expect(checked(first)).toBe("false");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(clean).not.toHaveBeenCalled();
  });

  test("the Worktrees page keeps Settings open, drops cancelled plans and restores the button after Escape and Close", async () => {
    const { user, check, clean } = setup();
    const late = deferred<Outcome<CleanupPlan>>();
    check.mockReturnValueOnce(late.promise).mockResolvedValueOnce(ok({ ...plan, proposed: [] }));
    act(() => openSettings("worktrees"));
    const opener = await screen.findByRole("button", { name: command.title });
    await user.click(opener);
    expect(await screen.findByText("Checking worktrees…")).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(opener));
    expect(check.mock.calls[0]![0]?.aborted).toBe(true);
    await user.keyboard("{Enter}");
    await screen.findByText("No worktree is ready to clean up.");
    await act(async () => late.resolve(ok(review)));
    expect(dialog().textContent).not.toContain("Session a");
    await user.click(within(dialog()).getByText("Close"));
    await waitFor(() => expect(document.activeElement).toBe(opener));
    expect(screen.getByRole("dialog", { name: "Worktrees" })).toBeTruthy();
    expect(clean).not.toHaveBeenCalled();
  });

  test("an empty plan still explains every skip and the forge warning", async () => {
    const reasons = {
      working: "Working or needs you",
      starting: "Starting",
      recent: "Used in the last hour",
      terminal: "Open terminal",
      changes: "Uncommitted changes",
      operation: "Git operation in progress",
      locked: "Worktree locked",
      submodules: "Checked-out submodule",
      not_on_branch: "HEAD is off the recorded branch",
      nested_repository: "Nested repository",
      check_failed: "Check failed",
      not_checked: "Not checked this time",
    };
    const skipped = Object.keys(reasons).map((reason, i) => ({
      session: i === 0 ? "a" : String(i),
      branch: "branch-" + i,
      reason: reason as keyof typeof reasons,
      message: "note\n" + i,
    }));
    const { user } = setup({
      ...plan,
      proposed: [],
      skipped,
      skippedCount: 35,
      forge: "unreachable",
      forgeMessage: "Failed\tforge",
    });
    await start();
    const text = dialog().textContent;
    for (const part of [
      "No worktree is ready to clean up.",
      "Not proposed (35)",
      "Showing 12",
      "Session a · branch-0",
      "note\\n9",
      "note\\n10",
      "Failed\\tforge",
      "recently merged pull request",
      ...Object.values(reasons),
    ])
      expect(text).toContain(part);
    expect(within(dialog()).queryByRole("checkbox")).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name })).toBeNull();
  });

  test("the report orders evidence, caps titles by code point and reveals hidden characters in labels, paths and commits", async () => {
    const long = "🐋".repeat(99) + "\u202e";
    const { source } = setup({
      ...plan,
      proposed: [
        {
          ...kept,
          why: "idle",
          evidence: { lastUsed: T0 },
          branch: "ws/\u200bbranch",
          folder: "/tree\nfolder",
          unpushed: {
            count: 1000,
            more: true,
            commits: Array.from({ length: 10 }, (_, i) => ({
              id: "aaaaaa" + i,
              subject: "Subject\t" + i,
            })),
          },
        },
        { ...proposal("b"), present: false, evidence: { kind: "pullRequest", number: 123 } },
        proposal("missing"),
      ],
    });
    act(() =>
      source.put({
        sessions: [session("a", { title: long + "overflow" }), session("b", { title: "" })],
      }),
    );
    await start();
    expect(within(dialog()).getAllByRole("checkbox")[0]).toBe(remove("topic/b"));
    expect(remove("🐋".repeat(99) + "[U+202E]")).toBeTruthy();
    expect(box("Also delete the branch ws/[U+200B]branch")).toBeTruthy();
    expect(dialog().querySelectorAll("[data-hidden-character]").length).toBeGreaterThanOrEqual(3);
    expect(dialog().textContent).not.toContain("overflow");
    for (const text of [
      "Idle after 23 days",
      "Local refs may be stale",
      "never fetches",
      "ignored files",
      "close the agent",
      "Session history stays",
      "Repo",
      "Unknown project",
      "more than 1,000",
      "Subject\\t9",
      "/tree\\nfolder",
      "Last used " + new Date(T0).toLocaleString(),
      "Pull request #123 merged",
      "Merged into origin/main",
      "already gone",
      "try to delete",
      "stays by default",
      "can lose these commits",
    ])
      expect(dialog().textContent).toContain(text);
  });

  test("only the two reviewed sets are sent once, the branch tick clears, dismissal is blocked and results follow ids", async () => {
    const items = [kept, ...["b", "c", "d", "e", "f"].map(proposal)];
    const { source, user, clean } = setup({ ...plan, proposed: items });
    const pending = deferred<Outcome<{ results: CleanupResult[] }>>();
    clean.mockReturnValueOnce(pending.promise);
    await start();
    expect(checked(deleting())).toBe("false");
    expect(dialog().textContent).toContain("remote-tracking branch (1)");
    expect(button("Remove 6 worktrees").disabled).toBe(false);
    await user.click(deleting());
    await user.click(remove("Session a"));
    expect(checked(deleting())).toBe("false");
    expect(deleting().hasAttribute("data-disabled")).toBe(true);
    await user.click(remove("Session a"));
    expect(checked(deleting())).toBe("false");
    await user.click(deleting());
    await user.click(remove("Session b"));
    const submit = button("Remove 5 worktrees");
    act(() => {
      submit.click();
      submit.click();
    });
    expect(clean).toHaveBeenCalledExactlyOnceWith({
      plan: "opaque/plan",
      remove: ["a", "c", "d", "e", "f"],
      deleteBranches: ["a"],
    });
    expect(within(dialog()).getAllByText("Removing…")).toHaveLength(5);
    expect(remove("Session b").closest("li")?.textContent).not.toContain("Removing");
    for (const control of within(dialog()).getAllByRole("checkbox"))
      expect(control.hasAttribute("data-disabled")).toBe(true);
    expect(button("Cancel").disabled).toBe(true);
    await user.keyboard("{Escape}{Control>}k{/Control}");
    await user.click(button("Close"));
    expect(dialog()).toBeTruthy();
    act(() =>
      source.put({
        sessions: [session("a", { worktree: { branch: "topic/a", state: "removed" } })],
      }),
    );
    await act(async () =>
      pending.resolve(
        ok({
          results: [
            { session: "f", outcome: "not_started" },
            { session: "e", outcome: "refused", code: "busy", message: "Busy\nnow" },
            { session: "d", outcome: "changed" },
            { session: "c", outcome: "removed", branchDeleted: false, folderLeft: true },
            { session: "a", outcome: "removed", branchDeleted: true, folderLeft: false },
          ],
        }),
      ),
    );
    const row = (title: string) => remove(title).closest("li")!.textContent;
    expect(within(dialog()).getAllByText("Removed")).toHaveLength(2);
    expect(row("Session a")).toContain("Branch deleted");
    expect(row("Session b")).not.toContain("Removed");
    expect(row("topic/c")).toContain("Branch not deleted");
    expect(row("topic/c")).toContain("Files remain");
    expect(row("topic/d")).toContain("Changed since the check. Make the plan again");
    expect(row("topic/e")).toContain("Not removed. Busy\\nnow");
    expect(row("topic/f")).toContain("Not started. Time ran out");
    expect(button(again)).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name })).toBeNull();
  });

  test("an empty selection cannot submit and an expired plan starts over without either choice", async () => {
    useFakeClock();
    const { user, clean, check } = setup();
    clean
      .mockResolvedValueOnce(failed("Plan expired", "invalid_params"))
      .mockResolvedValueOnce(ok({ results: [{ session: "a", outcome: "changed" }] }));
    await start();
    await user.click(remove("Session a"));
    await user.click(remove("Session b"));
    expect(button("Remove 0 worktrees").disabled).toBe(true);
    fireEvent.click(button("Remove 0 worktrees"));
    expect(clean).not.toHaveBeenCalled();
    await user.click(remove("Session a"));
    await user.click(deleting());
    vi.setSystemTime(T0 + 11 * minute);
    await user.click(button("Remove 1 worktree"));
    expect(dialog().textContent).toContain("Plan expired");
    expect(dialog().textContent).not.toContain("unknown");
    check.mockResolvedValueOnce(ok({ ...review, plan: "fresh" }));
    await user.click(button(again));
    expect(checked(deleting())).toBe("false");
    expect(checked(remove("Session b"))).toBe("true");
    expect(document.activeElement).toBe(button("Cancel"));
    await user.click(button("Remove 2 worktrees"));
    expect(clean).toHaveBeenLastCalledWith({
      plan: "fresh",
      remove: ["a", "b"],
      deleteBranches: [],
    });
    expect(remove("Session b").closest("li")?.textContent).toContain("outcome is unknown");
    await user.click(button(again));
    expect(check).toHaveBeenCalledTimes(3);
    expect(clean).toHaveBeenCalledTimes(2);
  });

  test("a machine switch and return while removing discards the plan even with identical session ids", async () => {
    const entities = [sessionEntity("a", 1)];
    const { source, fake } = await liveSource({ entities });
    const { user } = renderApp({ source });
    await start();
    expect(dialog().textContent).toContain("forge");
    await act(async () => fake.replyTo("worktrees.cleanupPlan", result(plan)));
    await user.click(button("Remove 1 worktree"));
    await act(async () => {
      fake.setState(connectedState(2, "1", [], "remote"));
      fake.subscribed(2, {
        epoch: "e2",
        seq: 1,
        reset: true,
        entities: [machine("remote", 1), ...entities],
      });
    });
    expect(dialog().textContent).toContain("connection to the server was lost");
    expect(dialog().textContent).not.toContain(again);
    expect(dialog().textContent).toContain("outcome is unknown");
    await act(async () => {
      await restart(fake, entities, "e3", 3);
      fake.replyTo(
        "worktrees.cleanUp",
        result({ results: [{ session: "a", outcome: "changed" }] }),
      );
    });
    expect(button(again)).toBeTruthy();
    expect(within(dialog()).queryByRole("checkbox")).toBeNull();
    expect(fake.waiting().filter((method) => method.startsWith("worktrees."))).toEqual([]);
    await user.click(button(again));
    await act(async () =>
      fake.replyTo("worktrees.cleanupPlan", result({ ...plan, plan: "new" }, 3)),
    );
    expect(checked(remove("Title a"))).toBe("true");
  });

  test("archived names fill gaps only and later directory titles take precedence", async () => {
    const { source, fake } = await liveSource({ entities: [sessionEntity("a", 1)] });
    const retain = vi.spyOn(source, "retain");
    renderApp({ source });
    retain.mockClear();
    await start();
    await act(async () =>
      fake.replyTo(
        "worktrees.cleanupPlan",
        result({ ...plan, proposed: [proposal("a"), proposal("archived"), proposal("gone")] }),
      ),
    );
    expect(fake.requests.find((r) => r.method === "sessions.get")?.params).toEqual({
      sessions: ["archived", "gone"],
    });
    await act(async () =>
      fake.replyTo(
        "sessions.get",
        result({
          epoch: "e1",
          sessions: [sessionEntity("archived", 1, { title: "Old title", archivedAt: 100 })],
          missing: ["gone"],
        }),
      ),
    );
    expect(remove("Title a")).toBeTruthy();
    expect(remove("Old title")).toBeTruthy();
    expect(remove("topic/gone")).toBeTruthy();
    act(() => fake.changed(1, "e1", 1, 2, [sessionEntity("archived", 2, { title: "New title" })]));
    expect(remove("New title")).toBeTruthy();
    expect(retain).not.toHaveBeenCalled();
    expect(source.getState()?.archived.loaded).toBe(false);
  });
});
