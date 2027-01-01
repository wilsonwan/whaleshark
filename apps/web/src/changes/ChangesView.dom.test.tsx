import { handledShortcut } from "../test/keys";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { useFastClock } from "../test/fast-clock";
import type { FileChange } from "../diff";
import { createMockGitSource } from "../git/mock-source";
import { createMockSource } from "../sessions/mock";
import { openSettings } from "../shell";
import { showToolsTab } from "../shell/tools-tab";
import { renderApp } from "../test/app";
import { openSession, replaceRepository, repositoryOf } from "../test/git";
import { connectedState } from "../test/server";
import { project, session } from "../test/sessions";
import { agentItem, toolItem, userItem } from "../test/timeline";
import { filledAtOnce } from "./filling";
import { resetSeenFiles, SeenFiles } from "./seen";

beforeEach(useFastClock);

const change = (path: string, text: string): FileChange => ({
  change: "modified",
  path,
  binary: false,
  hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: "added", text }] }],
});

function startLong() {
  const items = Array.from({ length: 400 }, (_, index) =>
    index % 40 === 1
      ? toolItem(index + 1, { kind: "edit", changes: [change(`src/e${index}.ts`, "one")] })
      : userItem(index + 1),
  );
  items[4] = toolItem(5, { kind: "command", command: "touch x", exitCode: 0, output: null });
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s1", { title: "Alpha" })],
    timelines: { s1: items },
  });
  const git = createMockGitSource({ repositories: { s1: repositoryOf() } });
  return { source, git, edited: items.flatMap((_, i) => (i % 40 === 1 ? [`src/e${i}.ts`] : [])) };
}

function start(extra: ReturnType<typeof toolItem>[] = []) {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s1", { title: "Alpha" })],
    timelines: {
      s1: [
        userItem(1),
        toolItem(2, { kind: "edit", changes: [change("src/first.ts", "one")] }),
        userItem(3),
        toolItem(4, { kind: "edit", changes: [change("src/second.ts", "two")] }),
        ...extra,
      ],
    },
  });
  const git = createMockGitSource({ repositories: { s1: repositoryOf() } });
  return { ...renderApp({ source, git }), git, source };
}

async function showTab(tab: "changes" | "git") {
  await act(async () => {
    showToolsTab(tab);
    await Promise.resolve();
  });
}

async function showChanges() {
  await openSession("s1");
  await showTab("changes");
  return screen.getByRole("tabpanel");
}

const files = (panel: HTMLElement) =>
  within(panel)
    .getAllByRole("region")
    .map((region) => region.getAttribute("aria-label"))
    .filter((name) => name?.startsWith("src/"));

const range = (panel: HTMLElement) =>
  within(panel).getByRole("combobox", { name: "Changes to show" });

async function chooseRange(
  user: ReturnType<typeof start>["user"],
  panel: HTMLElement,
  name: string,
) {
  await user.click(range(panel));
  await user.click(await screen.findByRole("option", { name }));
}

test("This session shows both edited files, which fold one by one or all at once", async () => {
  const { user } = start();
  const panel = await showChanges();
  await within(panel).findByRole("region", { name: "src/second.ts" });
  expect(files(panel)).toEqual(["src/first.ts", "src/second.ts"]);
  expect(within(panel).queryByText(/not listed here/)).toBeNull();
  const first = within(panel).getByRole("button", { name: /first\.ts/, expanded: true });
  await user.click(first);
  expect(first.getAttribute("aria-expanded")).toBe("false");
  await user.click(within(panel).getByRole("button", { name: "Expand all" }));
  expect(first.getAttribute("aria-expanded")).toBe("true");
  await user.click(within(panel).getByRole("button", { name: "Collapse all" }));
  expect(within(panel).getAllByRole("button", { expanded: false })).toHaveLength(2);
});

test("Last turn stops at an agent turn notice on the newest page", async () => {
  const { source, git } = startLong();
  const older = vi.fn(() => Promise.reject(new Error("lost")));
  source.fetchTimeline = (_id, before) =>
    before !== undefined
      ? older()
      : Promise.resolve({
          hasOlder: true,
          items: [
            { ...userItem(399), kind: "notice", text: "Command finished", startsTurn: true },
            toolItem(400, { kind: "edit", changes: [change("src/latest.ts", "latest")] }),
          ],
        });
  const { user } = renderApp({ source, git });
  const panel = await showChanges();
  older.mockClear();
  await chooseRange(user, panel, "Last turn");
  await within(panel).findByRole("region", { name: "src/latest.ts" });
  expect(older).not.toHaveBeenCalled();
});

test("Commits pages back, shows the chosen diff and keeps the list", async () => {
  const { user, git } = start();
  const panel = await showChanges();
  const id = "c".repeat(40);
  const at = Date.now() - 8 * 60_000;
  const pages = vi.spyOn(git, "commits").mockImplementation(async (_, offset) => ({
    ok: true as const,
    value: {
      base: "origin/main",
      commits: [
        {
          id: offset ? id : "b".repeat(40),
          subject: offset ? "Earlier" : "Latest",
          at,
        },
      ],
      more: !offset,
    },
  }));
  await chooseRange(user, panel, "Commits");
  const more = await within(panel).findByText("Show more");
  pages.mockResolvedValueOnce({
    ok: false,
    failure: { code: "git_failed", message: "Could not read the next page." },
  });
  await user.click(more);
  await within(panel).findByText("Could not read the next page.");
  expect(within(panel).getByText("Latest")).toBeTruthy();
  await user.click(within(panel).getByRole("button", { name: "Try again" }));
  await within(panel).findByText("Earlier");
  expect(pages).toHaveBeenLastCalledWith("s1", 1, "auto");
  expect(within(panel).getByText("Latest")).toBeTruthy();
  const times = within(panel).getAllByTitle(new Date(at).toLocaleString("en-GB"));
  expect(times.map((time) => time.textContent)).toEqual(["8m", "8m"]);
  await user.click(await within(panel).findByText("cccccccc"));
  await within(panel).findByText("Welcome!");
  expect(git.calls).toContainEqual({
    action: "baseFiles",
    session: "s1",
    params: { commit: id, details: true },
  });
  expect(git.calls).toContainEqual({
    action: "diff",
    session: "s1",
    params: { side: "commit", commit: id, path: "welcome.md" },
  });
  const seen = () => within(panel).getByRole("button", { name: "Seen" });
  await user.click(seen());
  expect(seen().getAttribute("aria-pressed")).toBe("true");
  await user.click(within(panel).getByRole("button", { name: /Commits.*Earlier/ }));
  expect(within(panel).getByText("Earlier")).toBeTruthy();
  expect(within(panel).queryByText("Show more")).toBeNull();
  await user.click(within(panel).getByText("Latest"));
  await within(panel).findByText("Welcome!");
  expect(seen().getAttribute("aria-pressed")).toBe("false");
  await user.click(seen());
  await user.click(within(panel).getByRole("button", { name: /Commits.*Latest/ }));
  await user.click(within(panel).getByText("Earlier"));
  await waitFor(() => expect(seen().getAttribute("aria-pressed")).toBe("true"));
  resetSeenFiles();
});
test.each([false, true])("refresh drops commits that reached the base (more %s)", async (more) => {
  const { user, git } = start();
  const panel = await showChanges();
  const commit = (subject: string) => ({ subject, id: subject[0]!.repeat(40), at: Date.now() });
  let commits = [commit("alpha"), commit("beta"), commit("charlie")];
  const pages = vi.spyOn(git, "commits").mockImplementation(async (_, offset) => ({
    ok: true as const,
    value: {
      base: "origin/main",
      commits: offset ? [commit("first")] : commits,
      more: more && !offset,
    },
  }));
  await chooseRange(user, panel, "Commits");
  await within(panel).findByText("beta");
  if (more) {
    await user.click(within(panel).getByText("Show more"));
    await within(panel).findByText("first");
  }
  pages.mockClear();
  commits = more ? [commit("alpha"), commit("delta"), commit("echo")] : [commit("alpha")];
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await waitFor(() => expect(pages).toHaveBeenCalledTimes(1));
  expect(within(panel).queryByText("first")).toBeNull();
  expect(within(panel).queryByText("beta")).toBeNull();
  expect(within(panel).queryByText("charlie")).toBeNull();
  within(panel).getByText("alpha");
  if (more) within(panel).getByText("delta");
});

test("refresh rechecks the older commits when the first 50 still match", async () => {
  const { user, git } = start();
  const panel = await showChanges();
  const commits = Array.from({ length: 60 }, (_, index) => ({
    id: index.toString(16).padStart(40, "0"),
    subject: "Commit " + (index + 1),
    at: Date.now(),
  }));
  vi.spyOn(git, "commits").mockImplementation(async (_, offset = 0) => ({
    ok: true as const,
    value: {
      base: "origin/main",
      commits: commits.slice(offset, offset + 50),
      more: commits.length > offset + 50,
    },
  }));
  await chooseRange(user, panel, "Commits");
  await user.click(await within(panel).findByText("Show more"));
  await within(panel).findByText("Commit 60");
  commits.splice(55);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  within(panel).getByText("Commit 55");
  expect(within(panel).queryByText("Commit 56")).toBeNull();
  expect(within(panel).queryByText("Show more")).toBeNull();
});

