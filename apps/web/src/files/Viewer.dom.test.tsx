import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import {
  click,
  deferred,
  enter,
  field,
  focusWindow,
  item,
  page,
  shortcut,
  start,
  tree,
  type,
  viewer,
} from "../test/files";
import type { FilesReadResult, FilesSearchResult, SearchLine } from "./source";
import type { SampleFolder } from "./mock-source";
import { openSession } from "../test/git";

const line = (number: number) => document.querySelector(`[data-line="${number}"]`);
const code = () => document.querySelector("[data-file-viewer] code")!;
const scroll = async (top: number) =>
  act(async () => {
    fireEvent.scroll(code().parentElement!, { target: { scrollTop: top } });
  });
const hit = (line: number, text = "needle"): SearchLine => ({
  line,
  text,
  column: 0,
  length: 6,
  cut: "none",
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

test("loads a distant result and highlights only a matching uncut start", async () => {
  const { files } = await start({
    "a.txt": { text: ("x".repeat(66) + "\n").repeat(89999) + "needle\n" },
  });
  async function open(result: SearchLine) {
    files.search.mockResolvedValueOnce(
      ok({ files: [{ path: "a.txt", lines: [result], more: 0 }], complete: true, skipped: 0 }),
    );
    type("needle");
    await enter();
    await click(within(screen.getByRole("list", { name: "Search results" })).getByRole("button"));
  }
  await open(hit(90000));
  expect(files.read).toHaveBeenCalledTimes(6);
  expect(line(90000)?.getAttribute("aria-current")).toBe("location");
  expect(line(90000)?.querySelector("mark")?.textContent).toBe("needle");
  expect(code().parentElement!.scrollTop).toBe(89999 * 20);
  await open({ ...hit(90000), cut: "start" });
  expect(line(90000)?.querySelector("mark")).toBeNull();
  await open(hit(90000, "before"));
  expect(line(90000)?.querySelector("mark")).toBeNull();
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
