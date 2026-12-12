import { act, fireEvent, screen, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { failed, ok } from "../sessions/project-actions";
import { openSession, showGitTab } from "../test/git";
import {
  click,
  deferred,
  field,
  focusWindow,
  item,
  listing,
  setup,
  shortcut,
  start,
  tree,
  type,
  viewer,
} from "../test/files";
import type { FilesSource } from "./source";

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
  expect(item("file, file, 6 bytes, ignored by Git").textContent).toContain("Ignored by Git");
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
  expect(within(tree()).getByRole("status").textContent).toContain("Loading");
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

test("reports non-UTF-8 omissions independently on a complete listing and retries a failed child", async () => {
  const { files } = await start(
    {},
    {
      list: async () =>
        ok(listing([{ kind: "folder", name: "sub" }], { unlisted: 1, total: 2, ignored: "none" })),
    },
  );
  expect(tree().textContent).toContain("1 name is not UTF-8");
  expect(tree().textContent).not.toContain("Go to file");
  files.list
    .mockResolvedValueOnce(failed("Try later", "files_busy"))
    .mockResolvedValueOnce(ok(listing([])));
  await click(item(/^sub/));
  expect(tree().textContent).toContain("Try later");
  await click(screen.getByRole("button", { name: "Try again" }));
  expect(files.list.mock.calls.at(-1)).toEqual(["s1", "sub"]);
  expect(tree().textContent).toContain("Empty folder");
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

test("a late link target leaves focus in Search in files", async () => {
  const { files } = await start({
    "a/b/child": { text: "file" },
    link: { link: { to: "folder", target: "a/b" } },
  });
  const held = deferred<Awaited<ReturnType<FilesSource["list"]>>>();
  files.list.mockReturnValueOnce(held.promise);
  await click(item("link, link to a folder"));
  expect(files.list).toHaveBeenLastCalledWith("s1", "a");
  await shortcut("f");
  expect(document.activeElement).toBe(field());
  await act(async () => held.resolve(ok(listing([{ name: "b", kind: "folder" }], { path: "a" }))));
  expect(item("b, folder").getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(field());
});