test("a finished turn refreshes the list but leaves an open commit alone", async () => {
  const { user, git, source } = start();
  const panel = await showChanges();
  const commit = (subject: string) => ({ subject, id: subject[0]!.repeat(40), at: Date.now() });
  let first = [commit("before")];
  let more = false;
  const pages = vi.spyOn(git, "commits").mockImplementation(async (_, offset) => ({
    ok: true as const,
    value: {
      base: "origin/main",
      commits: offset ? [commit("earlier")] : first,
      more: !offset || more,
    },
  }));
  const finishTurn = async () => {
    for (const state of ["working", "idle"] as const)
      await act(async () => source.put({ sessions: [session("s1", { title: "Alpha", state })] }));
  };
  await chooseRange(user, panel, "Commits");
  await user.click(await within(panel).findByText("Show more"));
  const earlier = await within(panel).findByText("earlier");
  first = [commit("added"), ...first];
  await finishTurn();
  await within(panel).findByText("added");
  expect(within(panel).getByText("earlier")).toBe(earlier);
  expect(within(panel).queryByText("Show more")).toBeNull();
  first = [commit("changed")];
  await finishTurn();
  const changed = await within(panel).findByText("changed");
  expect(within(panel).queryByText("earlier")).toBeNull();
  more = true;
  await user.click(within(panel).getByText("Show more"));
  await within(panel).findByText("earlier");
  within(panel).getByText("Show more");
  await user.click(changed);
  await within(panel).findByText("Welcome!");
  pages.mockClear();
  first = [commit("fresh"), ...first];
  await finishTurn();
  expect(pages).not.toHaveBeenCalled();
  expect(within(panel).getByText("Welcome!")).toBeTruthy();
  let release: () => void;
  pages.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ ok: true, value: { base: "origin/main", commits: first, more } });
      }),
  );
  await user.click(within(panel).getByRole("button", { name: /Commits.*changed/ }));
  expect(within(panel).queryByText("Show more")).toBeNull();
  await act(async () => release());
  await within(panel).findByText("fresh");
  within(panel).getByText("Show more");
  within(panel).getByText("earlier");
});
test.each([
  ["Not committed", false],
  ["Against base branch", false],
  ["Commits", false],
  ["Against base branch", true],
  ["Commits", true],
] as const)("start Git from %s shows new files (retry %s)", async (name, retry) => {
  const { user, source, git } = start();
  const read = git.status;
  const status = vi
    .spyOn(git, "status")
    .mockResolvedValue({ ok: true, value: { folder: "/notes", repository: null } });
  const init = vi.spyOn(source, "startGit").mockImplementation(async () => {
    replaceRepository(git, "s1", { head: null, files: [{ path: "notes.txt", worktree: "new" }] });
    status.mockImplementation(read);
    if (retry) git.fail({ action: "status", code: "failed", message: "Git is busy.", once: true });
    return { ok: true, value: undefined };
  });
  const panel = await showChanges();
  await chooseRange(user, panel, name);
  await user.click(await screen.findByText("Start Git here"));
  if (retry) await user.click(await within(panel).findByRole("button", { name: "Try again" }));
  await waitFor(() => expect(range(panel).textContent).toContain("Not committed"));
  expect(init).toHaveBeenCalledWith({ session: "s1" });
  await waitFor(() => expect(screen.queryByText("Start Git here")).toBeNull());
  await within(panel).findByRole("region", { name: "notes.txt, New" });
});

test.each(["Not committed", "Against base branch", "Commits"])(
  "starting Git in settings refreshes the open folder in %s",
  async (name) => {
    const { user, source, git } = start();
    const read = git.status;
    const status = vi
      .spyOn(git, "status")
      .mockResolvedValue({ ok: true, value: { folder: "/notes", repository: null } });
    vi.spyOn(source, "listBases").mockResolvedValueOnce({
      ok: false,
      failure: { code: "not_a_repository", message: "No Git" },
    });
    const init = source.startGit;
    vi.spyOn(source, "startGit").mockImplementation((target) => {
      status.mockImplementation(read);
      return init(target);
    });
    const panel = await showChanges();
    await chooseRange(user, panel, name);
    await within(panel).findByText("Start Git here");
    act(() => openSettings("projects"));
    const dialog = within(await screen.findByRole("group", { name: "Folders" }));
    await user.click(dialog.getByRole("button", { name: "Actions for p1" }));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: "Worktrees" }));
    await user.click(await dialog.findByText("Start Git here"));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("group", { name: "Folders" })).toBeNull();
    await within(panel).findByRole("region", { name: "notes.txt, New" });
    expect(range(panel).textContent).toBe("Not committed");
  },
);

test("switching Git ranges reads files added elsewhere", async () => {
  const { user, git } = start();
  const panel = await showChanges();
  await chooseRange(user, panel, "Commits");
  await within(panel).findByText("Add a welcome note");
  replaceRepository(git, "s1", { files: [{ path: "fresh", worktree: "new" }] });
  await chooseRange(user, panel, "Not committed");
  await within(panel).findByRole("region", { name: "fresh, New" });
});

test("Show more keeps a staged deletion beside its replacement", async () => {
  const { user, git } = start();
  const read = git.status;
  vi.spyOn(git, "status").mockImplementation(async (id, after) => {
    const file = after ? { path: "foo", worktree: "new" } : { path: "foo", head: "old" };
    replaceRepository(git, id, { files: [file] });
    const result = await read(id);
    if (!result.ok || after) return result;
    return { ok: true, value: { ...result.value, next: { group: 1, path: "foo" } } };
  });
  const panel = await showChanges();
  await chooseRange(user, panel, "Not committed");
  await within(panel).findByRole("region", { name: "foo, Staged" });
  await user.click(await within(panel).findByText("Show more"));
  await within(panel).findByRole("region", { name: "foo, New" });
  expect(within(panel).getByRole("region", { name: "foo, Staged" })).toBeTruthy();
});

test("a failed turn-end refresh cannot report a clean folder", async () => {
  const { user, git, source } = start();
  replaceRepository(git, "s1", { files: [] });
  act(() => source.put({ sessions: [session("s1", { state: "working" })] }));
  const panel = await showChanges();
  await chooseRange(user, panel, "Not committed");
  await within(panel).findByText("No changes to commit");
  replaceRepository(git, "s1", { files: [{ path: "fresh", worktree: "new" }] });
  git.fail({ action: "status", code: "failed", message: "Git is busy.", once: true });
  await act(async () => source.put({ sessions: [session("s1", { state: "idle" })] }));
  expect(within(panel).queryByText("No changes to commit")).toBeNull();
  within(panel).getByText("Git is busy.");
  await user.click(within(panel).getByRole("button", { name: "Try again" }));
  await within(panel).findByRole("region", { name: "fresh, New" });
  expect(within(panel).queryByText("Git is busy.")).toBeNull();
});

test("Show more keeps the next Changes page on focus", async () => {
  const { user, git } = start();
  const read = git.status;
  let first = "a";
  let head = "1".repeat(40);
  let commit = false;
  const pages = vi.spyOn(git, "status").mockImplementation(async (id, after) => {
    if (after && commit) {
      commit = false;
      head = "2".repeat(40);
      first = "ab";
    }
    replaceRepository(git, id, { head, files: [{ path: after ? "b" : first, worktree: "new" }] });
    const result = await read(id);
    if (!result.ok || after) return result;
    return { ok: true, value: { ...result.value, next: { group: 3, path: first } } };
  });
  const panel = await showChanges();
  await chooseRange(user, panel, "Not committed");
  await user.click(await within(panel).findByText("Show more"));
  const second = await within(panel).findByRole("region", { name: "b, New" });
  expect(within(panel).getByRole("region", { name: "a, New" })).toBeTruthy();
  expect(within(panel).queryByText("Show more")).toBeNull();
  pages.mockClear();
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(pages).toHaveBeenLastCalledWith("s1", { group: 3, path: "a" });
  expect(within(panel).getByRole("region", { name: "b, New" })).toBe(second);
  expect(within(panel).queryByText("Show more")).toBeNull();

  first = "aa";
  git.fail({ action: "status", code: "failed", message: "Git is busy.", once: true });
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  within(panel).getByText("Git is busy.");
  expect(second.isConnected).toBe(true);
  await user.click(within(panel).getByRole("button", { name: "Try again" }));
  await within(panel).findByRole("region", { name: "aa, New" });
  expect(pages).toHaveBeenLastCalledWith("s1", { group: 3, path: "aa" });
  expect(second.isConnected).toBe(true);
  expect(within(panel).queryByRole("region", { name: "a, New" })).toBeNull();

  commit = true;
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  within(panel).getByRole("region", { name: "ab, New" });
  expect(pages).toHaveBeenLastCalledWith("s1", { group: 3, path: "ab" });
  expect(within(panel).getByRole("region", { name: "b, New" })).toBe(second);
  expect(within(panel).queryByText("Show more")).toBeNull();
});

test("Changes never offers Git inside a Git directory", async () => {
  const { user, git } = start();
  vi.spyOn(git, "status").mockResolvedValue({
    ok: true,
    value: { folder: "/notes/.git", repository: null, gitDirectory: true },
  });
  const panel = await showChanges();
  await chooseRange(user, panel, "Not committed");
  await screen.findByText(
    "This is Git’s own folder. Choose the folder that contains your project files.",
  );
  expect(screen.queryByText("Start Git here")).toBeNull();
});

test.each(["Not committed", "Against base branch", "Commits"])(
  "Changes shows the parent repository without offering Git in %s",
  async (name) => {
    const { user, git } = start();
    const result = await git.status("s1");
    if (!result.ok) throw new Error("Expected status");
    vi.spyOn(git, "status").mockResolvedValue({
      ok: true,
      value: { ...result.value, folder: "/work/sub" },
    });
    const panel = await showChanges();
    await chooseRange(user, panel, name);
    await screen.findByText("This folder is inside another Git repository.");
    expect(screen.queryByText("Start Git here")).toBeNull();
  },
);

test("an older server has no Commits choice", async () => {
  const { user, source, git } = start();
  vi.spyOn(git, "status").mockResolvedValue({
    ok: true,
    value: { folder: "/notes", repository: null },
  });
  vi.spyOn(source, "getConnection").mockReturnValue({
    source: "server",
    state: connectedState(1),
    live: true,
    tooOld: false,
    machine: "Computer",
  });
  const panel = await showChanges();
  await user.click(range(panel));
  await screen.findByRole("option", { name: "Against base branch" });
  expect(screen.queryByRole("option", { name: "Commits" })).toBeNull();
  expect(screen.queryByRole("option", { name: "Choose turn" })).toBeNull();
  await user.click(screen.getByRole("option", { name: "Not committed" }));
  await screen.findByText("This folder is not a Git repository.");
  expect(screen.queryByText("Start Git here")).toBeNull();
});

