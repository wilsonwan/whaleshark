import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { useFastClock } from "../test/fast-clock";
import type { FileChange } from "../diff";
import { createMockGitSource } from "../git/mock-source";
import { createMockSource } from "../sessions/mock";
import { showToolsTab } from "../shell/tools-tab";
import { connectedState } from "../test/server";
import { renderApp } from "../test/app";
import { openSession, replaceRepository, repositoryOf } from "../test/git";
import { project, session } from "../test/sessions";
import { toolItem, userItem } from "../test/timeline";
import { filledAtOnce } from "./filling";
import { resetSeenFiles } from "./seen";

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
  await user.click(await within(panel).findByText("Show more"));
  expect(pages).toHaveBeenLastCalledWith("s1", 1);
  expect(within(panel).getByText("Latest")).toBeTruthy();
  const times = within(panel).getAllByTitle(new Date(at).toLocaleString("en-GB"));
  expect(times.map((time) => time.textContent)).toEqual(["8m", "8m"]);
  await user.click(await within(panel).findByText("cccccccc"));
  await within(panel).findByText("Welcome!");
  expect(git.calls).toContainEqual({ action: "baseFiles", session: "s1", params: { commit: id } });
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
test("a finished turn refreshes the list but leaves an open commit alone", async () => {
  const { user, git, source } = start();
  const panel = await showChanges();
  const commit = (subject: string) => ({ subject, id: subject[0]!.repeat(40), at: Date.now() });
  let first = [commit("before")];
  const pages = vi.spyOn(git, "commits").mockImplementation(async (_, offset) => ({
    ok: true as const,
    value: { base: "origin/main", commits: offset ? [commit("earlier")] : first, more: !offset },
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
  await user.click(changed);
  await within(panel).findByText("Welcome!");
  pages.mockClear();
  await finishTurn();
  expect(pages).not.toHaveBeenCalled();
  expect(within(panel).getByText("Welcome!")).toBeTruthy();
});
test("an older server has no Commits choice", async () => {
  const { user, source } = start();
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
    const { user } = renderApp({ source, git });
    const panel = await showChanges();
    await chooseRange(user, panel, name);
    const lines = () => within(panel).getByRole("region", { name: "src/app.ts" }).textContent;
    await waitFor(() => expect(lines()).toContain("first edit"));
    const edit = (worktree: string, more?: string[]) =>
      replaceRepository(git, "s1", folder(worktree, more));
    return { source, git, panel, lines, edit };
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

  test("keeps the lines when the connection drops while they are read again, and shows the new ones once it is back", async () => {
    const { git, lines, edit } = await startIn("one\nfirst edit\n");
    edit("one\nsecond edit\n");
    git.setHold(["diff"]);
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(git.pending()).not.toEqual([]));
    await act(async () => git.setConnected(false));
    expect(lines()).toContain("first edit");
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
