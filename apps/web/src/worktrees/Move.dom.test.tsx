import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { commandById } from "../commands/registry";
import type { FilesReadResult } from "../files/source";
import { createMockGitSource } from "../git/mock-source";
import type { GitStatus } from "../git/source";
import type { MoveResult } from "../sessions/data";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { createAgentSource, deferred, openSession } from "../test/agents";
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
import { needing, project, session } from "../test/sessions";
import { folderOwner } from "../sessions/model";

afterEach(() => vi.useRealTimers());
const command = commandById("session.moveToWorktree");
const tree = { state: "ready", branch: "topic" } as const;
const moved = session("a", { worktree: tree });
const paths = Array.from({ length: 20 }, (_, i) =>
  i === 19 ? "x".repeat(4095) + "\t" : "file" + i,
);
const result: MoveResult = {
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
const button = (name = "Move") => within(dialog()).getByRole<HTMLButtonElement>("button", { name });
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
  await act(async () => pending.resolve(ok(result)));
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
  move.mockResolvedValueOnce(ok(result));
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

test("a stale success on a replaced connection cannot claim the new session", async () => {
  const { source, start, user, move } = await setup();
  const late = deferred<Outcome<MoveResult>>();
  move.mockReturnValueOnce(late.promise);
  await start();
  await user.click(button());
  act(() => source.reconnect());
  await act(async () => late.resolve(ok(result)));
  expect(dialog().textContent).toContain("outcome of the move is unknown");
  expect(screen.queryByText(/Moved 32/)).toBeNull();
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

test("an inherited worktree removes Move from the row and the palette", async () => {
  const { source } = await setup("a");
  act(() =>
    source.put({ sessions: [session("a", { parent: "b" }), session("b", { worktree: tree })] }),
  );
  fireEvent.contextMenu(row());
  await screen.findByRole("menu");
  expect(screen.queryByRole("menuitem", { name: "Move to worktree…" })).toBeNull();
  expect(command.available()).toBe(false);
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
  const chain = Array.from({ length: 10 }, (_, i) => session(String(i), { parent: String(i + 1) }));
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
