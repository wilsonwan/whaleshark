import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { getDraft, setDraft } from "../composer/drafts";
import type { FilesReadResult } from "../files/source";
import { openedGit } from "../git/holder";
import { fileLists } from "../git/model";
import { ok, type Outcome } from "../sessions/project-actions";
import { click, deferred, field, item, page, start, type } from "../test/files";
import { showGitTab, startOpen, startPullRequest } from "../test/git";
import { session } from "../test/sessions";

afterEach(() => vi.useRealTimers());
const moved = session("s1", { worktree: { branch: "moved", state: "ready" } });
test.each([true, false])(
  "a remote move discards old Files reads and searches, hidden %s",
  async (hidden) => {
    const data = { "old.txt": { text: "before" } };
    const { source, files } = await start(data);
    const late = deferred<Outcome<FilesReadResult>>();
    files.read.mockReturnValueOnce(late.promise);
    await click(item(/^old.txt/));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    type("before");
    if (hidden) await showGitTab();
    const searches = files.search.mock.calls.length;
    const lists = files.list.mock.calls.length;
    Object.assign(data, { "new.txt": { text: "after" } });
    await act(async () => source.put({ sessions: [moved] }));
    await act(async () => vi.advanceTimersByTimeAsync(301));
    const focused = document.activeElement;
    await act(async () => late.resolve(ok(page("obsolete text"))));
    expect(document.activeElement).toBe(focused);
    if (hidden) {
      expect(files.list).toHaveBeenCalledTimes(lists);
      await click(screen.getByRole("tab", { name: "Files" }));
    }
    expect(files.search).toHaveBeenCalledTimes(searches);
    expect(field().value).toBe("");
    expect(item(/^new.txt/)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "old.txt" })).toBeNull();
    expect(document.body.textContent).not.toContain("obsolete text");
  },
);
test.each([true, false])(
  "a directory move replaces Git reads and selections but keeps drafts, hidden %s",
  async (hidden) => {
    const { sessions, git } = await startOpen({ options: { hold: ["generate", "diff"] } });
    const old = openedGit()!.store;
    await waitFor(() => expect(old.canPublish()).toBe(true));
    const status = old.getSnapshot().status;
    if (status.kind !== "shown") throw Error();
    act(() => {
      setDraft("s1", "composer text");
      old.setMessage("commit text");
      old.choose(fileLists(status.status.repository!).staged[0]!);
      old.openPublish();
      old.editPublish({ body: "written by me" });
    });
    expect(old.getSnapshot().suggestion?.kind).toBe("waiting");
    expect(old.getSnapshot().chosen).toBeTruthy();
    git.setHold(["status"]);
    act(() => old.refresh());
    const pending = [...git.pending()];
    expect(pending).toHaveLength(3);
    if (hidden) await act(async () => fireEvent.click(screen.getByRole("tab", { name: "Files" })));
    git.setHold(false);
    git.edit("s1", (repo) => {
      repo.branch = "moved";
      repo.folder = "/new";
    });
    await act(async () => sessions.put({ sessions: [moved] }));
    const focused = document.activeElement;
    await act(async () => {
      for (const call of pending) call.release();
    });
    expect(document.activeElement).toBe(focused);
    expect(old.getSnapshot().suggestion).toBeNull();
    if (hidden) await showGitTab();
    const store = openedGit()!.store;
    expect(store).not.toBe(old);
    expect(store.getSnapshot()).toMatchObject({
      status: { kind: "shown", status: { folder: "/new" } },
      chosen: null,
      diff: { kind: "none" },
      message: "commit text",
      form: { body: "written by me", title: "" },
      suggestion: null,
    });
    expect(getDraft("s1")).toBe("composer text");
  },
);

test("Files remounts without the old viewer when the parent moves", async () => {
  const { source, files } = await start({ "old.txt": { text: "old" } });
  act(() => source.put({ sessions: [session("s1", { parent: "s2" })] }));
  await click(item(/^old.txt/));
  expect(screen.getByRole("region", { name: "old.txt" })).toBeTruthy();
  const search = field();
  files.list.mockClear();
  await act(async () => source.put({ sessions: [session("s2", { worktree: moved.worktree })] }));
  expect(files.list).toHaveBeenCalledExactlyOnceWith("s1", "");
  expect(field()).not.toBe(search);
  expect(screen.queryByRole("region", { name: "old.txt" })).toBeNull();
});

