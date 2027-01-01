import { handledShortcut } from "../test/keys";
import { clipboardItems } from "../test/clipboard";
import { markWords } from "../test/selection";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { failed, ok, type Outcome } from "../sessions";
import { openSession, repositoryOf, showGitTab } from "../test/git";
import { createMockGitSource } from "../test/app";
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
import type { FilesReadResult, FilesSource } from "./source";
import { workingPath } from "./git-path";
import { hour, needing, session } from "../test/sessions";
import type { SampleFolder } from "./mock-source";
import { showToolsTab } from "../shell";
import { writeSavedSetting } from "../saved-settings";
import { initAppearance, presets, saveCustomTheme } from "../theme";
import { flush, liveSource, result } from "../test/server";
import { agentItem } from "../test/timeline";
import { restoreRealTimers } from "../test/timers";

describe("browsing", () => {
  test("a failed search checks the folder and repeats the search at its new place", async () => {
    const { source, files } = await start({});
    files.search.mockResolvedValueOnce(failed("Gone", "not_found"));
    const check = vi.spyOn(source, "projectMissing").mockResolvedValue(ok(true));
    vi.spyOn(source, "relocateProject").mockResolvedValue(
      ok({ warning: "", confirm: "", missing: [] }),
    );
    type("needle");
    await enter();
    expect(check).toHaveBeenCalledWith("p1");
    await click(await screen.findByRole("button", { name: "Choose another place" }));
    await click(await screen.findByRole("button", { name: "Use this folder" }));
    await waitFor(() => expect(files.search).toHaveBeenCalledTimes(2));
    expect(field().value).toBe("needle");
  });

  test("a missing root offers the computer's picker and waits for confirmation", async () => {
    const { source, files } = await start({}, { list: async () => failed("Gone", "not_found") });
    const relocate = vi
      .spyOn(source, "relocateProject")
      .mockResolvedValueOnce(ok({ warning: "Different history", confirm: "checked", missing: [] }))
      .mockResolvedValueOnce(ok({ warning: "", confirm: "", missing: [{ folder: "/lost" }] }));
    await click(screen.getByRole("button", { name: "Choose another place" }));
    await click(await screen.findByRole("button", { name: "Use this folder" }));
    expect(screen.getByText("Different history")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(relocate).toHaveBeenCalledTimes(1);
    files.list.mockResolvedValue(ok(listing([])));
    await click(screen.getByRole("button", { name: "Use this folder anyway" }));
    expect(relocate).toHaveBeenLastCalledWith("p1", relocate.mock.calls[0]![1], "checked");
    expect(screen.getByText("Worktrees not found: /lost")).toBeTruthy();
    expect(screen.queryByText("Choose another place")).toBeNull();
  });

  test("refusing an added folder and cancelling a warning both leave the original session alone", async () => {
    const { source, files } = await start({}, { list: async () => failed("Gone", "not_found") });
    const relocate = vi
      .spyOn(source, "relocateProject")
      .mockResolvedValueOnce(failed("Already added", "already_added"))
      .mockResolvedValueOnce(ok({ warning: "Different history", confirm: "checked", missing: [] }));
    async function choose() {
      await click(screen.getByRole("button", { name: "Choose another place" }));
      await click(await screen.findByRole("button", { name: "Use this folder" }));
    }
    await choose();
    expect(screen.getByText("Already added")).toBeTruthy();
    await choose();
    expect(screen.queryByText("Already added")).toBeNull();
    await click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Different history")).toBeNull();
    expect(relocate).toHaveBeenCalledTimes(2);
    expect(files.list).toHaveBeenCalledTimes(1);
  });

  test("moving the open session reloads Files at the new root and closes the old file", async () => {
    const { source, files } = await start({ "old.txt": { text: "left behind" } });
    await click(item(/^old.txt/));
    expect(viewer("old.txt").textContent).toContain("left behind");
    files.list.mockResolvedValueOnce(ok(listing([])));
    await act(async () => {
      await source.moveToFolder("s1", "p1", "no-folder");
    });
    expect(files.list).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("region", { name: "old.txt" })).toBeNull();
    expect(screen.queryByRole("treeitem", { name: /^old.txt/ })).toBeNull();
  });

  test("Files requires a session and returns from another tab to the tree", async () => {
    const { files } = setup({ a: { text: "A" } });
    act(() => showToolsTab("files"));
    expect(screen.queryByRole("tree")).toBeNull();
    await showGitTab();
    await click(screen.getByRole("tab", { name: "Files" }));
    expect(screen.getByText("Open a session to see its files")).toBeTruthy();
    expect(files.list).not.toHaveBeenCalled();
    await openSession("s1");
    await showGitTab();
    await shortcut("e");
    expect(document.activeElement).toBe(item(/^a,/));
    await showGitTab();
    expect(screen.queryByRole("tree")).toBeNull();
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

  test("changed and new files say so", async () => {
    const git = createMockGitSource({
      repositories: {
        s1: repositoryOf({
          files: [
            { path: "src/send.ts", head: "a", index: "a", worktree: "b" },
            { path: "src/fresh.ts", worktree: "new" },
          ],
        }),
      },
    });
    await start(
      { "src/send.ts": { text: "b" }, "src/fresh.ts": { text: "new" }, same: { text: "x" } },
      {},
      git,
    );
    expect(item("src, folder").textContent).toBe("src");
    await click(item("src, folder"));
    expect(item("send.ts, file, 1 byte, changed").textContent).toBe("send.tsChanged");
    expect(item("fresh.ts, file, 3 bytes, new").textContent).toBe("fresh.tsNew");
    expect(item("same, file, 1 byte").textContent).toBe("same1 byte");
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
    expect(tree().textContent).toContain("Search to find other files");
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
    const { files, source } = setup({ "a/b/c/d.txt": { text: "test\n".repeat(200) } });
    act(() =>
      source.put({
        sessions: [session("s1", { worktree: { branch: "topic", state: "ready" } }), session("s2")],
      }),
    );
    await openSession("s1");
    await shortcut("e");
    for (const name of ["a", "b", "c", "d.txt"]) await click(item(new RegExp("^" + name + ",")));
    const code = viewer("a/b/c/d.txt").querySelector("code")!;
    fireEvent.scroll(code.parentElement!, { target: { scrollTop: 1000 } });
    await shortcut("f");
    expect(document.activeElement).toBe(field());
    type("test");
    await click(screen.getByRole("button", { name: "Match case" }));
    await showGitTab();
    await act(async () => source.write("s1", agentItem(1, "See a/b/c/d.txt")));
    await screen.findByRole("button", { name: "a/b/c/d.txt" });
    await click(screen.getByRole("tab", { name: "Files" }));
    expect(field().value).toBe("test");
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
    screen.getByRole<HTMLInputElement>("combobox", { name: "Search sessions and commands" });

  test("Go to file warns when an incomplete search finds nothing", async () => {
    const { source, user } = setup({});
    vi.spyOn(source, "findFiles").mockResolvedValue(ok({ paths: [], complete: false }));
    await openSession("s1");
    await shortcut("k", false);
    await user.type(ordinary(), "Go to file");
    await user.keyboard("{Enter}");
    expect(await screen.findByText("Not every file was searched.")).toBeTruthy();
    expect(screen.queryByText("No file matches.")).toBeNull();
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
    restoreRealTimers();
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
});

describe("viewing and searching", () => {
  const line = (number: number) => document.querySelector(`[data-line="${number}"]`);
  const code = () => document.querySelector("[data-file-viewer] code")!;
  const scroll = async (top: number) =>
    act(async () => {
      fireEvent.scroll(code().parentElement!, { target: { scrollTop: top } });
    });

  test("an open file uses the selected theme's comment token", async () => {
    await start({ "tide.ts": { text: "const metres = 4; // height" } });
    initAppearance();
    await click(item(/^tide\.ts/));
    const comment = () => line(1)?.querySelector(".text-syn-comment");
    await waitFor(() => expect(comment()?.textContent).toContain("height"));
    const mounted = comment();
    const colour = () => document.documentElement.style.getPropertyValue("--syn-comment");
    const before = colour();
    act(() => {
      saveCustomTheme("sea", {
        ...presets.light[1]!,
        name: "Sea",
        syntax: { comment: "#133920", italicComments: true },
      });
      writeSavedSetting("theme.light", "sea");
    });
    expect(colour()).toContain("#133920");
    expect(comment()).toBe(mounted);
    act(() => writeSavedSetting("theme.light", "Original"));
    expect(colour()).toBe(before);
    expect(comment()).toBe(mounted);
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

  test("a selected picture file gets the next reader ahead of queued message previews", async () => {
    const { source } = setup({ "map.png": { hidden: "binary", size: 2048 } });
    const first = deferred<Outcome<string>>();
    const rest = deferred<Outcome<string>>();
    const read = vi
      .spyOn(source, "readPicture")
      .mockImplementationOnce(() => first.promise)
      .mockImplementation(() => rest.promise);
    await openSession("s1");
    await act(async () =>
      source.write("s1", agentItem(1, "![A](a.png) ![B](b.png) ![C](c.png) ![D](d.png)")),
    );
    await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    await shortcut("e");
    await click(item(/^map/));
    expect(read).toHaveBeenCalledTimes(3);
    await act(async () => first.resolve(ok("data:image/png;base64,AA==")));
    expect(read.mock.calls.map(([, picture]) => picture.id)).toEqual([
      "a.png",
      "b.png",
      "c.png",
      "map.png",
    ]);
  });

  test("returning to a picture file shares its unfinished read", async () => {
    const { source } = setup({
      "a.png": { hidden: "binary", size: 2048 },
      "b.png": { hidden: "binary", size: 2048 },
    });
    const { fake, source: server } = await liveSource();
    vi.spyOn(source, "readPicture").mockImplementation(server.readPicture);
    const pending = () => fake.requests.filter(({ method }) => method === "images.read");
    const page = (next: number | null) =>
      fake.replyTo(
        "images.read",
        result({ mediaType: "image/png", version: "1", size: 6, data: "AAAA", next }),
      );
    await openSession("s1");
    await shortcut("e");
    await click(item(/^a.png/));
    await click(item(/^b.png/));
    await click(item(/^a.png/));
    expect(pending()).toMatchObject([
      { params: { source: { path: "a.png" } } },
      { params: { source: { path: "b.png" } } },
    ]);
    await act(async () => {
      page(3);
      page(3);
      await flush();
    });
    expect(pending()).toMatchObject([
      { params: { source: { path: "a.png" }, after: { offset: 3 } } },
    ]);
    await act(async () => page(null));
    expect(screen.getByRole("button", { name: "Open picture, a.png" })).toBeTruthy();
  });

  test("a picture file is shown and opens over the window", async () => {
    const app = setup({ "public/map.png": { hidden: "binary", size: 2048 } });
    const { items, write } = clipboardItems();
    const url = "data:image/png;base64,AA==";
    const readPicture = vi.spyOn(app.source, "readPicture").mockResolvedValue(ok(url));
    await openSession("s1");
    await shortcut("e");
    await click(item("public, folder"));
    await click(item(/^map/));
    expect(readPicture).toHaveBeenCalledWith(
      "s1",
      {
        kind: "file",
        item: "binary",
        id: "public/map.png",
      },
      expect.any(Function),
    );
    const shown = await screen.findByRole("button", { name: "Open picture, map.png" });
    await click(screen.getByRole("button", { name: "Copy picture" }));
    expect(write).toHaveBeenCalledOnce();
    expect((await items[0]!["image/png"]!).type).toBe("image/png");
    expect(viewer("public/map.png").textContent).not.toContain("Binary file");
    await click(shown);
    expect(screen.getByRole("dialog").textContent).toContain("map.png");
  });

  const results = () => screen.getByRole("list", { name: "Search results" });
  const names = () => screen.getByRole("list", { name: "Files with this name" });
  const toggle = (name: string) => screen.getByRole("button", { name });
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  afterEach(() => {
    restoreRealTimers();
  });

  test("search waits 300 ms after the last edit and Enter runs once with the latest options", async () => {
    const { files } = await start({ a: { text: "one two" } });
    vi.useFakeTimers();
    type("o");
    await advance(200);
    type("one");
    handledShortcut(field(), "Enter", { ctrlKey: true, shiftKey: true });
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

  test.each(["Files: Refresh", "refresh from Git", "turn end", "window focus"])(
    "%s updates matching names and lines with the current search options",
    async (trigger) => {
      const data: SampleFolder = { "retry.ts": { text: "retry();" } };
      const { source, user, files } = await start(data);
      type("retry");
      await click(toggle("Match case"));
      await click(toggle("Regular expression"));
      await enter();
      expect(results().textContent).toContain("retry();");
      expect(names().textContent).toContain("retry.ts");

      if (trigger === "turn end")
        await act(async () => source.put({ sessions: [session("s1", { state: "working" })] }));
      if (trigger === "refresh from Git") await showGitTab();
      delete data["retry.ts"];
      data["send.ts"] = { text: "RETRY();" };
      if (trigger === "Files: Refresh" || trigger === "refresh from Git") {
        await shortcut("k", false);
        await user.keyboard("Files: Refresh{Enter}");
      } else if (trigger === "turn end") {
        await act(async () => source.put({ sessions: [session("s1", { state: "done" })] }));
      } else await focusWindow();

      expect(screen.queryByRole("list", { name: "Search results" })).toBeNull();
      expect(screen.getByText("No results")).toBeTruthy();
      expect(field().value).toBe("retry");
      expect(files.find).toHaveBeenLastCalledWith("s1", "retry", true);
      expect(files.search).toHaveBeenLastCalledWith("s1", "retry", {
        caseSensitive: true,
        regex: true,
      });
    },
  );

  test("a new search clears the old warning while a folder refresh is pending", async () => {
    const { files } = await start({});
    const folder = deferred<Awaited<ReturnType<FilesSource["list"]>>>();
    files.list.mockReturnValueOnce(folder.promise);
    await focusWindow();
    files.find.mockResolvedValueOnce(ok({ paths: [], complete: false }));
    type("settings.json");
    await enter();
    expect(screen.getByText("Not every file was searched.")).toBeTruthy();
    fireEvent.focus(window);
    expect(files.find).toHaveBeenLastCalledWith("s1", "settings.json", true);
    expect(screen.queryByText("Not every file was searched.")).toBeNull();
    expect(screen.getByText("Searching file names…")).toBeTruthy();
    await act(async () => folder.resolve(ok(listing([]))));
  });

  test("turn end keeps the focused match mounted while results refresh", async () => {
    const { source, files, user } = await start({ "a.ts": { text: "retry();\n".repeat(100) } });
    type("retry");
    await enter();
    await act(async () => source.put({ sessions: [session("s1", { state: "working" })] }));
    const rows = within(results()).getAllByRole("button");
    rows[49].focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(rows[50]);
    const held = deferred<Awaited<ReturnType<FilesSource["search"]>>>();
    expect(files.search).toHaveBeenCalledTimes(1);
    files.search.mockReturnValueOnce(held.promise);
    await act(async () => source.put({ sessions: [session("s1", { state: "done" })] }));
    expect(files.search).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(rows[50]);
    await act(async () => held.resolve(await files.search.mock.results[0].value));
    expect(document.activeElement).toBe(rows[50]);
  });

  test("one field finds names first, then words, and both can be walked with the arrow keys", async () => {
    const { files, user } = await start({
      "src/retry.ts": { text: "export const limit = 3;" },
      "src/send.ts": { text: "retry();" },
    });
    await shortcut("f");
    type("retry");
    await enter();
    expect(files.find).toHaveBeenCalledWith("s1", "retry", false);
    expect(names().textContent).toBe("retry.tssrc");
    expect(results().textContent).toContain("src/send.ts");
    await user.keyboard("{ArrowDown}");
    expect(names().contains(document.activeElement)).toBe(true);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("1retry();");
    await user.keyboard("{ArrowUp}{Enter}");
    expect(viewer("src/retry.ts").textContent).toContain("limit");
    type("limit");
    await enter();
    expect(screen.queryByRole("list", { name: "Files with this name" })).toBeNull();
    type("send.ts");
    await enter();
    expect(names().textContent).toBe("send.tssrc");
    expect(screen.queryByText("No results")).toBeNull();
  });

  test("an incomplete file name search cannot rule out matches", async () => {
    const { files } = await start({});
    files.find.mockResolvedValueOnce(ok({ paths: [], complete: false }));
    type("settings.json");
    await enter();
    expect(screen.getByText("Not every file was searched.")).toBeTruthy();
    expect(screen.queryByText("No results")).toBeNull();
  });

  test("an invalid expression leaves the current file name warning visible", async () => {
    const { files } = await start({});
    files.find.mockResolvedValueOnce(ok({ paths: ["[draft].txt"], complete: false }));
    type("[");
    await click(toggle("Regular expression"));
    await enter();
    expect(names().textContent).toContain("[draft].txt");
    expect(screen.getByText("Invalid regular expression.")).toBeTruthy();
    expect(screen.getByText("Not every file was searched.")).toBeTruthy();
    type("next");
    expect(screen.queryByText("Not every file was searched.")).toBeNull();
  });

  test("returning to a session resumes only the unfinished filename search", async () => {
    const { files } = await start({
      "src/retry.ts": { text: "send();" },
      "src/send.ts": { text: "retry();" },
    });
    type("retry");
    await enter();
    const held = deferred<Awaited<ReturnType<FilesSource["find"]>>>();
    files.find.mockReturnValueOnce(held.promise);
    type("send");
    await enter();
    expect(results().textContent).toContain("send();");
    expect(names().textContent).toBe("retry.tssrc");
    await openSession("s2");
    await openSession("s1");
    expect(field().value).toBe("send");
    await waitFor(() => expect(names().textContent).toBe("send.tssrc"));
    expect(files.search).toHaveBeenCalledTimes(2);
  });

  test("only the best names show at first, and a server without that search is not blamed", async () => {
    const data = Object.fromEntries(
      Array.from({ length: 8 }, (_, i) => [`part-${i}.txt`, { text: "x" }]),
    );
    const { files } = await start(data);
    type("part");
    await enter();
    expect(names().children).toHaveLength(5);
    await click(screen.getByRole("button", { name: "Show more files" }));
    expect(names().children).toHaveLength(8);
    files.find.mockResolvedValueOnce(failed("Too old", "unknown_method"));
    type("x");
    await enter();
    expect(screen.queryByText(/could not be searched/)).toBeNull();
    expect(screen.getByText("8 matching lines in 8 files")).toBeTruthy();
    files.find.mockResolvedValueOnce(failed("Busy", "files_busy"));
    type("part-1");
    await enter();
    expect(screen.getByText("File names could not be searched. Busy")).toBeTruthy();
    expect(screen.queryByText("No results")).toBeNull();
    const retry = deferred<Awaited<ReturnType<FilesSource["find"]>>>();
    files.find.mockReturnValueOnce(retry.promise);
    await click(toggle("Try again"));
    expect(files.find).toHaveBeenLastCalledWith("s1", "part-1", true);
    expect(screen.queryByText("No results")).toBeNull();
    expect(screen.getByText("Searching file names…")).toBeTruthy();
    await act(async () => retry.resolve(ok({ paths: ["part-1.txt"], complete: true })));
    expect(names().textContent).toContain("part-1.txt");
    expect(screen.queryByText(/could not be searched/)).toBeNull();
    expect(files.search).toHaveBeenCalledTimes(3);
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
    fireEvent.paste(field(), { clipboardData: { getData: () => "a\nb" } });
    await enter();
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(files.search).toHaveBeenCalledTimes(1);
    await click(toggle("Regular expression"));
    type("[");
    await enter();
    expect(screen.getByText("Invalid regular expression.")).toBeTruthy();
    expect(field().getAttribute("aria-invalid")).toBe("true");
    files.search.mockResolvedValueOnce(failed("Server message", "timed_out"));
    type("timed_out");
    await enter();
    expect(screen.getByText("Server message")).toBeTruthy();
    expect(field().getAttribute("aria-invalid")).toBe("false");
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

test("a nested listing checks the project and retries the expanded folder", async () => {
  const { source, files } = await start({ "src/a.txt": { text: "a" } });
  files.list.mockResolvedValueOnce(failed("Gone", "not_found"));
  const check = vi.spyOn(source, "projectMissing").mockResolvedValue(ok(true));
  vi.spyOn(source, "relocateProject").mockResolvedValue(
    ok({ warning: "", confirm: "", missing: [] }),
  );
  await click(item("src, folder"));
  expect(check).toHaveBeenCalledWith("p1");
  await click(screen.getByRole("button", { name: "Choose another place" }));
  await click(await screen.findByRole("button", { name: "Use this folder" }));
  expect(item(/^a.txt/)).toBeTruthy();
});

test("Files offers recovery for a worktree already missing at startup", async () => {
  const { source, files } = setup();
  const check = vi.spyOn(source, "projectMissing").mockResolvedValue(ok(true));
  const worktree = { branch: "work", state: "missing" } as const;
  await act(async () => source.put({ sessions: [session("s1", { worktree })] }));
  await openSession("s1");
  await shortcut("e");
  expect(files.list).not.toHaveBeenCalled();
  expect(check).toHaveBeenCalledWith("p1");
  await click(screen.getByRole("button", { name: "Choose another place" }));
  vi.spyOn(source, "relocateProject").mockResolvedValue(
    ok({ warning: "", confirm: "", missing: [{ folder: "/lost" }] }),
  );
  await click(await screen.findByRole("button", { name: "Use this folder" }));
  await act(async () =>
    source.put({ sessions: [session("s1", { worktree: { ...worktree, state: "ready" } })] }),
  );
  expect(tree()).toBeTruthy();
  expect(screen.getByText("Worktrees not found: /lost")).toBeTruthy();
});

test("only a finished Markdown file offers its words and exact lines to either chat", async () => {
  const { user, source } = await start({
    "notes.txt": { text: "Same" },
    "walk.MD": { text: "Same\nSame\nAgain" },
  });
  const ask = vi.spyOn(source, "askSideChat");
  await click(item(/^notes.txt,/));
  markWords(viewer("notes.txt").querySelector("[data-line]")!);
  expect(screen.queryByRole("toolbar", { name: "Selected words" })).toBeNull();
  await click(item(/^walk.MD,/));
  markWords(viewer("walk.MD").querySelector("p")!);
  await user.click(screen.getByRole("button", { name: "Ask about this" }));
  expect(screen.getByRole("group", { name: "Words from walk.MD" }).textContent).toContain("Again");
  await click(screen.getByText("Raw"));
  const lines = viewer("walk.MD").querySelectorAll("[data-line]");
  markWords(lines[1]!, lines[2]!);
  expect(screen.getByRole("button", { name: "Ask about this" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Ask in side chat" }));
  const side = await screen.findByRole("region", { name: "Side chat" });
  expect(within(side).getByRole("group", { name: "Words from walk.MD:2-3" })).toBeTruthy();
  await user.type(
    await within(side).findByRole("textbox", { name: "Ask a quick question" }),
    "Why?{Enter}",
  );
  await waitFor(() =>
    expect(ask).toHaveBeenCalledWith(
      expect.any(String),
      "From walk.MD:2-3:\n\n> Same\n> Again\n\nWhy?",
    ),
  );
});

test("a Markdown file has no quote while the next part is still arriving", async () => {
  const held = deferred<Outcome<FilesReadResult>>();
  const { files } = await start({ "route.md": { text: "walk" } });
  files.read
    .mockResolvedValueOnce(ok(page("wa", { next: 2, size: 4 })))
    .mockReturnValueOnce(held.promise);
  await click(item(/^route.md,/));
  await click(screen.getByText("Raw"));
  const line = () => viewer("route.md").querySelector("[data-line]")!;
  markWords(line());
  expect(screen.queryByRole("toolbar", { name: "Selected words" })).toBeNull();
  await act(async () => held.resolve(ok(page("lk", { start: 2, size: 4 }))));
  markWords(line());
  await click(screen.getByRole("button", { name: "Ask about this" }));
  expect(screen.getByRole("group", { name: "Words from route.md:1" }).textContent).toContain(
    "walk",
  );
});

test("asking from a wide file shows and focuses the conversation", async () => {
  const { user } = await start({ "Walk.md": { text: "River" } });
  await click(item(/^Walk.md/));
  await click(screen.getByText("Raw"));
  await user.click(screen.getByRole("button", { name: "Make wide" }));
  markWords(viewer("Walk.md").querySelector("[data-line]")!);
  await user.click(screen.getByRole("button", { name: "Ask about this" }));
  expect(screen.getByRole("main", { hidden: true }).hasAttribute("inert")).toBe(false);
  await waitFor(() =>
    expect(document.activeElement === screen.getByLabelText("Message")).toBe(true),
  );
});

test("a changed Markdown file offers neither action on its old lines", async () => {
  const data = { "Walk.md": { text: "River" } };
  await start(data);
  await click(item(/^Walk.md/));
  data["Walk.md"] = { text: "Bridge" };
  await focusWindow();
  const file = viewer("Walk.md");
  expect(file.textContent).toContain("This file changed on disk.");
  markWords(file.querySelector("p")!);
  expect(screen.queryByRole("button", { name: "Ask about this" })).toBeNull();
  await click(screen.getByText("Raw"));
  markWords(file.querySelector("[data-line]")!);
  expect(screen.queryByRole("button", { name: "Ask about this" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Ask in side chat" })).toBeNull();
});

test("a clipped Markdown file offers neither action", async () => {
  const { files } = await start({ "Walk.md": { text: "River" } });
  const limit = 8 * 1024 * 1024;
  files.read.mockResolvedValueOnce(
    ok(page("River\n".repeat(100).padEnd(limit, "x"), { next: limit, size: limit + 1 })),
  );
  await click(item(/^Walk.md/));
  const file = viewer("Walk.md");
  expect(file.textContent).toContain("Only the first 8 MB are shown.");
  markWords(file.querySelector("[data-line]")!);
  expect(screen.queryByRole("button", { name: "Ask about this" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Ask in side chat" })).toBeNull();
});

test("an unchanged source file offers a cited range, a saved comment and its original code after refresh", async () => {
  const data = { "cart.ts": { text: "a\nb\nc\nd\n  cost\n  tax" } };
  const { user, source } = await start(data);
  const send = vi.spyOn(source, "send");
  await click(item(/^cart.ts,/));
  const button = (name: string) => screen.getByRole("button", { name });
  fireEvent.keyDown(button("Select line 6"), { key: "Enter" });
  fireEvent.keyDown(button("Select line 5"), { key: " ", shiftKey: true });
  expect(viewer("cart.ts").querySelectorAll("[data-selected]")).toHaveLength(2);
  await user.click(button("Quote"));
  screen.getByRole("group", { name: "Words from cart.ts:5-6" });
  await user.click(button("Select line 5"));
  fireEvent.click(button("Select line 6"), { shiftKey: true });
  await user.click(button("Comment"));
  expect((button("Add") as HTMLButtonElement).disabled).toBe(true);
  await user.keyboard("Round it{Enter}");
  data["cart.ts"] = { text: "a\nb\nc\nd\n  changed\n  tax" };
  await focusWindow();
  screen.getByText(/Some original lines/);
  await user.click(button("Reload"));
  await user.click(button("Show the comments"));
  const list = await screen.findByRole("dialog", { name: "Comments" });
  within(list).getByText(/Original lines unavailable/);
  expect(list.querySelector("pre")?.textContent).toBe("5    cost\n6    tax");
  await user.click(within(list).getByRole("button", { name: "Remove the comment" }));
  await user.click(button("Undo"));
  await user.click(button("Send 1 comment"));
  expect(send.mock.lastCall?.[1]).toBe("cart.ts, lines 5–6\n>   cost\n>   tax\n\nRound it");
});

test("a pending file check leaves a saved passage available without a change warning", async () => {
  const { files, user } = await start({ "cart.ts": { text: "cost" } });
  files.read.mockResolvedValueOnce(ok(page("cost")));
  await click(item(/^cart.ts,/));
  const button = (name: string) => screen.getByRole("button", { name });
  await user.click(button("Select line 1"));
  await user.click(button("Comment"));
  await user.keyboard("Round it{Enter}");
  const held = deferred<Outcome<FilesReadResult>>();
  files.read.mockReturnValueOnce(held.promise);
  await focusWindow();
  expect(screen.queryByRole("button", { name: "Select line 1" })).toBeNull();
  expect(screen.queryByText(/Some original lines/)).toBeNull();
  await user.click(button("Show the comments"));
  await user.click(await screen.findByRole("button", { name: "Edit comment: Round it" }));
  expect(screen.queryByText(/Original lines unavailable/)).toBeNull();
  expect(button("Quote").hasAttribute("disabled")).toBe(false);
  await act(async () => held.resolve(ok(page("", { content: { kind: "unchanged" }, size: 4 }))));
  button("Select line 1");
  expect(screen.queryByText(/Original lines unavailable/)).toBeNull();
});

test("a partial source file has no gutter actions until reading finishes", async () => {
  const held = deferred<Outcome<FilesReadResult>>();
  const { files, user } = await start({ "code.js": { text: "a\nb" } });
  files.read
    .mockResolvedValueOnce(ok(page("a\n", { next: 2, size: 3 })))
    .mockReturnValueOnce(held.promise);
  await click(item(/^code.js,/));
  expect(screen.queryByRole("button", { name: "Select line 1" })).toBeNull();
  await act(async () => held.resolve(ok(page("b", { start: 2, size: 3 }))));
  await user.click(screen.getByRole("button", { name: "Select line 1" }));
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("button", { name: "Quote" })).toBeNull();
  viewer("code.js");
});
