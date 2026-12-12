import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import {
  click,
  deferred,
  enter,
  focusWindow,
  item,
  page,
  start,
  type,
  viewer,
} from "../test/files";
import type { FilesReadResult, SearchLine } from "./source";
import type { SampleFolder } from "./mock-source";
import * as colours from "../markdown/highlight";

const mib = 1024 * 1024;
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
}, 15000);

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

test("a single two-page line remains one uncoloured line", async () => {
  const { files } = await start({ "min.js": { text: "a".repeat(2 * mib) } });
  await click(item(/^min/));
  expect(files.read.mock.calls.map((call) => call[2])).toEqual([0, mib]);
  expect(code().children).toHaveLength(1);
  expect(line(1)?.textContent?.length).toBe(2 * mib);
  expect(screen.getByText("Too large to highlight")).toBeTruthy();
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

test("the byte and line highlighting limits are inclusive and plaintext stays plain", async () => {
  const highlighter = vi.spyOn(colours, "highlight").mockResolvedValue(null);
  try {
    const { files } = await start({
      "a.ts": { text: "a" },
      "b.ts": { text: "b" },
      "c.ts": { text: "c" },
      "d.ts": { text: "d" },
      "e.txt": { text: "plain" },
    });
    files.read.mockResolvedValueOnce(ok(page("value\n".repeat(20000), { size: mib })));
    await click(item(/^a.ts/));
    expect(highlighter).toHaveBeenCalledWith("ts", expect.stringContaining("value"));
    expect(screen.queryByText("Too large to highlight")).toBeNull();
    highlighter.mockClear();
    files.read.mockResolvedValueOnce(ok(page("value\n".repeat(20001))));
    await click(item(/^b.ts/));
    expect(screen.getByText("Too large to highlight")).toBeTruthy();
    files.read.mockResolvedValueOnce(ok(page("value\n".repeat(100), { size: mib + 1, next: 600 })));
    await click(item(/^c.ts/));
    expect(screen.getByText("Too large to highlight")).toBeTruthy();
    await click(item(/^e.txt/));
    expect(screen.queryByText("Too large to highlight")).toBeNull();
    expect(highlighter).not.toHaveBeenCalled();
    await click(item(/^d.ts/));
    expect(highlighter).toHaveBeenCalled();
  } finally {
    highlighter.mockRestore();
  }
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

test("cuts at a whole UTF-8 character, stops at 8 MiB and opens at the start for a later result", async () => {
  const { files } = await start({ "huge.txt": { text: "x" } });
  const size = 200 * mib;
  files.read.mockImplementation(async (_session, _path, start) => {
    const text =
      start === 0
        ? "x\n".repeat(32) + "a".repeat(mib - 65)
        : start === 8 * mib - 1
          ? "😀\nneedle"
          : "a".repeat(mib);
    return ok(page(text, { start, next: start + text.length, size }));
  });
  files.search.mockResolvedValueOnce(
    ok({ files: [{ path: "huge.txt", lines: [hit(34)], more: 0 }], complete: true, skipped: 0 }),
  );
  type("needle");
  await enter();
  await click(within(screen.getByRole("list", { name: "Search results" })).getByRole("button"));
  expect(files.read.mock.calls.at(-1)?.[2]).toBe(8 * mib - 1);
  expect(screen.getByText(/The rest of this file is not shown/).textContent).toContain("200 MB");
  expect(screen.getByText("This line is beyond what can be shown here.")).toBeTruthy();
  expect(code().parentElement!.scrollTop).toBe(0);
  await scroll(600);
  expect(line(33)?.textContent?.length).toBe(8 * mib - 65);
  expect(line(33)?.textContent?.endsWith("a")).toBe(true);
  expect(line(34)).toBeNull();
}, 15000);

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