async function turnPanel() {
  const { git, user } = start();
  const turns = [3, 2, 1].map((number) => ({
    number,
    at: 1700000000000 + number,
    turn: 2 * number - 1,
  }));
  const paths = ["src/command.ts", "src/open.ts", "src/saved.ts"];
  Object.assign(git, {
    turnChanges: async (_session: string, turn = 5) => ({
      ok: true,
      value: {
        turns,
        selected: turn,
        state: turn === 1 ? "unavailable" : "ready",
        more: false,
        files: turn === 3 ? paths.map((path) => ({ path, change: "added", uncertain: true })) : [],
      },
    }),
    turnDiff: async (_session: string, turn: number, path: string) => ({
      ok: true,
      value: {
        diff: { ...change(path, "from command " + turn), linesOmitted: 0 },
        shown: true,
        added: path === paths[0] ? 60 : 1,
        removed: 0,
      },
    }),
  });
  const panel = await showChanges();
  const choose = async (number: number) => {
    await user.click(await within(panel).findByRole("combobox", { name: "Turn" }));
    await user.click(
      await screen.findByRole("option", { name: new RegExp("Turn " + number + " ·") }),
    );
  };
  return { panel, user, choose, paths, git };
}

test("Last turn distinguishes a saved empty comparison from reported edits", async () => {
  const { panel, user } = await turnPanel();
  await chooseRange(user, panel, "Last turn");
  await within(panel).findByText("No files changed during this turn.");
});

test("Choose turn reads command work by sequence and totals the files", async () => {
  const { panel, user, choose, paths } = await turnPanel();
  await chooseRange(user, panel, "Choose turn");
  await choose(2);
  await within(panel).findByText(/3 files · \+62 −0/);
  expect(files(panel)).toEqual(paths.map((path) => path + ", added · Uncertain origin"));
  expect(within(panel).getByText(/Someone else may have changed/)).toBeTruthy();
});

test("Choose turn limits the incomplete fallback to the requested turn", async () => {
  const { panel, user, choose } = await turnPanel();
  await chooseRange(user, panel, "Choose turn");
  await choose(1);
  await within(panel).findByText(/Reported edits only/);
  await within(panel).findByRole("region", { name: "src/first.ts" });
  expect(files(panel)).toEqual(["src/first.ts"]);
});

test("a failed comparison can be retried and a late answer cannot replace another turn", async () => {
  const { panel, user, choose, git } = await turnPanel();
  const read = git.turnChanges!;
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = vi
    .fn(read)
    .mockResolvedValueOnce({ ok: false, failure: { message: "Cannot read saved changes." } })
    .mockImplementation(async (id, turn) => {
      if (turn === 3) await waiting;
      return read(id, turn);
    });
  git.turnChanges = first;
  await chooseRange(user, panel, "Choose turn");
  await within(panel).findByText("Cannot read saved changes.");
  await user.click(within(panel).getByRole("button", { name: "Try again" }));
  await choose(2);
  expect(first).toHaveBeenCalledWith("s1", 3);
  await choose(3);
  await within(panel).findByText("No files changed during this turn.");
  await act(async () => {
    release();
    await waiting;
  });
  expect(within(panel).getByText("No files changed during this turn.")).toBeTruthy();
});

test("Last turn shows only the last edit", async () => {
  const { user } = start();
  const panel = await showChanges();
  await chooseRange(user, panel, "Last turn");
  await within(panel).findByRole("region", { name: "src/second.ts" });
  expect(files(panel)).toEqual(["src/second.ts"]);
});

test("Git and Changes show a mode change with no line edits", async () => {
  const { user, git } = start();
  const path = "build.sh";
  replaceRepository(git, "s1", {
    files: [{ path, head: "one\n", index: "one\n", worktree: "two\n" }],
  });
  git.diff = async () => ({
    ok: true,
    value: {
      diff: { path, change: "modified", binary: false, hunks: [], linesOmitted: 0 },
      mode: { before: "100644", after: "100755" },
      shown: true,
      added: 0,
      removed: 0,
    },
  });
  const message = "This file can now be run.";
  const panel = await showChanges();
  await chooseRange(user, panel, "Not committed");
  await within(panel).findByText(message);
  expect(within(panel).queryByText("No changes here now.")).toBeNull();
  await showTab("git");
  await user.click(await screen.findByRole("button", { name: "build.sh, modified" }));
  await screen.findByText(message);
  expect(screen.queryByText(/has no changes here now/)).toBeNull();
});

test("Against base branch asks for the diffs again without whitespace", async () => {
  const { user, git } = start();
  const panel = await showChanges();
  await chooseRange(user, panel, "Against base branch");
  await within(panel).findByText(/Compared with where this branch left/);
  expect(
    within(panel)
      .getAllByRole("region")
      .filter((region) => region.tagName === "SECTION").length,
  ).toBeGreaterThan(0);
  const diffs = () => git.calls.flatMap((call) => (call.action === "diff" ? [call.params] : []));
  await waitFor(() => expect(diffs().some((params) => params.side === "base")).toBe(true));
  expect(diffs().some((params) => params.ignoreWhitespace)).toBe(false);
  await user.click(within(panel).getByRole("button", { name: "Ignore whitespace" }));
  await waitFor(() =>
    expect(diffs().some((params) => params.side === "base" && params.ignoreWhitespace)).toBe(true),
  );
});

test("This session names a file inside the session's folder from that folder, and a command in the range says its files are not listed and leads to Not committed", async () => {
  const { user } = start([
    toolItem(5, { kind: "edit", changes: [change("/code/p1/lib/util.ts", "three")] }),
    toolItem(6, { kind: "edit", changes: [change("/elsewhere/notes.md", "four")] }),
    toolItem(7, { kind: "command", command: "touch x", exitCode: 0, output: null }),
  ]);
  const panel = await showChanges();
  const inside = await within(panel).findByRole("region", { name: "lib/util.ts" });
  const header = within(inside).getByRole("button", { expanded: true });
  expect(header.textContent).toContain("util.ts");
  expect(header.textContent).not.toContain("/code/p1");
  expect(header.getAttribute("title")).toBe("/code/p1/lib/util.ts");
  expect(within(panel).getByRole("region", { name: "/elsewhere/notes.md" })).toBeTruthy();
  await within(panel).findByText("Files changed by commands are not listed here.");
  await user.click(within(panel).getByRole("button", { name: "See Not committed" }));
  await within(panel).findByRole("region", { name: "src/app.ts, Staged" });
  expect(range(panel).textContent).toContain("Not committed");
});

test("Not committed reads the diffs of many files in a few requests, a few at a time, from the top", async () => {
  const files = Array.from({ length: 152 }, (_, index) => ({
    path: `src/part${String(index).padStart(3, "0")}.ts`,
    head: "one\n",
    index: "one\n",
    worktree: "one\ntwo\n",
  }));
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s1", { title: "Alpha" })],
    timelines: { s1: [userItem(1)] },
  });
  const git = createMockGitSource({ repositories: { s1: repositoryOf({ files }) } });
  const read = git.diff;
  const held: (() => void)[] = [];
  const asked: string[][] = [];
  git.diff = (id, request) => {
    asked.push([request.path, ...(request.more ?? []).map((file) => file.path)]);
    return new Promise((resolve) => held.push(() => resolve(read(id, request))));
  };
  const { user } = renderApp({ source, git });
  const panel = await showChanges();
  await chooseRange(user, panel, "Not committed");
  await within(panel).findByRole("region", { name: "src/part151.ts" });
  let most = 0;
  while (held.length > 0) {
    most = Math.max(most, held.length);
    await act(async () => {
      for (const release of held.splice(0)) release();
      await Promise.resolve();
    });
  }
  expect(most).toBe(8);
  expect(asked.map((paths) => paths.length)).toEqual([...Array.from({ length: 9 }, () => 16), 8]);
  expect(asked.flat()).toEqual(files.map((file) => file.path));
  expect(within(panel).queryByText("Reading the diff…")).toBeNull();
  expect(within(panel).getAllByRole("region", { name: /^Diff of / })).toHaveLength(152);
});

