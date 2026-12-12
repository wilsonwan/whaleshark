import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { openSession, showGitTab } from "../test/git";
import {
  click,
  deferred,
  enter,
  field,
  item,
  shortcut,
  start,
  tree,
  type,
  viewer,
} from "../test/files";
import type { FilesSearchResult } from "./source";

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

test("only the newest query can finish, and a replacement elsewhere offers retry", async () => {
  const { files } = await start({ a: { text: "new" } });
  const held = deferred<Outcome<FilesSearchResult>>();
  files.search.mockReturnValueOnce(held.promise);
  type("old");
  await enter();
  type("new");
  await enter();
  await act(async () => held.resolve(failed("Replaced", "superseded")));
  expect(results().textContent).toContain("new");
  files.search.mockResolvedValueOnce(failed("Replaced", "superseded"));
  await enter();
  expect(screen.getByText("Another search replaced this one.")).toBeTruthy();
  await click(toggle("Try again"));
  expect(results().textContent).toContain("new");
  for (const action of ["clear", "switch"]) {
    const pending = deferred<Outcome<FilesSearchResult>>();
    files.search.mockReturnValueOnce(pending.promise);
    type("pending");
    await enter();
    if (action === "clear") type("");
    else {
      await openSession("s2");
      await shortcut("e");
    }
    await act(async () => pending.resolve(failed("Wrong session")));
    expect(tree()).toBeTruthy();
    expect(screen.queryByText("Wrong session")).toBeNull();
  }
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

test("selected viewer text starts a search, while a multi-line selection leaves the query alone", async () => {
  await start({ "notes.txt": { text: "one\ntwo" } });
  await click(item(/^notes/));
  const code = viewer("notes.txt").querySelector("code")!;
  const selection = window.getSelection()!;
  const first = code.firstElementChild!.lastChild!;
  selection.setBaseAndExtent(first, 0, first, 3);
  await shortcut("f");
  expect(field().value).toBe("one");
  expect(document.activeElement).toBe(field());
  selection.setBaseAndExtent(first, 0, code.lastElementChild!.lastChild!, 3);
  await shortcut("f");
  expect(field().value).toBe("one");
});

test("restoring Git after another session showed Files never sends the hidden query", async () => {
  const { files } = await start();
  vi.useFakeTimers();
  type("waiting");
  await showGitTab();
  for (const elapsed of [0, 500]) {
    await openSession("s2");
    await shortcut("e");
    await advance(elapsed);
    await openSession("s1");
    expect(screen.getByRole("tab", { name: "Git", selected: true })).toBeTruthy();
    await advance(500);
    expect(files.search).not.toHaveBeenCalled();
  }
  await click(screen.getByRole("tab", { name: "Files" }));
  await advance(0);
  expect(files.search).toHaveBeenCalledExactlyOnceWith("s1", "waiting", {
    caseSensitive: false,
    regex: false,
  });
});

test("reopening Files waits out the remainder of the 300 ms after typing", async () => {
  const { files } = await start();
  vi.useFakeTimers();
  type("waiting");
  await advance(100);
  await showGitTab();
  await click(screen.getByRole("tab", { name: "Files" }));
  await advance(199);
  expect(files.search).not.toHaveBeenCalled();
  await advance(1);
  expect(files.search).toHaveBeenCalledTimes(1);
});

test("holding Enter starts one search per press", async () => {
  const { files } = await start();
  const held = deferred<Outcome<FilesSearchResult>>();
  files.search.mockReturnValue(held.promise);
  type("find");
  await enter();
  for (let i = 0; i < 10; i++) fireEvent.keyDown(field(), { key: "Enter", repeat: true });
  expect(files.search).toHaveBeenCalledTimes(1);
  await enter();
  expect(files.search).toHaveBeenCalledTimes(2);
  await act(async () => held.resolve(ok({ files: [], complete: true, skipped: 0 })));
});

test("opening the same match again restores the start of a long line", async () => {
  await start({ notes: { text: "find " + "x".repeat(500) } });
  type("find");
  await enter();
  const match = within(results()).getByRole("button");
  await click(match);
  const box = viewer("notes").querySelector("code")!.parentElement!;
  fireEvent.scroll(box, { target: { scrollLeft: 900 } });
  expect(box.scrollLeft).toBe(900);
  await click(match);
  expect(box.scrollLeft).toBe(0);
});