test.each([true, false])(
  "a parent move retires the child's pending Git suggestion, hidden %s",
  async (hidden) => {
    const { sessions, git } = await startOpen({
      sessions: [session("s1", { parent: "s2" }), session("s2")],
      options: { hold: ["generate"] },
    });
    const old = openedGit()!.store;
    await waitFor(() => expect(old.canPublish()).toBe(true));
    act(() => old.openPublish());
    expect(old.getSnapshot().suggestion?.kind).toBe("waiting");
    if (hidden) await click(screen.getByRole("tab", { name: "Files" }));
    git.edit("s1", (repo) => {
      repo.folder = "/parent-tree";
    });
    await act(async () =>
      sessions.put({ sessions: [session("s2", { worktree: moved.worktree })] }),
    );
    await act(async () => git.pending()[0]!.release());
    expect(old.getSnapshot().suggestion).toBeNull();
    if (hidden) await showGitTab();
    const next = openedGit()!.store;
    expect(next).not.toBe(old);
    expect(next.getSnapshot()).toMatchObject({
      suggestion: null,
      status: { status: { folder: "/parent-tree" } },
    });
  },
);

test.each(["row", "composer"])(
  "restoring a publish draft after a move leaves focus on the %s",
  async (target) => {
    const { sessions, git, user } = await startPullRequest();
    await user.click(await screen.findByRole("button", { name: "Publish" }));
    const row = document.querySelector<HTMLButtonElement>('[data-row-id="s1"]')!;
    const invoker = target === "row" ? row : screen.getByPlaceholderText("Send a message");
    if (target === "row") {
      vi.spyOn(sessions, "moveToWorktree").mockResolvedValueOnce(
        ok({
          session: moved,
          moved: { paths: 1, untrackedBytes: 0 },
          left: { paths: [], count: 0 },
          submodules: { paths: [], count: 0 },
          copied: { files: 0, bytes: 0, skipped: [], skippedCount: 0, limit: null },
        }),
      );
      fireEvent.contextMenu(row);
      await user.click(await screen.findByRole("menuitem", { name: "Move to worktree…" }));
      await user.click(await screen.findByRole("button", { name: "Move" }));
      await waitFor(() => expect(document.activeElement).toBe(row));
    } else invoker.focus();
    const root = screen.getByRole("form", { name: "Publish pull request" });
    expect(root.isConnected).toBe(true);
    git.setHold(["status"]);
    await act(async () => sessions.put({ sessions: [moved] }));
    await act(async () => git.pending()[0]!.release());
    expect(screen.getByRole("form", { name: "Publish pull request" })).toBeTruthy();
    expect(document.activeElement).toBe(
      target === "row" ? document.querySelector('[data-row-id="s1"]') : invoker,
    );
    expect(root.isConnected).toBe(false);
  },
);
test.each([
  ["removed", "This session's worktree was removed."],
  ["missing", "This session's worktree is gone."],
] as const)(
  "a %s worktree replaces Git, Changes and Files with what happened to it",
  async (state, text) => {
    const ready = session("s1", { title: "Alpha", worktree: { branch: "work", state: "ready" } });
    const { sessions } = await startOpen({ sessions: [ready] });
    await screen.findByRole("button", { name: "Push" });
    await act(async () =>
      sessions.put({ sessions: [{ ...ready, worktree: { branch: "work", state } }] }),
    );
    expect(screen.getByRole("tabpanel").textContent).toBe(text);
    await click(screen.getByRole("tab", { name: "Changes" }));
    expect(screen.getByRole("tabpanel").textContent).toBe(text);
    await click(screen.getByRole("tab", { name: "Files" }));
    expect(screen.getByRole("tabpanel").textContent).toBe(text);
  },
);
