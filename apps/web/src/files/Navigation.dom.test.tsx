import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { openSession, repositoryOf, startOpen } from "../test/git";
import {
  click,
  deferred,
  field,
  item,
  listing,
  setup,
  shortcut,
  start,
  tree,
  viewer,
} from "../test/files";
import { workingPath } from "./git-path";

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

test("ordinary mode keeps the selected command above arriving files and never truncates a query", async () => {
  const { source, user } = setup();
  const held = deferred<Outcome<{ paths: string[]; complete: boolean }>>();
  const findFiles = vi.spyOn(source, "findFiles").mockReturnValueOnce(held.promise);
  await openSession("s1");
  await shortcut("k", false);
  expect(findFiles).not.toHaveBeenCalled();
  fireEvent.change(ordinary(), { target: { value: "show files" } });
  await user.keyboard("{ArrowDown}");
  const highlighted = () => document.querySelector("[role=option][data-highlighted]")?.textContent;
  expect(highlighted()).toContain("Show files");
  await act(async () => held.resolve(ok({ paths: ["show files.txt"], complete: true })));
  expect(
    screen
      .getAllByRole("group")
      .filter((group) => group.closest('[role="dialog"]'))
      .map((group) => group.firstElementChild?.textContent),
  ).toEqual(["Sessions", "Commands", "Files in this session's folder"]);
  expect(highlighted()).toContain("Show files");
  expect(highlighted()).not.toContain(".txt");
  const query = "😀".repeat(201);
  fireEvent.change(ordinary(), { target: { value: query } });
  expect(ordinary().value).toBe(query);
  expect(screen.getByText("No file matches.")).toBeTruthy();
  expect(findFiles).toHaveBeenCalledTimes(1);
  findFiles.mockResolvedValueOnce(failed("Could not find files"));
  fireEvent.change(ordinary(), { target: { value: "😀".repeat(200) } });
  expect(await screen.findByText("Could not find files")).toBeTruthy();
  findFiles.mockResolvedValueOnce(failed("Finder failed"));
  fireEvent.change(ordinary(), { target: { value: "Search in files" } });
  await screen.findByText("Finder failed");
  await click(option(/Search in files/));
  await waitFor(() => expect(document.activeElement).toBe(field()));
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

test("Git only opens the untracked row when a staged deletion shares its path", async () => {
  await startOpen({
    repositories: {
      s1: repositoryOf({
        root: "/repo",
        folder: "/repo",
        files: [
          { path: "f", head: "before" },
          { path: "f", worktree: "new" },
        ],
      }),
    },
  });
  const row = (name: string) => within(screen.getByRole("button", { name }).closest("li")!);
  expect(row("f, deleted").queryByRole("button", { name: "Open file" })).toBeNull();
  expect(row("f, untracked").getByRole("button", { name: "Open file" })).toBeTruthy();
});
