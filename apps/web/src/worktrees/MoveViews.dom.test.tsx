import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { getDraft, setDraft } from "../composer/drafts";
import type { FilesReadResult } from "../files/source";
import { openedGit } from "../git/holder";
import { fileLists } from "../git/model";
import { ok, type Outcome } from "../sessions/project-actions";
import { click, deferred, field, item, page, start, type } from "../test/files";
import { showGitTab, startOpen } from "../test/git";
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
