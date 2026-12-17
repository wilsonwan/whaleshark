import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { openSession, showGitTab } from "../test/git";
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

describe("browsing", () => {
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
    expect(item("file, file, 6 bytes, ignored by Git").getAttribute("title")).toBe(
      "Ignored by Git",
    );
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

  test("repository prefixes must end on a path boundary", () => {
    const entry = { kind: "untracked" as const, path: "src/a", submodule: false };
    expect(workingPath("/repo", "/repo/src", entry)).toBe("a");
    expect(workingPath("/", "/src", entry)).toBe("a");
    expect(workingPath("/repo", "/repo", entry)).toBe("src/a");
    expect(workingPath("/repo", "/repo/s", entry)).toBeUndefined();
    expect(workingPath("/repo", "/repository", entry)).toBeUndefined();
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
});

describe("viewing and searching", () => {
  const line = (number: number) => document.querySelector(`[data-line="${number}"]`);
  const code = () => document.querySelector("[data-file-viewer] code")!;
  const scroll = async (top: number) =>
    act(async () => {
      fireEvent.scroll(code().parentElement!, { target: { scrollTop: top } });
    });

  test("numbers and highlights code, preserves tabs, hides BOM and CRLF and copies the original path", async () => {
    const path = "bad\n\u202e.ts";
    const { user, files } = await start({
      [path]: { text: "\uFEFFconst x = 1;\r\n\t\u001B\u202e\u200b\r!" },
    });
    const row = item(/^bad\\n\[U\+202E\]/);
    expect(row.querySelector("[data-hidden-character]")).toBeTruthy();
    await click(row);
    expect(files.read.mock.calls[0][1]).toBe(path);
    const view = viewer("bad\\n[U+202E].ts");
    expect(view.textContent).toContain("CRLF");
    expect(view.querySelector("strong [data-hidden-character]")).toBeTruthy();
    expect(line(1)?.textContent).toBe("const x = 1;");
    expect(line(2)?.textContent).toBe("\t\u001B\u202e\u200b\r!");
    expect(line(2)?.querySelectorAll("[data-hidden-character]")).toHaveLength(4);
    expect(line(2)?.querySelector("[data-number]")?.getAttribute("data-number")).toBe("2");
    expect(view.querySelector("input,textarea,[contenteditable]")).toBeNull();
    await waitFor(() => expect(line(1)?.querySelector(".text-syn-kw")).toBeTruthy(), {
      timeout: 8000,
    });
    await user.click(within(view).getByRole("button", { name: "Copy path" }));
    expect(await navigator.clipboard.readText()).toBe(path);
  });

  test("follows each returned byte offset, including a split line, and never overlaps a check", async () => {
    const held = deferred<Outcome<FilesReadResult>>();
    const { files } = await start({ a: { text: "a" } });
    files.read
      .mockResolvedValueOnce(ok(page("é\na", { next: 4, size: 10 })))
      .mockReturnValueOnce(held.promise)
      .mockResolvedValueOnce(ok(page("", { content: { kind: "unchanged" }, size: 10 })));
    await click(item(/^a,/));
    expect(files.read.mock.calls).toEqual([
      ["s1", "a", 0, undefined],
      ["s1", "a", 4, undefined],
    ]);
    expect(line(2)?.textContent).toBe("a");
    await focusWindow();
    expect(files.read).toHaveBeenCalledTimes(2);
    await act(async () => held.resolve(ok(page("bc\nend", { start: 4, size: 10 }))));
    expect(files.read.mock.calls[2]).toEqual(["s1", "a", 0, "one"]);
    expect(line(2)?.textContent).toBe("abc");
    expect(line(3)?.textContent).toBe("end");
  });

  test("windows 150,000 lines and asks for another page only near the end", async () => {
    const { files } = await start({ "many.txt": { text: "row\n".repeat(150000) } });
    files.read.mockResolvedValueOnce(
      ok(page("row\n".repeat(100000), { next: 400000, size: 600000 })),
    );
    await click(item(/^many/));
    expect(code().children.length).toBeLessThan(60);
    expect(files.read).toHaveBeenCalledTimes(1);
    await scroll(90000 * 20);
    expect(line(90000)).toBeTruthy();
    expect(line(1)).toBeNull();
    expect(files.read).toHaveBeenCalledTimes(1);
    files.read.mockResolvedValueOnce(
      ok(page("row\n".repeat(50000), { start: 400000, size: 600000 })),
    );
    await scroll(99990 * 20);
    expect(files.read.mock.calls[1][2]).toBe(400000);
    await scroll(149990 * 20);
    expect(line(150000)?.textContent).toBe("row");
    expect(code().children.length).toBeLessThan(60);
  });

  test("binary and non-UTF-8 pages stop reading, text and SVG never render as images", async () => {
    const { files } = await start({
      "a.png": { hidden: "binary", size: 2048 },
      "b.png": { text: "text" },
      "c.svg": { text: "<svg></svg>" },
      "d.txt": { text: "ok" },
    });
    await click(item(/^a.png/));
    expect(viewer("a.png").textContent).toContain("Binary file");
    expect(viewer("a.png").textContent).toContain("Images are not shown in this version.");
    expect(viewer("a.png").textContent).toContain("2 KB");
    await click(item(/^b.png/));
    expect(line(1)?.textContent).toBe("text");
    await click(item(/^c.svg/));
    expect(line(1)?.textContent).toBe("<svg></svg>");
    expect(viewer("c.svg").querySelector("code svg,img,iframe")).toBeNull();
    files.read
      .mockClear()
      .mockResolvedValueOnce(ok(page("ok", { next: 2, size: 100 })))
      .mockResolvedValueOnce(
        ok(page("", { start: 2, next: 4, size: 100, content: { kind: "not-utf8" } })),
      );
    await click(item(/^d.txt/));
    expect(screen.getByText(/not UTF-8 text/)).toBeTruthy();
    expect(line(1)).toBeNull();
    expect(files.read).toHaveBeenCalledTimes(2);
  });

  test("never mixes versions, retries failures and waits for Reload before replacing the text", async () => {
    const data: SampleFolder = { file: { text: "new" } };
    const { files } = await start(data);
    files.read
      .mockResolvedValueOnce(failed("Busy", "files_busy"))
      .mockResolvedValueOnce(ok(page("old", { next: 3, size: 10 })));
    await click(item(/^file/));
    expect(viewer("file").textContent).toContain("Busy");
    await click(screen.getByRole("button", { name: "Try again" }));
    expect(line(1)?.textContent).toBe("old");
    expect(within(viewer("file")).getByRole("status").textContent).toContain(
      "This file changed on disk.",
    );
    type("new");
    await enter();
    await click(within(screen.getByRole("list", { name: "Search results" })).getByRole("button"));
    expect(line(1)?.textContent).toBe("old");
    expect(files.read).toHaveBeenCalledTimes(3);
    await click(screen.getByRole("button", { name: "Reload" }));
    expect(files.read.mock.calls.at(-1)).toEqual(["s1", "file", 0, undefined]);
    expect(line(1)?.textContent).toBe("new");
    delete data.file;
    await focusWindow();
    expect(screen.getByText("This file no longer exists.")).toBeTruthy();
  });

  const results = () => screen.getByRole("list", { name: "Search results" });
  const toggle = (name: string) => screen.getByRole("button", { name });
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("search waits 300 ms after the last edit and Enter runs once with the latest options", async () => {
    const { files } = await start({ a: { text: "one two" } });
    vi.useFakeTimers();
    type("o");
    await advance(200);
    type("one");
    await advance(299);
    expect(files.search).not.toHaveBeenCalled();
    await advance(1);
    expect(files.search).toHaveBeenCalledWith("s1", "one", { caseSensitive: false, regex: false });
    expect(results().textContent).toContain("one two");
    await click(toggle("Match case"));
    expect(screen.queryByRole("list", { name: "Search results" })).toBeNull();
    await click(toggle("Regular expression"));
    expect(toggle("Regular expression").getAttribute("aria-pressed")).toBe("true");
    type("ONE");
    await enter();
    expect(screen.getByText("No results")).toBeTruthy();
    await advance(500);
    expect(files.search.mock.calls).toHaveLength(2);
    expect(files.search.mock.calls[1]).toEqual(["s1", "ONE", { caseSensitive: true, regex: true }]);
  });

  test("rejects malformed queries, marks invalid expressions, and permits listing and reading after errors", async () => {
    const { files } = await start({ a: { text: "hello" } });
    type("😀".repeat(1000));
    await enter();
    expect(files.search).toHaveBeenCalledTimes(1);
    type("😀".repeat(1001));
    await enter();
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText(/1 to 1,000/)).toBeTruthy();
    for (const text of ["a\0b", "a\rb", "a\nb"]) {
      fireEvent.paste(field(), { clipboardData: { getData: () => text } });
      await enter();
      expect(field().getAttribute("aria-invalid")).toBe("true");
    }
    expect(files.search).toHaveBeenCalledTimes(1);
    await click(toggle("Regular expression"));
    type("[");
    await enter();
    expect(screen.getByText("Invalid regular expression.")).toBeTruthy();
    expect(field().getAttribute("aria-invalid")).toBe("true");
    for (const code of ["timed_out", "git_unavailable"]) {
      files.search.mockResolvedValueOnce(failed("Server message", code));
      type(code);
      await enter();
      expect(screen.getByText("Server message")).toBeTruthy();
      expect(field().getAttribute("aria-invalid")).toBe("false");
    }
    type("");
    await click(item(/^a,/));
    expect(viewer("a").textContent).toContain("hello");
  });

  test("counts lines, announces partial and skipped results, marks UTF-16 positions and navigates the results", async () => {
    const path = "a\n\u202e.txt";
    const text = "😀\u200b\tmatch match";
    const { user, files } = await start({ [path]: { text: "first\n" + text + "\n\n" } });
    const hit = { line: 2, text, cut: "none" as const, column: 4, length: 5 };
    files.search.mockResolvedValueOnce(
      ok({
        complete: false,
        skipped: 2,
        files: [
          {
            path,
            lines: [hit, { line: 3, text: "", column: 0, length: null, cut: "none" }],
            more: 3,
          },
          {
            path: "b",
            lines: [
              { ...hit, cut: "both" },
              { ...hit, line: 4, cut: "start" },
              { ...hit, line: 5, cut: "end" },
            ],
            more: 0,
          },
        ],
      }),
    );
    await shortcut("f");
    type("match");
    await enter();
    const list = results();
    expect(screen.getByText("8 matching lines in 2 files").getAttribute("role")).toBe("status");
    expect(screen.getByText("Not every match is shown. Narrow the search.")).toBeTruthy();
    expect(screen.getByText(/Skipped 2 matching lines/)).toBeTruthy();
    expect(list.textContent).toContain("3 more matching lines");
    expect(list.querySelector("h3")?.textContent).toContain("(5)");
    expect(list.querySelector("[data-hidden-character='U+202E']")).toBeTruthy();
    const rows = within(list).getAllByRole("button");
    expect(rows[0].querySelector("mark")?.textContent).toBe("match");
    expect(rows[1].querySelector("mark")?.textContent).toBe("");
    expect(rows.slice(2).map((row) => row.lastElementChild?.textContent)).toEqual([
      "…" + text + "…",
      "…" + text,
      text + "…",
    ]);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(rows[0]);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(rows[1]);
    await user.keyboard("{ArrowUp}{Enter}");
    const view = viewer("a\\n[U+202E].txt");
    expect(view.querySelector('[aria-current="location"] mark')?.textContent).toBe("match");
    expect(view.querySelector("[data-hidden-character='U+200B']")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(field());
    await user.keyboard("{Escape}");
    expect(field().value).toBe("");
    expect(tree()).toBeTruthy();
  });
});
