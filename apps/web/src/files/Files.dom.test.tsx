import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { openSession, repositoryOf, showGitTab, startOpen } from "../test/git";
import {
  click,
  deferred,
  enter,
  field,
  focusWindow,
  item,
  listing,
  page,
  setup,
  shortcut,
  start,
  tree,
  type,
  viewer,
} from "../test/files";
import type { FilesListResult, FilesReadResult, FilesSearchResult, FilesSource } from "./source";
import { workingPath } from "./git-path";
import type { ConnectionStatus } from "../sessions/data";
import { createMockSource } from "../sessions/mock";
import { renderApp } from "../test/app";
import { connectedState, onLocal } from "../test/server";
import { hour, needing, project, session } from "../test/sessions";
import { createMockFilesSource, type SampleFolder } from "./mock-source";

test("Files requires a session and returns from a page to the tree", async () => {
  const { files, source } = setup({ a: { text: "A" } });
  await shortcut("e");
  expect(screen.queryByRole("tree")).toBeNull();
  await showGitTab();
  await click(screen.getByRole("tab", { name: "Files" }));
  expect(screen.getByText("Open a session to see its files")).toBeTruthy();
  expect(files.list).not.toHaveBeenCalled();
  await openSession("s1");
  act(() => {
    source.write("s1", {
      kind: "page",
      id: "page",
      page: "page",
      title: "Chart",
      time: 1,
      size: 1,
      removed: false,
    });
  });
  await click(await screen.findByRole("button", { name: "Open page Chart" }));
  expect(screen.getByText("Pages show in the desktop app.")).toBeTruthy();
  await shortcut("e");
  expect(screen.queryByText("Pages show in the desktop app.")).toBeNull();
  expect(document.activeElement).toBe(item(/^a,/));
  await showGitTab();
  expect(screen.queryByRole("tree")).toBeNull();
  await click(screen.getByRole("tab", { name: "Page: Chart" }));
  await click(screen.getByRole("tab", { name: "Files" }));
  expect(tree()).toBeTruthy();
});