test("files in view are read and drawn first, and those out of view a few at a time once these are done", async () => {
  const observed: { targets: Element[]; show: (target: Element) => void }[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      targets: Element[] = [];
      constructor(callback: IntersectionObserverCallback) {
        observed.push({
          targets: this.targets,
          show: (target) =>
            callback(
              [{ isIntersecting: true, target } as IntersectionObserverEntry],
              {} as IntersectionObserver,
            ),
        });
      }
      observe(target: Element) {
        this.targets.push(target);
      }
      disconnect() {}
    },
  );
  const idle: (() => void)[] = [];
  vi.stubGlobal("requestIdleCallback", (run: () => void) => idle.push(run));
  try {
    const files = Array.from({ length: 40 }, (_, index) => ({
      path: `src/part${String(index).padStart(2, "0")}.ts`,
      head: "one\n",
      index: "one\n",
      worktree: "one\ntwo\n",
    }));
    const source = createMockSource({
      projects: [project("p1")],
      sessions: [session("s1", { title: "Alpha" })],
      timelines: { s1: [userItem(1)] },
    });
    const git = createMockGitSource({ repositories: { s1: repositoryOf({ files }) } });
    const asked = vi.spyOn(git, "diff");
    const { user } = renderApp({ source, git });
    const panel = await showChanges();
    await chooseRange(user, panel, "Not committed");
    await within(panel).findByRole("region", { name: "src/part39.ts" });
    const paths = () =>
      asked.mock.calls.map(([, { path, more = [] }]) => [path, ...more.map((file) => file.path)]);
    const drawn = () => within(panel).queryAllByRole("region", { name: /^Diff of / }).length;
    expect(paths()).toEqual([]);

    const view = files.slice(30, 32).map(({ path }) => path);
    await act(async () => {
      for (const { targets, show } of observed)
        for (const target of targets)
          if (view.includes(target.getAttribute("data-path") ?? "")) show(target);
      await Promise.resolve();
    });
    expect(paths()).toEqual([view]);
    await waitFor(() => expect(drawn()).toBe(2));

    const rest = files.map(({ path }) => path).filter((path) => !view.includes(path));
    for (const count of [filledAtOnce, 2 * filledAtOnce, rest.length]) {
      await waitFor(() => expect(idle).not.toEqual([]));
      await act(async () => {
        for (const run of idle.splice(0)) run();
        await Promise.resolve();
      });
      await waitFor(() => expect(drawn()).toBe(view.length + count));
      expect(paths().flat()).toEqual([...view, ...rest.slice(0, count)]);
    }
    expect(asked).toHaveBeenCalledTimes(4);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("Show in Changes opens This session at the file from an edit card, and Not committed at the file from Git's list", async () => {
  const { user } = start();
  await openSession("s1");
  for (const files of await screen.findAllByRole("button", { name: /files? changed/ }))
    await user.click(files);
  const fromCard = await screen.findAllByRole("button", { name: "Show src/first.ts in Changes" });
  await user.click(fromCard[0]!);
  let panel = screen.getByRole("tabpanel");
  const edited = await within(panel).findByRole("region", { name: "src/first.ts" });
  await waitFor(() =>
    expect(document.activeElement).toBe(within(edited).getAllByRole("button")[0]),
  );
  expect(range(panel).textContent).toBe("This session");

  await showTab("git");
  const [show] = (await screen.findAllByRole("button", { name: /^Show .+ in Changes$/ })).filter(
    (button) => button.closest("[data-list]") && !button.ariaLabel?.startsWith("Show staged "),
  );
  const path = show!.getAttribute("aria-label")!.slice(5, -11);
  await user.click(show!);
  panel = screen.getByRole("tabpanel");
  const [section] = await within(panel).findAllByRole("region", {
    name: new RegExp("^" + path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![\\w.])"),
  });
  await waitFor(() =>
    expect(document.activeElement).toBe(within(section!).getAllByRole("button")[0]),
  );
  expect(range(panel).textContent).toBe("Not committed");
});

test("This session of a long conversation reads its edits and not the conversation, and adds a later one", async () => {
  const { source, git, edited } = startLong();
  const page = source.fetchTimeline;
  source.fetchTimeline = (id, before) =>
    before === undefined ? page(id) : new Promise<never>(() => {});
  const edits = vi.spyOn(source, "fetchEdits");
  renderApp({ source, git });
  const panel = await showChanges();
  await within(panel).findByRole("region", { name: edited[0] });
  expect(files(panel)).toEqual(edited);
  await within(panel).findByText("Files changed by commands are not listed here.");
  expect(edits).toHaveBeenCalledOnce();
  act(() => {
    source.write("s1", {
      ...toolItem(401, { kind: "edit", changes: [change("src/later.ts", "one")] }),
      id: "later",
    });
  });
  await within(panel).findByRole("region", { name: "src/later.ts" });
  expect(files(panel)).toEqual([...edited, "src/later.ts"]);
});

test("This session reads the whole conversation from a server that does not give its edits alone", async () => {
  const { source, git, edited } = startLong();
  source.fetchEdits = () => Promise.resolve(undefined);
  renderApp({ source, git });
  const panel = await showChanges();
  await within(panel).findByRole("region", { name: edited[0] });
  expect(files(panel)).toEqual(edited);
  await within(panel).findByText("Files changed by commands are not listed here.");
});

test("Edits that could not be read are read again on Try again", async () => {
  const { source, git, edited } = startLong();
  const read = source.fetchEdits;
  source.fetchEdits = () => Promise.reject(new Error("lost"));
  const { user } = renderApp({ source, git });
  const panel = await showChanges();
  await within(panel).findByText("Could not read the earlier conversation.");
  source.fetchEdits = read;
  await user.click(within(panel).getByRole("button", { name: "Try again" }));
  await within(panel).findByRole("region", { name: edited[0] });
  expect(files(panel)).toEqual(edited);
});

describe.each(["Not committed", "Against base branch"])("%s", (name) => {
  const folder = (worktree: string, more: string[] = []) => ({
    files: [
      { path: "src/app.ts", head: "one\n", index: "one\n", worktree },
      ...more.map((path) => ({ path, worktree: "new\n" })),
    ],
  });
  async function startIn(first: string) {
    const source = createMockSource({
      projects: [project("p1")],
      sessions: [session("s1", { title: "Alpha", state: "working" })],
      timelines: { s1: [userItem(1)] },
    });
    const git = createMockGitSource({ repositories: { s1: repositoryOf(folder(first)) } });
    const { user, unmount } = renderApp({ source, git });
    const panel = await showChanges();
    await chooseRange(user, panel, name);
    const lines = () => within(panel).getByRole("region", { name: "src/app.ts" }).textContent;
    await waitFor(() => expect(lines()).toContain("first edit"));
    const edit = (worktree: string, more?: string[]) =>
      replaceRepository(git, "s1", folder(worktree, more));
    return { source, git, panel, lines, edit, user, unmount };
  }

  test("shows what the agent changed again and added once its turn ends, and the lines before until they are read", async () => {
    const { source, git, panel, lines, edit } = await startIn("one\nfirst edit\n");
    const messagesAsked = () => git.calls.filter(({ action }) => action === "writeMessage").length;
    const askedBefore = messagesAsked();
    edit("one\nsecond edit\n", ["src/added.ts"]);
    git.setHold(["diff"]);
    act(() => source.put({ sessions: [session("s1", { title: "Alpha", state: "idle" })] }));
    await within(panel).findByRole("region", { name: /^src\/added\.ts/ });
    expect(lines()).toContain("first edit");
    await act(async () => {
      git.setHold(false);
      for (const call of git.pending()) call.release();
      await Promise.resolve();
    });
    await waitFor(() => expect(lines()).toContain("second edit"));
    expect(lines()).not.toContain("first edit");
    expect(messagesAsked()).toBe(askedBefore);
  });

  test("a failed refresh hides Seen and offers a retry for a folded file", async () => {
    const { git, panel, lines, edit, user } = await startIn("one\nfirst edit\n");
    const file = within(within(panel).getByRole("region", { name: "src/app.ts" }));
    const seen = () => file.getByRole("button", { name: "Seen" });
    const check = () => within(panel).queryByRole("img", { name: "Seen" });
    await user.click(seen());
    expect(check()).toBeTruthy();
    async function retry() {
      git.fail({ action: "diff", code: "failed", message: "Git is busy.", once: true });
      act(() => void window.dispatchEvent(new Event("focus")));
      const button = await file.findByRole("button", { name: "Try again" });
      expect(file.queryByRole("button", { name: "Seen" })).toBeNull();
      expect(check()).toBeNull();
      git.setHold(["diff"]);
      await user.click(button);
      await waitFor(() => expect(git.pending()).toHaveLength(1));
      expect(button.hasAttribute("disabled")).toBe(true);
      expect(file.getByText("Git is busy.")).toBeTruthy();
      await act(async () => {
        git.setHold(false);
        for (const call of git.pending()) call.release();
      });
      await file.findByRole("button", { name: "Seen" });
    }
    await retry();
    expect(seen().getAttribute("aria-pressed")).toBe("true");
    expect(check()).toBeTruthy();
    edit("one\nsecond edit\n");
    await retry();
    expect(seen().getAttribute("aria-pressed")).toBe("false");
    expect(check()).toBeNull();
    expect(lines()).toContain("second edit");
  });

  test.each(["switching ranges", "reloading", "switching after an edit"])(
    "%s keeps a file unverified until the next read",
    async (action) => {
      const first = await startIn("one\nfirst edit\n");
      const { git, user, source, unmount } = first;
      let panel = first.panel;
      const check = () => within(panel).queryByRole("img", { name: "Seen" });
      await user.click(within(panel).getByRole("button", { name: "Seen" }));
      expect(check()).toBeTruthy();
      const changed = action === "switching after an edit";
      if (!changed) {
        git.fail({ action: "diff", code: "failed", message: "Git is busy.", once: true });
        act(() => void window.dispatchEvent(new Event("focus")));
        await within(panel).findByRole("button", { name: "Try again" });
      }
      git.setHold(["diff"]);
      if (action === "reloading") {
        unmount();
        resetSeenFiles();
        renderApp({ source, git });
        panel = await showChanges();
      } else {
        await chooseRange(user, panel, "This session");
        if (changed) first.edit("one\nsecond edit\n");
      }
      await chooseRange(user, panel, name);
      await waitFor(() => expect(git.pending()).not.toEqual([]));
      expect(check()).toBeNull();
      expect(within(panel).getByRole("button", { name: /app.ts/, expanded: true })).toBeTruthy();
      await act(async () => {
        git.setHold(false);
        for (const call of git.pending()) call.release();
      });
      if (changed) {
        await waitFor(() => expect(first.lines()).toContain("second edit"));
        expect(check()).toBeNull();
      } else await waitFor(() => expect(check()).toBeTruthy());
    },
  );

  test("keeps the lines when the connection drops while they are read again, and shows the new ones once it is back", async () => {
    const { git, lines, edit, panel, user } = await startIn("one\nfirst edit\n");
    edit("one\nsecond edit\n");
    git.setHold(["diff"]);
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(git.pending()).not.toEqual([]));
    await act(async () => git.setConnected(false));
    expect(lines()).toContain("first edit");
    await user.click(within(panel).getByRole("button", { name: "Collapse all" }));
    expect(within(panel).getByRole("button", { name: "Try again" })).toBeTruthy();
    await user.click(within(panel).getByRole("button", { name: "Expand all" }));
    await user.type(openFind(panel), "first edit");
    await within(panel).findByText("1 of 1");
    expect(within(panel).queryByText(/Not searched/)).toBeNull();
    git.setHold(false);
    await act(async () => git.setConnected(true));
    await waitFor(() => expect(lines()).toContain("second edit"));
  });

  test("shows what changed while the person was in another window", async () => {
    const { lines, edit } = await startIn("one\nfirst edit\n");
    edit("one\nsecond edit\n");
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(lines()).toContain("second edit"));
  });
});

describe("seen files", () => {
  const seen = (panel: HTMLElement, path: string) =>
    within(within(panel).getByRole("region", { name: path })).getByRole("button", { name: "Seen" });
  const isOpen = (panel: HTMLElement, path: string) =>
    within(within(panel).getByRole("region", { name: path }))
      .getAllByRole("button")[0]!
      .getAttribute("aria-expanded") === "true";

  test("unsaved marks and clears survive other writes and storage updates", () => {
    const seen = new SeenFiles("shared");
    const unsubscribe = seen.subscribe(() => {});
    seen.mark("a", "one");
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    seen.forget("a");
    seen.mark("b", "two");
    seen.mark("c", "three");
    write.mockRestore();
    expect.soft(seen.verifiedMark("b")).toBe("two");
    new SeenFiles("shared").mark("d", "four");
    window.dispatchEvent(new StorageEvent("storage", { key: "whaleshark.seen-changes" }));
    expect.soft(seen.verifiedMark("c")).toBe("three");
    seen.mark("e", "five");
    unsubscribe();
    const again = new SeenFiles("shared");
    expect(again.snapshot("a")).toBeUndefined();
    for (const key of ["b", "c", "d", "e"]) expect(again.snapshot(key)).toBeDefined();
  });

  test("tabs keep each other's marks and clears", () => {
    const first = new SeenFiles("shared");
    const second = new SeenFiles("shared");
    first.mark("a", "one");
    second.mark("b", "two");
    const again = new SeenFiles("shared");
    again.verify("a", "", () => "one");
    again.verify("b", "", () => "two");
    expect.soft(again.verifiedMark("a")).toBe("one");
    expect(again.verifiedMark("b")).toBe("two");
    first.forget("a");
    again.mark("c", "three");
    const last = new SeenFiles("shared");
    last.verify("a", "", () => "one");
    last.verify("b", "", () => "two");
    last.verify("c", "", () => "three");
    expect(last.verifiedMark("a")).toBeUndefined();
    expect(last.verifiedMark("b")).toBe("two");
    expect(last.verifiedMark("c")).toBe("three");
  });

  test("an open file checks marks from other tabs and follows clears", async () => {
    const { user } = start();
    const panel = await showChanges();
    const button = seen(panel, "src/first.ts");
    await user.click(button);
    const key = "whaleshark.seen-changes";
    const marked = localStorage.getItem(key)!;
    const update = (value: string) => {
      localStorage.setItem(key, value);
      act(() => {
        window.dispatchEvent(new StorageEvent("storage", { key }));
      });
    };
    update("{}");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    const different = marked.replace("all ", "all different ");
    update(different);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(localStorage.getItem(key)).toBe(different);
    update(marked);
    expect(button.getAttribute("aria-pressed")).toBe("true");
  });

  test("Find opens a Seen file and keeps its mark", async () => {
    const { user } = start();
    const panel = await showChanges();
    const path = "src/second.ts";
    await user.click(seen(panel, path));
    expect(isOpen(panel, path)).toBe(false);
    await user.type(openFind(panel), "two");
    await within(panel).findByText("1 of 1");
    expect(isOpen(panel, path)).toBe(true);
    expect(seen(panel, path).getAttribute("aria-pressed")).toBe("true");
  });

  test("a file marked as seen closes, stays so after a restart, and opens again unmarked", async () => {
    const { user, unmount } = start();
    let panel = await showChanges();
    await user.click(seen(panel, "src/first.ts"));
    expect(seen(panel, "src/first.ts").getAttribute("aria-pressed")).toBe("true");
    expect([isOpen(panel, "src/first.ts"), isOpen(panel, "src/second.ts")]).toEqual([false, true]);
    const list = within(panel).getByRole("navigation", { name: "Changed files" });
    expect(within(list).getAllByRole("img", { name: "Seen" })).toHaveLength(1);
    unmount();
    resetSeenFiles();

    start();
    panel = await showChanges();
    expect(isOpen(panel, "src/first.ts")).toBe(false);
    await user.click(seen(panel, "src/first.ts"));
    expect(isOpen(panel, "src/first.ts")).toBe(true);
    expect(seen(panel, "src/first.ts").getAttribute("aria-pressed")).toBe("false");
  });

  test("a Seen text edit reopens when a binary replacement changes mode", async () => {
    const { user, git } = start();
    const path = "build.sh";
    replaceRepository(git, "s1", {
      files: [{ path, head: "one\n", index: "one\n", worktree: "two\n" }],
    });
    const panel = await showChanges();
    await chooseRange(user, panel, "Not committed");
    await user.click(await within(panel).findByRole("button", { name: "Seen" }));
    expect(isOpen(panel, path)).toBe(false);
    git.diff = async () => ({
      ok: true,
      value: {
        diff: { path, change: "modified", binary: true, linesOmitted: 0 },
        mode: { before: "100644", after: "100755" },
        shown: "binary",
        added: null,
        removed: null,
      },
    });
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(within(panel).queryByRole("button", { name: "Seen" })).toBeNull());
    expect(isOpen(panel, path)).toBe(true);
    expect(within(panel).getByText("This file can now be run.")).toBeTruthy();
    expect(within(panel).queryByRole("img", { name: "Seen" })).toBeNull();
  });

  test("a Seen mark made ignoring whitespace does not hide a later edit on restart", async () => {
    const path = "src/app.ts";
    async function openChanges(worktree: string) {
      const { user, git, unmount } = start();
      replaceRepository(git, "s1", { files: [{ path, head: "one\n", index: "one\n", worktree }] });
      const panel = await showChanges();
      await chooseRange(user, panel, "Not committed");
      await within(panel).findByRole("button", { name: "Seen" });
      return { user, panel, unmount };
    }
    const first = await openChanges("two\n");
    await first.user.click(within(first.panel).getByRole("button", { name: "Ignore whitespace" }));
    await first.user.click(await within(first.panel).findByRole("button", { name: "Seen" }));
    expect(isOpen(first.panel, path)).toBe(false);
    first.unmount();
    resetSeenFiles();
    const { panel } = await openChanges("three\n");
    expect(seen(panel, path).getAttribute("aria-pressed")).toBe("false");
    expect(isOpen(panel, path)).toBe(true);
    expect(within(panel).getByRole("region", { name: path }).textContent).toContain("three");
  });

  test("a file that changed again is not seen any more", async () => {
    const { user, unmount } = start();
    let panel = await showChanges();
    await user.click(seen(panel, "src/first.ts"));
    await user.click(seen(panel, "src/second.ts"));
    unmount();
    resetSeenFiles();

    start([toolItem(5, { kind: "edit", changes: [change("src/first.ts", "three")] })]);
    panel = await showChanges();
    const first = within(panel).getByRole("region", { name: "src/first.ts, 2 edits" });
    expect(within(first).getByRole("button", { name: "Seen" }).getAttribute("aria-pressed")).toBe(
      "false",
    );
    expect(isOpen(panel, "src/second.ts")).toBe(false);
  });
});

function openFind(panel: HTMLElement, mac = false) {
  const target = within(panel).getByRole("button", { name: "Collapse all" });
  target.focus();
  expect(fireEvent.keyDown(target, { key: "f", ctrlKey: !mac, metaKey: mac })).toBe(false);
  const input = within(panel).getByRole("textbox", { name: "Find in changes" });
  expect(document.activeElement).toBe(input);
  return input;
}

test("Find searches the selected commit and clears its matches back in the list", async () => {
  const { user } = start();
  const panel = await showChanges();
  await user.type(openFind(panel), "Welcome!");
  await chooseRange(user, panel, "Commits");
  await user.click(await within(panel).findByText("Add a welcome note"));
  await within(panel).findByText("1 of 1");
  expect(panel.querySelector("mark")?.textContent).toBe("Welcome!");
  await user.click(within(panel).getByRole("button", { name: /Commits.*Add a welcome note/ }));
  await within(panel).findByText("0 of 0");
  expect(panel.querySelector("mark")).toBeNull();
});

test("Find opens folded files in order, wraps both ways and gives focus back", async () => {
  const { user } = start([
    toolItem(5, { kind: "edit", changes: [change("src/second.ts", "ONE one")] }),
  ]);
  const panel = await showChanges();
  const collapse = within(panel).getByRole("button", { name: "Collapse all" });
  await user.click(collapse);
  fireEvent.keyDown(document.body, { key: "f", ctrlKey: true });
  expect(within(panel).queryByRole("textbox", { name: "Find in changes" })).toBeNull();
  const input = openFind(panel);
  await user.type(input, "one");
  const current = () => panel.querySelector("mark");
  await within(panel).findByText("1 of 3");
  expect(current()?.closest("section")?.dataset.path).toBe("src/first.ts");
  await user.keyboard("{Enter}");
  expect(current()?.textContent).toBe("ONE");
  expect(current()?.closest("section")?.dataset.path).toBe("src/second.ts");
  await within(panel).findByText("2 of 3");
  handledShortcut(input, "Enter", { ctrlKey: true, shiftKey: true });
  expect(current()?.textContent).toBe("ONE");
  await user.keyboard("{Enter}{Enter}{Shift>}{Enter}{/Shift}");
  await within(panel).findByText("3 of 3");
  expect(current()?.textContent).toBe("one");
  await user.click(within(panel).getByRole("button", { name: "Match case" }));
  await within(panel).findByText("1 of 2");
  await user.keyboard("{Escape}");
  expect(document.activeElement).toBe(collapse);
  expect(panel.contains(input)).toBe(false);
  expect(current()).toBeNull();
});

test("Cmd+F finds literal text beyond Show more and counts split context once", async () => {
  const lines = Array.from({ length: 2001 }, (_, i) => ({
    kind: "context" as const,
    text: i === 2000 ? "a.b" : "axb",
  }));
  const { user } = start([
    toolItem(5, {
      kind: "edit",
      changes: [
        {
          change: "modified",
          path: "deep.txt",
          binary: false,
          hunks: [{ oldStart: 1, newStart: 1, lines }],
        },
      ],
    }),
  ]);
  const panel = await showChanges();
  await chooseRange(user, panel, "Last turn");
  await user.click(within(panel).getByRole("button", { name: "Side by side" }));
  await user.type(openFind(panel, true), "a.b");
  await within(panel).findByText("1 of 1");
  expect(panel.querySelectorAll("mark")).toHaveLength(1);
  expect(within(panel).getByRole("button", { name: "Comment on line 2001" })).toBeTruthy();
  expect(panel.querySelector("mark")?.textContent).toBe("a.b");
  await user.keyboard("x");
  await within(panel).findByText("0 of 0");
  expect(panel.querySelector("mark")).toBeNull();
});