test("tree keys navigate visible entries and retain collapsed listings until refresh", async () => {
  const { files, user } = await start({
    "src/one.txt": { text: "hello" },
    "src/two.txt": { text: "two" },
    a: { text: "x" },
    be: { text: "b" },
    big: { text: "x".repeat(2048) },
  });
  const folder = item("src, folder");
  expect(files.list.mock.calls).toEqual([["s1", ""]]);
  expect(folder.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(folder);
  await user.keyboard("{ArrowRight}");
  expect(folder.getAttribute("aria-expanded")).toBe("true");
  expect(files.list.mock.calls.at(-1)).toEqual(["s1", "src"]);
  await user.keyboard("{ArrowRight}{ArrowDown}{Enter}");
  expect(document.activeElement).toBe(item(/^two/));
  expect(viewer("src/two.txt").textContent).toContain("two");
  await user.keyboard("{ArrowUp}");
  expect(document.activeElement).toBe(item(/^one/));
  await user.keyboard("{ArrowLeft}{ArrowLeft}");
  expect(document.activeElement).toBe(folder);
  expect(screen.queryByRole("treeitem", { name: /one/ })).toBeNull();
  await user.keyboard("{Enter}{Enter}{End}");
  expect(files.list).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(item("big, file, 2 KB"));
  await user.keyboard("{Home}bi");
  expect(document.activeElement).toBe(item(/^big/));
  await focusWindow();
  await user.keyboard("{Home}{Enter}");
  expect(files.list.mock.calls.map((c) => c[1])).toEqual(["", "src", "", "src"]);
});

test("reveals folder links once, reads file links by name and explains unavailable entries", async () => {
  const { files, user } = await start({
    "nested/child/x": { text: "test" },
    file: { text: "inside", ignored: true },
    alias: { link: { to: "file", target: "file" } },
    folder: { link: { to: "folder", target: "nested/child" } },
    root: { link: { to: "folder", target: "" } },
    lost: { link: { to: "folder", target: null } },
    pipe: { kind: "other" },
    out: { link: { to: "outside", target: null } },
    gone: { link: { to: "broken", target: null } },
    socket: { link: { to: "other", target: "pipe" } },
  });
  expect(item("file, file, 6 bytes, ignored by Git").getAttribute("title")).toBe("Ignored by Git");
  for (const description of [
    "Link outside the working folder",
    "Broken link",
    "Link to a special file",
    "Special file",
    "Link to a folder that cannot be revealed",
  ]) {
    const row = within(tree()).getByText(description).closest('[role="treeitem"]')!;
    expect(row.getAttribute("aria-disabled")).toBe("true");
    await click(row);
  }
  expect(files.list).toHaveBeenCalledTimes(1);
  expect(files.read).not.toHaveBeenCalled();
  await click(item("alias, link to a file"));
  expect(files.read.mock.calls[0].slice(0, 3)).toEqual(["s1", "alias", 0]);
  expect(viewer("alias").textContent).toContain("inside");
  item("folder, link to a folder").focus();
  await user.keyboard("{Enter}");
  expect(document.activeElement).toBe(item("child, folder"));
  expect(item(/^x,/)).toBeTruthy();
  await click(item(/^root,/));
  expect(document.activeElement).toBe(item(/^nested,/));
  expect(files.list.mock.calls.map((c) => c[1])).toEqual(["", "nested", "nested/child"]);
});

test("reports waiting, failure, empty, unlisted, unknown and both cut counts", async () => {
  const held = deferred<Awaited<ReturnType<FilesSource["list"]>>>();
  const { files } = await start({}, { list: () => held.promise });
  expect(within(tree()).getByLabelText("Loading")).toBeTruthy();
  await act(async () => held.resolve(failed("Busy", "files_busy")));
  expect(tree().textContent).toContain("Busy");
  files.list.mockResolvedValueOnce(
    ok(
      listing(
        [
          { name: "empty", kind: "folder" },
          { name: "cut", kind: "folder" },
        ],
        { ignored: "unknown", truncated: true, total: 20000, complete: false, unlisted: 1 },
      ),
    ),
  );
  await click(screen.getByRole("button", { name: "Try again" }));
  expect(tree().textContent).toContain("Showing 2 of 20,000+");
  expect(tree().textContent).toContain("Go to file");
  expect(tree().textContent).toContain("1 name is not UTF-8");
  expect(tree().textContent).toContain("Ignored files could not be marked");
  files.list.mockResolvedValueOnce(ok(listing([], { ignored: "none" })));
  await click(item(/^empty/));
  expect(tree().textContent).toContain("Empty folder");
  files.list.mockResolvedValueOnce(
    ok(
      listing([{ name: "a", kind: "file", size: 0 }], {
        truncated: true,
        total: 6000,
        unlisted: 2,
        ignored: "unknown",
      }),
    ),
  );
  await click(item(/^cut/));
  expect(tree().textContent).toContain("Showing 1 of 6,000 entries");
  expect(tree().textContent).toContain("2 names are not UTF-8");
  expect(within(tree()).getAllByText("Ignored files could not be marked")).toHaveLength(2);
  expect(tree().textContent).not.toContain("Ignored by Git");
});

test("restores each session's tab, folders, path, scroll and search options", async () => {
  const { files } = await start({ "a/b/c/d.txt": { text: "test\n".repeat(200) } });
  for (const name of ["a", "b", "c", "d.txt"]) await click(item(new RegExp("^" + name + ",")));
  const code = viewer("a/b/c/d.txt").querySelector("code")!;
  fireEvent.scroll(code.parentElement!, { target: { scrollTop: 1000 } });
  await shortcut("f");
  expect(document.activeElement).toBe(field());
  await click(screen.getByRole("button", { name: "Match case" }));
  type("test");
  await openSession("s2");
  expect(screen.queryByRole("tree")).toBeNull();
  await shortcut("e");
  expect(field().value).toBe("");
  expect(item("a, folder").getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("region", { name: "a/b/c/d.txt" })).toBeNull();
  files.list.mockClear();
  await openSession("s1");
  expect(field().value).toBe("test");
  expect(screen.getByRole("button", { name: "Match case" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(viewer("a/b/c/d.txt").querySelector("code")!.parentElement!.scrollTop).toBe(1000);
  expect(files.list.mock.calls.map((c) => c[1])).toEqual(["", "a", "a/b", "a/b/c"]);
  await shortcut("e");
  expect(field().value).toBe("");
  expect(item(/^d.txt/)).toBe(document.activeElement);
});

const go = () => screen.getByRole<HTMLInputElement>("combobox", { name: "Go to file" });
const ordinary = () =>
  screen.getByRole<HTMLInputElement>("combobox", { name: "Search commands and sessions" });
const option = (name: RegExp) => screen.getByRole("option", { name });
const find = (query: string) => fireEvent.change(go(), { target: { value: query } });

test("without an open session Go to file opens empty and Escape restores focus", async () => {
  const { source, user } = setup();
  const findFiles = vi.spyOn(source, "findFiles");
  const button = screen.getByRole("button", { name: "Search" });
  button.focus();
  await shortcut("p", false);
  expect(screen.getByText("Open a session to find its files")).toBeTruthy();
  expect(go().placeholder).toBe("Go to file");
  expect(findFiles).not.toHaveBeenCalled();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(button));
  await shortcut("k", false);
  expect(ordinary()).toBeTruthy();
  expect(option(/Go to file/)).toBeTruthy();
  expect(
    screen.queryByRole("option", { name: /Show files|Search in files|Files: Refresh/ }),
  ).toBeNull();
});

test("Go to file from the palette switches to an empty file field, then opens and reveals three levels", async () => {
  const path = "one/two/three/bad\n\u202e.txt";
  const { source, user, files } = setup({ [path]: { text: "inside" } });
  const findFiles = vi
    .spyOn(source, "findFiles")
    .mockResolvedValue(ok({ paths: [path], complete: false }));
  const archived = vi.spyOn(source, "searchArchived");
  await openSession("s1");
  await shortcut("k", false);
  await user.type(ordinary(), "Go to file");
  await user.keyboard("{Enter}");
  expect(go().value).toBe("");
  expect(document.activeElement).toBe(go());
  expect(findFiles).toHaveBeenLastCalledWith({ session: "s1" }, "");
  archived.mockClear();
  await user.type(go(), "bad");
  expect(archived).not.toHaveBeenCalled();
  const list = screen.getByRole("listbox", { name: "Files" });
  const row = within(list).getByRole("option", { name: "one/two/three/bad\\n[U+202E].txt" });
  expect(row.textContent).toContain("one/two/three");
  expect(row.textContent).toContain("bad\\n");
  expect(row.querySelector("[data-hidden-character]")).toBeTruthy();
  expect(screen.getByText("Not every file was searched.")).toBeTruthy();
  await user.keyboard("{Enter}");
  await waitFor(() =>
    expect(document.activeElement).toBe(viewer("one/two/three/bad\\n[U+202E].txt")),
  );
  expect(files.list.mock.calls.map((c) => c[1])).toEqual(["", "one", "one/two", "one/two/three"]);
  expect(item(/^bad/).getAttribute("aria-selected")).toBe("true");
});

test("the finder keeps only the latest waiting query and an omitted row still opens", async () => {
  const { source, user } = setup(
    { hidden: { text: "hidden file" } },
    { list: async () => ok(listing([], { total: 6000, truncated: true })) },
  );
  const held = deferred<Outcome<{ paths: string[]; complete: boolean }>>();
  const latest = deferred<Outcome<{ paths: string[]; complete: boolean }>>();
  const findFiles = vi
    .spyOn(source, "findFiles")
    .mockReturnValueOnce(held.promise)
    .mockReturnValueOnce(latest.promise);
  await openSession("s1");
  await shortcut("p", false);
  expect(findFiles.mock.calls).toEqual([[{ session: "s1" }, ""]]);
  find("a");
  find("ab");
  find("abc");
  expect(findFiles).toHaveBeenCalledTimes(1);
  await act(async () => held.resolve(ok({ paths: ["old"], complete: true })));
  expect(findFiles.mock.calls.map((c) => c[1])).toEqual(["", "abc"]);
  expect(screen.queryByRole("option", { name: /old/ })).toBeNull();
  expect(screen.getByText("Finding files…")).toBeTruthy();
  await act(async () => latest.resolve(ok({ paths: ["hidden"], complete: true })));
  await waitFor(() => expect(document.activeElement).toBe(go()));
  await waitFor(() => expect(option(/hidden/).hasAttribute("data-highlighted")).toBe(true));
  await user.keyboard("{Enter}");
  await waitFor(() => expect(document.activeElement).toBe(viewer("hidden")));
  expect(viewer("hidden").textContent).toContain("hidden file");
  expect(tree().textContent).toContain("6,000");
});

test("Files commands open the pane, refresh and clear search with overlay and repeat guards", async () => {
  const { files, user } = await start({ a: { text: "a" } });
  fireEvent.change(field(), { target: { value: "a" } });
  fireEvent.keyDown(window, { ctrlKey: true, shiftKey: true, key: "e", repeat: true });
  expect(field().value).toBe("a");
  await shortcut("k", false);
  await shortcut("e");
  expect(ordinary()).toBeTruthy();
  await click(option(/Files: Refresh/));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(files.list).toHaveBeenCalledTimes(2);
  expect(field().value).toBe("a");
  await shortcut("k", false);
  await user.click(option(/^Show files/));
  await waitFor(() => expect(document.activeElement).toBe(item(/^a,/)));
  expect(field().value).toBe("");
});

test("repository prefixes must end on a path boundary", () => {
  const entry = { kind: "untracked" as const, path: "src/a", submodule: false };
  expect(workingPath("/repo", "/repo/src", entry)).toBe("a");
  expect(workingPath("/", "/src", entry)).toBe("a");
  expect(workingPath("/repo", "/repo", entry)).toBe("src/a");
  expect(workingPath("/repo", "/repo/s", entry)).toBeUndefined();
  expect(workingPath("/repo", "/repository", entry)).toBeUndefined();
});

test("Git opens the current rename under the working folder, excluding submodules and deletions on either side", async () => {
  const { git } = await startOpen({
    repositories: {
      s1: repositoryOf({
        root: "/repo",
        folder: "/repo/sub",
        files: [
          { path: "sub/old", head: "rename" },
          { path: "sub/new", index: "rename", worktree: "rename" },
          { path: "sub/deleted", head: "before", index: "after" },
          { path: "sub/staged", head: "x" },
          { path: "sub/module", worktree: "change", submodule: true },
          { path: "submarine/file", worktree: "out" },
        ],
      }),
    },
  });
  const open = await screen.findByRole("button", { name: "Open file" });
  expect(open.closest("li")?.textContent).toContain("new");
  expect(open.closest("li")?.textContent).toContain("old");
  await click(open);
  expect(viewer("new").textContent).toContain("This file no longer exists.");
  expect(git.calls.some((c) => ["stage", "unstage", "diff"].includes(c.action))).toBe(false);
});

afterEach(() => {
  vi.useRealTimers();
});

test("refreshes on visibility, focus and turn end, with no polling or intermediate refresh", async () => {
  const data: SampleFolder = { "a.txt": { text: "old\n".repeat(200) } };
  const { source, files } = await start(data);
  await click(item(/^a.txt/));
  const box = viewer("a.txt").querySelector("code")!.parentElement!;
  fireEvent.scroll(box, { target: { scrollTop: 1200 } });
  vi.useFakeTimers();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(hour);
  });
  expect(files.list).toHaveBeenCalledTimes(1);
  expect(files.read).toHaveBeenCalledTimes(1);
  await focusWindow();
  expect(files.list).toHaveBeenCalledTimes(2);
  expect(files.read.mock.calls[1]).toEqual(["s1", "a.txt", 0, "1"]);
  expect(box.scrollTop).toBe(1200);
  for (const state of [
    session("s1", { state: "working" }),
    needing("s1"),
    session("s1", { state: "working" }),
  ]) {
    await act(async () => source.put({ sessions: [state] }));
  }
  expect(files.read).toHaveBeenCalledTimes(2);
  data["a.txt"] = { text: "new\n".repeat(200) };
  await act(async () => source.put({ sessions: [session("s1", { state: "done" })] }));
  expect(files.read).toHaveBeenCalledTimes(3);
  expect(files.list).toHaveBeenCalledTimes(3);
  expect(within(viewer("a.txt")).getByRole("status").textContent).toContain(
    "This file changed on disk.",
  );
  expect(box.textContent).toContain("old");
  await click(screen.getByRole("button", { name: "Reload" }));
  const refreshed = viewer("a.txt").querySelector("code")!;
  expect(refreshed.textContent).toContain("new");
  expect(refreshed.parentElement!.scrollTop).toBe(1200);
  await showGitTab();
  await focusWindow();
  expect(files.list).toHaveBeenCalledTimes(3);
  await click(screen.getByRole("tab", { name: "Files" }));
  expect(files.list).toHaveBeenCalledTimes(4);
  expect(files.read.mock.calls.at(-1)).toEqual(["s1", "a.txt", 0, "2"]);
});

test("folder requests run one at a time and overlapping triggers give just one follow-up", async () => {
  const data: SampleFolder = { "a/one": { text: "1" }, "b/two": { text: "2" } };
  const { files } = await start(data);
  await click(item("a, folder"));
  await click(item("b, folder"));
  const held = deferred<Outcome<FilesListResult>>();
  files.list.mockClear().mockReturnValueOnce(held.promise);
  await focusWindow();
  await focusWindow();
  await focusWindow();
  expect(files.list.mock.calls).toEqual([["s1", ""]]);
  await act(async () =>
    held.resolve(
      ok(
        listing([
          { kind: "folder", name: "a" },
          { kind: "folder", name: "b" },
        ]),
      ),
    ),
  );
  expect(files.list.mock.calls.map((c) => c[1])).toEqual(["", "a", "b", "", "a", "b"]);
  delete data["a/one"];
  await focusWindow();
  expect(screen.queryByRole("treeitem", { name: "a, folder" })).toBeNull();
  expect(files.list.mock.calls.slice(6).map((c) => c[1])).toEqual(["", "b"]);
});

function connectionApp() {
  const source = createMockSource({ projects: [project("p1")], sessions: [session("s1")] });
  const files = createMockFilesSource({ "a.txt": { text: "local" } });
  const list = vi.spyOn(files, "list");
  const read = vi.spyOn(files, "read");
  const search = vi.spyOn(files, "search");
  let status: ConnectionStatus = { source: "sample" };
  const listeners = new Set<() => void>();
  source.getConnection = () => status;
  source.subscribeConnection = (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const connect = (machine: string, id: number) =>
    act(async () => {
      status = {
        source: "server",
        machine,
        live: !!id,
        tooOld: false,
        state: id
          ? connectedState(id, "1", [], machine)
          : { ...onLocal, state: "connecting", machine },
      };
      for (const listener of listeners) listener();
    });
  renderApp({ source, files });
  return { connect, list, read, search };
}

test("a disconnect preserves the last content, discards late checks and refreshes on reconnect", async () => {
  const { connect, list, read } = connectionApp();
  await connect("local", 1);
  await openSession("s1");
  await shortcut("e");
  await click(item(/^a.txt/));
  const held = deferred<Outcome<FilesReadResult>>();
  read.mockReturnValueOnce(held.promise);
  await focusWindow();
  await connect("local", 0);
  await act(async () => held.resolve(ok(page("stale"))));
  expect(screen.getAllByText("Not connected").length).toBeGreaterThan(0);
  expect(item(/^a.txt/)).toBeTruthy();
  expect(viewer("a.txt").textContent).toContain("local");
  expect(screen.queryByText(/changed on disk/)).toBeNull();
  await focusWindow();
  expect(read).toHaveBeenCalledTimes(2);
  await connect("local", 2);
  expect(read.mock.calls[2]).toEqual(["s1", "a.txt", 0, "1"]);
  expect(list).toHaveBeenCalledTimes(3);
  expect(screen.queryByText("Not connected")).toBeNull();
});

test("late listings, reads and searches cannot reach another machine with the same session id", async () => {
  const { connect, list, read, search } = connectionApp();
  await connect("local", 1);
  await openSession("s1");
  await shortcut("e");
  const reading = deferred<Outcome<FilesReadResult>>();
  const listingReply = deferred<Outcome<FilesListResult>>();
  const searching = deferred<Outcome<FilesSearchResult>>();
  read.mockReturnValueOnce(reading.promise);
  list.mockReturnValueOnce(listingReply.promise);
  search.mockReturnValueOnce(searching.promise);
  await click(item(/^a.txt/));
  await focusWindow();
  type("local");
  await enter();
  await connect("away", 2);
  list.mockResolvedValueOnce(ok(listing([{ kind: "file", name: "remote", size: 2 }])));
  await shortcut("e");
  await act(async () => {
    reading.resolve(ok(page("wrong")));
    listingReply.resolve(ok(listing([{ kind: "folder", name: "wrong" }])));
    searching.resolve(
      ok({ files: [{ path: "wrong", lines: [], more: 1 }], complete: false, skipped: 0 }),
    );
  });
  expect(field().value).toBe("");
  expect(tree().textContent).toContain("remote");
  expect(screen.queryByRole("region", { name: "a.txt" })).toBeNull();
  expect(document.body.textContent).not.toContain("wrong");
});