test.each(["Not committed", "Against base branch"])(
  "Find follows %s as diffs arrive and names files too large to search",
  async (rangeName) => {
    const { user, git } = start();
    replaceRepository(git, "s1", {
      files: [
        { path: "data/big.txt", worktree: { hidden: "too-large", added: null, removed: null } },
        { path: "other.txt", head: "old word\n", index: "old word\n", worktree: "new word\n" },
      ],
    });
    const read = git.diff;
    const held: (() => void)[] = [];
    git.diff = (id, request) =>
      new Promise((resolve) => held.push(() => resolve(read(id, request))));
    const panel = await showChanges();
    await chooseRange(user, panel, rangeName);
    await waitFor(() => expect(held.length).toBeGreaterThan(0));
    await user.click(within(panel).getByRole("button", { name: "Collapse all" }));
    const input = openFind(panel);
    await user.type(input, "old");
    await within(panel).findByText("Searching…");
    await user.clear(input);
    await user.type(input, "new");
    await act(async () => {
      for (const release of held.splice(0)) release();
    });
    await within(panel).findByText("1 of 1");
    expect(panel.querySelector("mark")?.textContent).toBe("new");
    expect(within(panel).getByText(/Not searched/).textContent).toContain("data/big.txt");
    await user.clear(input);
    await user.type(input, "old");
    expect(panel.querySelector("mark")?.textContent).toBe("old");
    await user.keyboard("{Escape}");
    expect(within(panel).queryByText(/Not searched/)).toBeNull();
  },
);

test("Find reads files before they come into view and a late reply cannot reopen a closed search", async () => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("requestIdleCallback", () => 1);
  try {
    const { user, git } = start();
    replaceRepository(git, "s1", { files: [{ path: "later.txt", worktree: "late word\n" }] });
    const read = git.diff;
    let release: (() => void) | undefined;
    git.diff = (id, request) =>
      new Promise((resolve) => {
        release = () => resolve(read(id, request));
      });
    const panel = await showChanges();
    await chooseRange(user, panel, "Not committed");
    await within(panel).findByRole("region", { name: /later.txt/ });
    expect(release).toBeUndefined();
    await user.type(openFind(panel), "word");
    await waitFor(() => expect(release).toBeDefined());
    await user.keyboard("{Escape}");
    await act(async () => release!());
    expect(panel.querySelector("mark")).toBeNull();
    expect(within(panel).queryByLabelText("Find in changes")).toBeNull();
    git.diff = read;
    await user.type(openFind(panel), "late");
    await within(panel).findByText("1 of 1");
    expect(panel.querySelector("mark")?.textContent).toBe("late");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("Find names a partial edit and follows a change of range without keeping old matches", async () => {
  const { user } = start([
    toolItem(5, {
      kind: "edit",
      changes: [{ ...change("part.txt", "one"), linesOmitted: 10 }],
    }),
  ]);
  const panel = await showChanges();
  await user.type(openFind(panel), "one");
  await within(panel).findByText("1 of 2");
  expect(within(panel).getByText(/Only the lines shown/).textContent).toContain("part.txt");
  await user.click(within(panel).getByRole("button", { name: "Next match" }));
  expect(panel.querySelector("mark")?.closest("section")?.dataset.path).toBe("part.txt");
  await user.click(within(panel).getByRole("button", { name: "Previous match" }));
  expect(panel.querySelector("mark")?.closest("section")?.dataset.path).toBe("src/first.ts");
  await chooseRange(user, panel, "Last turn");
  await within(panel).findByText("1 of 1");
  expect(panel.querySelector("mark")?.closest("section")?.dataset.path).toBe("part.txt");
  await user.click(within(panel).getByRole("button", { name: "Close find" }));
  expect(panel.querySelector("mark")).toBeNull();
});

test("Return reveals the only match again even after folding its file", async () => {
  const { user } = start();
  const panel = await showChanges();
  const input = openFind(panel);
  await user.type(input, "one");
  await within(panel).findByText("1 of 1");
  await user.click(within(panel).getByRole("button", { name: "Collapse all" }));
  expect(panel.querySelector("mark")).toBeNull();
  await user.click(input);
  await user.keyboard("{Enter}");
  const mark = panel.querySelector("mark")!;
  expect(mark?.textContent).toBe("one");
  const scroll = vi.fn();
  mark.scrollIntoView = scroll;
  await user.keyboard("{Shift>}{Enter}{/Shift}");
  expect(scroll).toHaveBeenCalledOnce();
});

test("Escape returns focus inside Changes when the original Show more button disappeared", async () => {
  const lines = Array.from({ length: 21 }, (_, i) => ({
    kind: "added" as const,
    text: i === 20 ? "last" : "first",
  }));
  const { user } = start([
    toolItem(5, {
      kind: "edit",
      changes: [
        {
          change: "added",
          path: "long.txt",
          binary: false,
          hunks: [{ oldStart: 0, newStart: 1, lines }],
        },
      ],
    }),
  ]);
  const panel = await showChanges();
  const more = await within(panel).findByRole("button", { name: "Show 1 more line" });
  more.focus();
  await user.keyboard("{Control>}f{/Control}last");
  await within(panel).findByText("1 of 1");
  expect(more.isConnected).toBe(false);
  await user.keyboard("{Escape}");
  expect(panel.contains(document.activeElement)).toBe(true);
});

test("Find lists fully omitted edits as not searched", async () => {
  const { user } = start([
    toolItem(5, {
      kind: "edit",
      changes: [
        { change: "added", path: "large.txt", binary: false, hunks: [], linesOmitted: 200 },
      ],
    }),
  ]);
  const panel = await showChanges();
  await user.type(openFind(panel), "one");
  expect(within(panel).getByText(/Not searched/).textContent).toContain("large.txt");
  expect(within(panel).queryByText(/Only the lines shown/)).toBeNull();
});

test("a new reply leaves the reader's scroll position alone during Find", async () => {
  const { user, source } = start();
  const panel = await showChanges();
  await user.type(openFind(panel), "one");
  await within(panel).findByText("1 of 1");
  const mark = panel.querySelector("mark")!;
  const scroll = vi.fn();
  mark.scrollIntoView = scroll;
  await act(async () => {
    source.write("s1", agentItem(5));
  });
  await screen.findByText("Reply 5");
  expect(panel.querySelector("mark")).toBe(mark);
  expect(scroll).not.toHaveBeenCalled();
});

test.each([
  ["Not committed", "status"],
  ["Against base branch", "baseFiles"],
] as const)("a missing folder in %s offers another place", async (name, action) => {
  const { user, git } = start();
  git.fail({ action, code: "not_found", message: "The working folder no longer exists." });
  const panel = await showChanges();
  await chooseRange(user, panel, name);
  expect(await within(panel).findByRole("button", { name: "Choose another place" })).toBeTruthy();
});

test.each(["src/app.ts, Staged", "src/app.ts"])(
  "shared lines show one editor and one comment in %s",
  async (name) => {
    const { user, git } = start();
    const panel = await showChanges();
    await chooseRange(user, panel, "Not committed");
    const section = await within(panel).findByRole("region", { name });
    await user.click(await within(section).findByRole("button", { name: "Comment on line 1" }));
    expect(within(panel).getAllByRole("textbox", { name: "Comment" })).toHaveLength(1);
    await user.keyboard("Check this{Enter}");
    within(section).getByText("Check this");
    expect(within(panel).getAllByText("Check this")).toHaveLength(1);
    replaceRepository(git, "s1", {
      files: [{ path: "src/app.ts", head: "1\n2\n", index: "1\n2\n", worktree: "1\nnew\n" }],
    });
    await showTab("git");
    await showTab("changes");
    const again = screen.getByRole("tabpanel");
    await chooseRange(user, again, "Not committed");
    const remaining = await within(again).findByRole("region", { name: "src/app.ts" });
    await within(remaining).findByText("Check this");
  },
);

test.each(["Against base branch", "Commits"])(
  "%s loads without status and waits to offer line comments",
  async (name) => {
    const { user, git } = start();
    git.fail({ action: "status", code: "failed", message: "Index changed." });
    const panel = await showChanges();
    await chooseRange(user, panel, name);
    if (name === "Commits") await user.click(await within(panel).findByText("Add a welcome note"));
    const file = await within(panel).findByRole("region", {
      name: name === "Commits" ? /welcome.md/ : "src/app.ts",
    });
    await within(file).findByText(name === "Commits" ? "Welcome!" : "four");
    expect(within(file).queryAllByRole("button", { name: /^Comment on/ })).toHaveLength(0);
  },
);

test.each(["s1", "parent"])(
  "recorded comments wait for the worktree folder of %s and follow the file into Git",
  async (owner) => {
    const folder = "/home/dev/.whaleshark/worktrees/" + owner;
    const worktree = session(owner, { worktree: { branch: "ws/topic", state: "ready" } });
    const source = createMockSource({
      projects: [project("p1")],
      sessions: owner === "s1" ? [worktree] : [worktree, session("s1", { parent: owner })],
      timelines: {
        s1: [toolItem(1, { kind: "edit", changes: [change(folder + "/README.md", "same")] })],
      },
    });
    const details = source.worktreeDetails;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(source, "worktreeDetails").mockImplementation(async (id) => {
      await pending;
      return details(id);
    });
    const git = createMockGitSource({
      repositories: {
        s1: repositoryOf({ root: folder, files: [{ path: "README.md", worktree: "same\n" }] }),
      },
    });
    const { user } = renderApp({ source, git });
    const panel = await showChanges();
    const file = await within(panel).findByRole("region", { name: folder + "/README.md" });
    await within(file).findByText("same");
    expect(within(file).queryByRole("button", { name: "Comment on line 1" })).toBeNull();
    await act(async () => release());
    await within(panel).findByRole("region", { name: "README.md" });
    await user.click(within(file).getByRole("button", { name: "Comment on line 1" }));
    await user.keyboard("Check this{Enter}");
    await chooseRange(user, panel, "Not committed");
    const changed = await within(panel).findByRole("region", { name: "README.md, New" });
    await within(changed).findByText("Check this");
  },
);

function nestedFiles(git: ReturnType<typeof start>["git"], paths: string[]) {
  replaceRepository(git, "s1", {
    root: "/code",
    folder: "/code/p1",
    files: paths.map((path) => ({
      path,
      head: "old\n",
      index: "old\n",
      worktree: "same\n",
    })),
  });
}

test("recorded path aliases share one editor and one saved comment", async () => {
  const { user } = start([
    toolItem(5, { kind: "edit", changes: [change("./README.md", "same")] }),
    toolItem(6, { kind: "edit", changes: [change("README.md", "same")] }),
  ]);
  const panel = await showChanges();
  await waitFor(() => expect(within(panel).getAllByText("same")).toHaveLength(2));
  const file = within(panel).getByRole("region", { name: /^\.\/README\.md/ });
  await user.click(within(file).getAllByRole("button", { name: "Comment on line 1" })[0]!);
  expect(within(panel).getAllByRole("textbox", { name: "Comment" })).toHaveLength(1);
  await user.keyboard("Check this{Enter}");
  expect(within(panel).getAllByText("Check this")).toHaveLength(1);
  expect(within(file).getAllByText("same")).toHaveLength(2);
});

test("an older Git comment can be sent with its saved path without Git status", async () => {
  const { user, source, git } = start();
  const send = vi.spyOn(source, "send");
  nestedFiles(git, ["p1/README.md"]);
  git.fail({ action: "status", code: "failed", message: "Index changed." });
  const comment = {
    id: 1,
    path: "p1/README.md",
    section: "unstaged",
    side: "new",
    line: 1,
    code: "same",
    at: "0:0:1",
    text: "Earlier",
  };
  localStorage.setItem("whaleshark.comments", JSON.stringify({ s1: [comment] }));
  const panel = await showChanges();
  await chooseRange(user, panel, "Against base branch");
  const file = await within(panel).findByRole("region", { name: "p1/README.md" });
  await within(file).findByText("same");
  expect(within(file).queryAllByRole("button", { name: /^Comment on/ })).toHaveLength(0);
  await user.click(within(panel).getByRole("button", { name: "Send 1 comment" }));
  expect(send.mock.lastCall?.[1]).toBe("p1/README.md, line 1\n> same\n\nEarlier");
});

test.each([
  ["./README.md", "p1/README.md"],
  ["src/../README.md", "p1/README.md"],
  ["../README.md", "README.md"],
])("a relative edit keeps its label and its comment follows %s into Git", async (path, target) => {
  const { user, git } = start([toolItem(5, { kind: "edit", changes: [change(path, "same")] })]);
  nestedFiles(git, ["README.md", "p1/README.md"]);
  const panel = await showChanges();
  const file = await within(panel).findByRole("region", { name: path });
  await user.click(await within(file).findByRole("button", { name: "Comment on line 1" }));
  await user.keyboard("Check this{Enter}");
  await chooseRange(user, panel, "Not committed");
  const changed = await within(panel).findByRole("region", { name: target });
  await within(changed).findByText("Check this");
});

test("comments follow the session file across Git views in a nested project", async () => {
  const { user, git, source } = start([
    toolItem(5, { kind: "edit", changes: [change("/code/p1/README.md", "same")] }),
  ]);
  const send = vi.spyOn(source, "send");
  nestedFiles(git, ["README.md", "p1/README.md", "p1\\README.md"]);
  const panel = await showChanges();
  const file = await within(panel).findByRole("region", { name: "README.md" });
  await user.click(await within(file).findByRole("button", { name: "Comment on line 1" }));
  await user.keyboard("Inside{Enter}");
  for (const range of ["Not committed", "Against base branch"]) {
    await chooseRange(user, panel, range);
    const root = await within(panel).findByRole("region", { name: "README.md" });
    const nested = await within(panel).findByRole("region", { name: "p1/README.md" });
    const button = await within(root).findByRole("button", { name: "Comment on line 1" });
    expect(within(root).queryByText("Inside")).toBeNull();
    await within(nested).findByText("Inside");
    const sibling = within(panel).getByRole("region", { name: "p1\\README.md" });
    await within(sibling).findByRole("button", { name: "Comment on line 1" });
    expect(within(sibling).queryByText("Inside")).toBeNull();
    if (range === "Not committed") {
      await user.click(button);
      await user.keyboard("Outside{Enter}");
    } else {
      within(root).getByText("Outside");
    }
  }
  await user.click(within(panel).getByRole("button", { name: "Send 2 comments" }));
  expect(send.mock.lastCall?.[1]).toBe(
    "/code/README.md, line 1\n> same\n\nOutside\n\nREADME.md, line 1\n> same\n\nInside",
  );
});

test("a saved comment warns only after its diff confirms a change", async () => {
  const { user, git } = start();
  const comment = {
    id: 1,
    path: "src/app.ts",
    section: "unstaged",
    side: "new",
    line: 4,
    code: "earlier",
    at: "0:0:3",
    text: "Check this",
  };
  localStorage.setItem("whaleshark.comments", JSON.stringify({ s1: [comment] }));
  git.setHold(["status"]);
  const panel = await showChanges();
  await chooseRange(user, panel, "Not committed");
  await waitFor(() => expect(git.pending()).not.toEqual([]));
  const page = within(panel);
  page.getByRole("button", { name: "Send 1 comment" });
  expect(page.queryByText(/Some original lines/)).toBeNull();
  await act(async () => {
    git.setHold(false);
    for (const call of git.pending()) call.release();
  });
  await page.findByText(/Some original lines/);
  git.setHold(["status"]);
  replaceRepository(git, "s1", {
    files: [{ path: "src/app.ts", head: "1", index: "1", worktree: "1\n2\n3\nearlier\n" }],
  });
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await waitFor(() => expect(git.pending()).not.toEqual([]));
  expect(page.queryByText(/Some original lines/)).toBeNull();
  await act(async () => {
    git.setHold(["diff"]);
    for (const call of git.pending()) call.release();
  });
  await waitFor(() => expect(git.pending()).not.toEqual([]));
  expect(page.queryByText(/Some original lines/)).toBeNull();
  await act(async () => {
    git.setHold(false);
    for (const call of git.pending()) call.release();
  });
  await page.findByText("Check this");
  expect(page.queryByText(/Some original lines/)).toBeNull();
});

test("a comment stays unchecked outside its comparison and until the remaining diff loads", async () => {
  const { user, git } = start();
  const panel = await showChanges();
  const page = within(panel);
  await chooseRange(user, panel, "Not committed");
  const file = await page.findByRole("region", { name: "src/app.ts" });
  await user.click(await within(file).findByRole("button", { name: "Comment on line 4" }));
  await user.keyboard("Explain this{Enter}");
  await chooseRange(user, panel, "This session");
  await page.findByRole("region", { name: "src/first.ts" });
  expect(page.queryByText(/Some original lines/)).toBeNull();
  await user.click(page.getByRole("button", { name: "Show the comments" }));
  const list = within(await screen.findByRole("dialog", { name: "Comments" }));
  list.getByText("Explain this");
  expect(list.queryByText(/Original lines unavailable/)).toBeNull();
  await user.keyboard("{Escape}");
  replaceRepository(git, "s1", {
    files: [{ path: "src/app.ts", head: "1", index: "2", worktree: "2" }],
  });
  git.setHold(["diff"]);
  await chooseRange(user, panel, "Not committed");
  const staged = await page.findByRole("region", { name: "src/app.ts, Staged" });
  await waitFor(() => expect(git.pending()).not.toEqual([]));
  expect(page.queryByRole("region", { name: "src/app.ts" })).toBeNull();
  expect(page.queryByText(/Some original lines/)).toBeNull();
  await act(async () => {
    git.setHold(false);
    for (const call of git.pending()) call.release();
  });
  await within(staged).findByRole("button", { name: "Comment on line 1" });
  await page.findByText(/Some original lines/);
});

async function commentOnWorktree(range: boolean) {
  const { user, git } = start();
  const path = "src/x.ts";
  const head = "old\n2\n3\n4\n5\n6\n";
  const worktree = "new\n2\n3\n4\n5\n6\n";
  replaceRepository(git, "s1", { files: [{ path, head, index: head, worktree }] });
  const panel = await showChanges();
  const page = within(panel);
  await chooseRange(user, panel, "Not committed");
  await user.click(await page.findByRole("button", { name: "Comment on line 1" }));
  if (range)
    fireEvent.click(page.getByRole("button", { name: "Comment on line 2" }), { shiftKey: true });
  await user.keyboard("Check this{Enter}");
  page.getByText("Check this");
  const refresh = async () => {
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
  };
  const list = async () => {
    await user.click(page.getByRole("button", { name: "Show the comments" }));
    return within(await screen.findByRole("dialog", { name: "Comments" }));
  };
  return { git, page, path, head, worktree, refresh, list };
}

test("a single line follows staging without a warning when editing continues elsewhere", async () => {
  const { git, page, path, head, worktree, refresh, list } = await commentOnWorktree(false);
  replaceRepository(git, "s1", {
    files: [{ path, head, index: worktree, worktree: worktree + "later\n" }],
  });
  await refresh();
  const staged = await page.findByRole("region", { name: "src/x.ts, Staged" });
  await within(staged).findByText("Check this");
  await page.findByRole("button", { name: "Comment on line 7" });
  expect(page.getAllByText("Check this")).toHaveLength(1);
  expect(page.queryByText(/Some original lines/)).toBeNull();
  expect((await list()).queryByText(/Original lines unavailable/)).toBeNull();
});

test("a range stays with its original section when the whole file is staged", async () => {
  const { git, page, path, head, worktree, refresh, list } = await commentOnWorktree(true);
  replaceRepository(git, "s1", { files: [{ path, head, index: worktree, worktree }] });
  await refresh();
  const staged = await page.findByRole("region", { name: "src/x.ts, Staged" });
  await within(staged).findByRole("button", { name: "Comment on line 1" });
  expect(page.queryByText("Check this")).toBeNull();
  page.getByText(/Some original lines/);
  const saved = await list();
  saved.getByText("Original lines unavailable or changed.");
  saved.getByText("Check this");
  saved.getByText("1  new\n2  2", { collapseWhitespace: false });
});

test.each([false, true])(
  "a complete refresh warns when the file leaves Not committed (range %s)",
  async (range) => {
    const { git, page, refresh, list } = await commentOnWorktree(range);
    const files = range ? [{ path: "other.ts", worktree: "other" }] : [];
    replaceRepository(git, "s1", { files, report: { complete: false } });
    await refresh();
    await waitFor(() => expect(page.queryByText("Check this")).toBeNull());
    expect(page.queryByText(/Some original lines/)).toBeNull();
    replaceRepository(git, "s1", { files });
    await refresh();
    page.getByText(/Some original lines/);
    page.getByRole("button", { name: "Send 1 comment" });
    const saved = await list();
    saved.getByText("Original lines unavailable or changed.");
    saved.getByText("Check this");
  },
);

test("a saved comment without a section appears once on shared lines", async () => {
  const { user } = start();
  const comment = {
    id: 1,
    path: "src/app.ts",
    side: "new",
    line: 1,
    code: "1",
    at: "0:0:0",
    text: "Earlier",
  };
  localStorage.setItem("whaleshark.comments", JSON.stringify({ s1: [comment] }));
  const panel = await showChanges();
  await chooseRange(user, panel, "Not committed");
  const staged = await within(panel).findByRole("region", { name: "src/app.ts, Staged" });
  await within(staged).findByRole("button", { name: "Comment on line 1" });
  const unstaged = await within(panel).findByRole("region", { name: "src/app.ts" });
  await within(unstaged).findByText("Earlier");
  await waitFor(() => expect(within(panel).getAllByText("Earlier")).toHaveLength(1));
});

test("a draft can be cancelled after its file leaves Not committed", async () => {
  const { user, git } = start();
  const panel = await showChanges();
  await chooseRange(user, panel, "Not committed");
  const section = await within(panel).findByRole("region", { name: "src/app.ts" });
  await user.click(await within(section).findByRole("button", { name: "Comment on line 1" }));
  await user.keyboard("Ready{Enter}");
  await user.click(within(section).getByRole("button", { name: "Comment on line 2" }));
  await user.keyboard("Draft");
  replaceRepository(git, "s1", { files: [] });
  await showTab("git");
  await showTab("changes");
  const again = screen.getByRole("tabpanel");
  await chooseRange(user, again, "Not committed");
  await within(again).findByText("No changes to commit");
  expect(within(again).getByRole<HTMLTextAreaElement>("textbox", { name: "Comment" }).value).toBe(
    "Draft",
  );
  await user.click(within(again).getByRole("button", { name: "Cancel" }));
  for (const name of ["Send 1 comment", "Add to message"])
    expect(within(again).getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(false);
});

test("keyboard comparison keeps the selected worktree branch across views and ignores a late list", async () => {
  const { user, git } = start();
  const panel = await showChanges();
  const choice = { name: "settings", remote: null };
  let release = () => {};
  const reads = vi
    .spyOn(git, "baseFiles")
    .mockImplementation(async (_session, _commit, comparison) => {
      if (comparison === "auto")
        return new Promise<Awaited<ReturnType<typeof git.baseFiles>>>((resolve) => {
          release = () =>
            resolve({
              ok: true,
              value: { base: "main", files: [{ change: "added", path: "stale" }], more: false },
            });
        });
      return {
        ok: true as const,
        value: {
          base: "settings",
          files: [{ change: "modified" as const, path: "src/app.ts" }],
          more: false,
        },
      };
    });
  const pages = vi.spyOn(git, "commits");
  await chooseRange(user, panel, "Against base branch");
  await waitFor(() => expect(reads).toHaveBeenCalled());
  const base = () => within(panel).getByRole("combobox", { name: "Base" });
  await user.click(base());
  await user.type(await screen.findByPlaceholderText("Search branches…"), "setti");
  await screen.findByRole("option", { name: /settings Local/ });
  await user.keyboard("{ArrowDown}{Enter}");
  const total = await within(panel).findByLabelText("Comparison totals");
  expect(total.textContent).toContain("1 file");
  expect(total.textContent).toContain("+");
  expect(git.calls).toContainEqual({
    action: "branches",
    session: "s1",
    params: { forComparison: true },
  });
  expect(git.calls).toContainEqual({
    action: "diff",
    session: "s1",
    params: { side: "base", comparison: choice, path: "src/app.ts" },
  });
  await act(async () => release());
  expect(within(panel).queryByText("stale")).toBeNull();
  await chooseRange(user, panel, "Commits");
  await waitFor(() => expect(pages).toHaveBeenCalledWith("s1", 0, choice));
  await user.click(base());
  await screen.findByRole("option", { name: "Automatic" });
  await user.keyboard("{Escape}");
  expect(base().textContent).toContain("settings");
});

test("commit details include the whole message, time, author and both paths even without lines", async () => {
  const { user, git } = start();
  const panel = await showChanges();
  const authoredAt = 1700000000000;
  vi.spyOn(git, "baseFiles").mockResolvedValue({
    ok: true,
    value: {
      base: "a".repeat(40),
      more: false,
      details: { message: "Move notes\n\nKeep their contents", author: "Ada", authoredAt },
      files: [{ path: "after.md", change: "renamed", oldPath: "before.md" }],
    },
  });
  await chooseRange(user, panel, "Commits");
  await user.click(await within(panel).findByText("Add a welcome note"));
  await within(panel).findByText(/Keep their contents/);
  expect(within(panel).getByText(/Ada ·/).textContent).toContain(
    new Date(authoredAt).toLocaleString("en-GB"),
  );
  await within(panel).findByRole("region", { name: "after.md, Renamed from before.md" });
  await waitFor(() =>
    expect(git.calls.some((c) => c.action === "diff" && c.params.oldPath === "before.md")).toBe(
      true,
    ),
  );
});

test("a server with only the earlier commit feature gets no review options", async () => {
  const { user, source, git } = start();
  vi.spyOn(source, "getConnection").mockReturnValue({
    source: "server",
    state: connectedState(1, "1", ["git-commits"]),
    live: true,
    tooOld: false,
    machine: "Computer",
  });
  const panel = await showChanges();
  await chooseRange(user, panel, "Commits");
  await user.click(await within(panel).findByText("Add a welcome note"));
  await within(panel).findByText("Welcome!");
  expect(within(panel).queryByRole("combobox", { name: "Base" })).toBeNull();
  expect(git.calls).toContainEqual({ action: "commits", session: "s1", params: { offset: 0 } });
  expect(git.calls).toContainEqual({
    action: "baseFiles",
    session: "s1",
    params: { commit: "a".repeat(40) },
  });
});

test("answer links open the exact commit, replace it, and return to the branch list", async () => {
  const { user, source, git } = start();
  const base = "https://www.github.com/Sample/WhaleShark/commit/";
  const id = "b".repeat(40);
  const missing = base + "1".repeat(40) + "?show=1#diff";
  const external = vi.spyOn(window, "open").mockReturnValue(null);
  await openSession("s1");
  await act(async () =>
    source.write(
      "s1",
      agentItem(6, "[First](" + base + "AAAAAAA/) [Second](" + base + id + ") " + missing),
    ),
  );
  const read = vi.spyOn(git, "commits");
  await user.click(await screen.findByRole("link", { name: "First" }));
  await screen.findByText("Welcome!");
  expect(read).toHaveBeenCalledWith("s1", 0, undefined, "aaaaaaa");
  expect(screen.getByText("aaaaaaaa")).toBeTruthy();
  read.mockResolvedValueOnce({
    ok: true,
    value: { base: null, commits: [{ id, subject: "Second patch", at: 1 }], more: false },
  });
  const next = screen.getByRole("link", { name: "Second" });
  act(() => next.focus());
  await user.keyboard("{Enter}");
  await screen.findByText("Second patch");
  await waitFor(() =>
    expect(git.calls).toContainEqual({
      action: "diff",
      session: "s1",
      params: { side: "commit", commit: id, path: "welcome.md" },
    }),
  );
  await user.click(screen.getByRole("button", { name: /Commits.*Second patch/ }));
  await screen.findByText("Add a welcome note");
  await user.click(screen.getByTitle(missing));
  await waitFor(() =>
    expect(external).toHaveBeenCalledWith(missing, "_blank", "noopener,noreferrer"),
  );
  expect(screen.getByRole("alert").textContent).toContain("unavailable here");
  expect(screen.getByRole("link", { name: "Open on GitHub" }).getAttribute("href")).toBe(missing);
  external.mockRestore();
});
test("choosing another link ignores a late lookup and preserves the other repository's URL", async () => {
  const { source, git, user } = start();
  const other = "https://github.com/another/whaleshark/pull/15#here";
  const external = vi.spyOn(window, "open").mockReturnValue(null);
  await openSession("s1");
  await act(async () =>
    source.write(
      "s1",
      agentItem(
        6,
        "[Local](https://github.com/sample/whaleshark/commit/aaaaaaa) [Other](" + other + ")",
      ),
    ),
  );
  git.setHold(["commits"]);
  await user.click(await screen.findByRole("link", { name: "Local" }));
  await screen.findByText("Looking up commit…");
  await user.click(screen.getByRole("link", { name: "Other" }));
  await waitFor(() =>
    expect(external).toHaveBeenCalledWith(other, "_blank", "noopener,noreferrer"),
  );
  await act(async () => git.pending()[0]!.release());
  expect(screen.queryByText("Looking up commit…")).toBeNull();
  expect(screen.queryByText("aaaaaaaa")).toBeNull();
  expect(external).toHaveBeenCalledTimes(1);
  external.mockRestore();
});
test.each(["pull/15", "commit/aaaaaaa"])(
  "a protected external open of another repository's %s leaves no alert",
  async (path) => {
    const { source, user } = start();
    const href = "https://github.com/other/project/" + path + "?test=1#files";
    const external = vi.spyOn(window, "open").mockReturnValue(null);
    await openSession("s1");
    await act(async () => source.write("s1", agentItem(6, "[Other](" + href + ")")));
    await user.click(await screen.findByRole("link", { name: "Other" }));
    await waitFor(() =>
      expect(external).toHaveBeenCalledWith(href, "_blank", "noopener,noreferrer"),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    external.mockRestore();
  },
);
test("an older server leaves commit links to the browser", async () => {
  const { source, git } = start();
  const read = vi.spyOn(git, "commits");
  const connection = {
    source: "server" as const,
    state: connectedState(1, "1", ["git-commits"]),
    machine: "local",
    live: true,
    tooOld: false,
  };
  source.getConnection = () => connection;
  await openSession("s1");
  await act(async () =>
    source.write("s1", agentItem(6, "[Old](https://github.com/sample/whaleshark/commit/aaaaaaa)")),
  );
  const anchor = await screen.findByRole("link", { name: "Old" });
  expect(fireEvent.click(anchor)).toBe(true);
  expect(anchor.getAttribute("rel")).toBe("noopener noreferrer");
  expect(read).not.toHaveBeenCalled();
});
