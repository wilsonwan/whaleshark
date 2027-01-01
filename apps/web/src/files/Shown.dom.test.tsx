import { copySelection } from "../test/copy-selection";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { maxFilePageBytes, maxReadSvgBytes } from "@whaleshark/protocol";
import { failed, ok, type Outcome } from "../sessions";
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
  type,
  viewer,
} from "../test/files";
import { connectedState } from "../test/server";
import { cleanPage, closedFrame } from "./closed-page";
import { openFile } from "./context";
import type { FilesReadResult } from "./source";

test("a choice follows the format, a search or line link only changes this visit", async () => {
  await start({
    "a.md": { text: "# Flowers\nLilies" },
    "b.MARKDOWN": { text: "# Tools" },
    "c.tsv": { text: "A\tB\n1\t2" },
  });
  await click(item(/^a\.md/));
  expect(within(viewer("a.md")).getByRole("heading").textContent).toBe("Flowers");
  await click(screen.getByText("Raw"));
  await click(item(/^c\.tsv/));
  expect(screen.getAllByRole("columnheader")).toHaveLength(2);
  expect(screen.getByRole("table").querySelector("thead")?.classList.contains("sticky")).toBe(true);
  await click(item(/^b\.MARKDOWN/));
  expect(viewer("b.MARKDOWN").querySelector("code")?.textContent).toBe("# Tools");
  await click(screen.getByText("Shown"));
  act(() => openFile("b.MARKDOWN", 1));
  expect(viewer("b.MARKDOWN").querySelector('[aria-current="location"]')?.textContent).toBe(
    "# Tools",
  );
  await click(item(/^a\.md/));
  expect(viewer("a.md").querySelector("h1")).toBeTruthy();
  type("Lilies");
  await enter();
  await click(within(screen.getByRole("list", { name: "Search results" })).getByRole("button"));
  expect(viewer("a.md").querySelector("mark")?.textContent).toBe("Lilies");
});

test.each([
  ["notes.txt", "Lilies", "[data-line]"],
  ["notes.md", "Pick **Lilies** here", "p strong"],
  ["plants.csv", "Plant,Count\nLilies,3", "td"],
  ["plants.tsv", "Lilies\tCount", "th"],
])("Ctrl+Shift+F picks up selected words in %s", async (name, text, selector) => {
  await start({ [name]: { text } });
  await click(item(/^notes|^plants/));
  document.getSelection()!.selectAllChildren(viewer(name).querySelector(selector)!);
  await shortcut("f");
  expect(document.activeElement).toBe(field());
  expect(field().value).toBe("Lilies");
});

test("Ctrl+Shift+F skips a selection across table cells", async () => {
  await start({ "plants.csv": { text: "Name,Count\nLilies,3" } });
  await click(item(/^plants/));
  document.getSelection()!.selectAllChildren(viewer("plants.csv").querySelector("tbody tr")!);
  await shortcut("f");
  expect(field().value).toBe("");
});

test("reloading a linked Markdown line keeps Raw for this visit", async () => {
  const data = { "notes.md": { text: "# Notes\nOld" }, "other.md": { text: "# Other" } };
  await start(data);
  await click(item(/^notes/));
  expect(viewer("notes.md").querySelector("h1")).toBeTruthy();
  act(() => openFile("notes.md", 2));
  data["notes.md"].text = "# Notes\nNew";
  await focusWindow();
  await click(screen.getByRole("button", { name: "Reload" }));
  const file = viewer("notes.md");
  expect(within(file).getByRole("button", { name: "Raw", pressed: true })).toBeTruthy();
  expect(file.querySelector('[data-line="2"]')?.textContent).toBe("New");
  await click(item(/^other/));
  expect(viewer("other.md").querySelector("h1")).toBeTruthy();
});

test("CSV and TSV keep separate choices", async () => {
  await start({ "a.csv": { text: "A,B" }, "b.tsv": { text: "A\tB" } });
  await click(item(/^a\.csv/));
  await click(screen.getByText("Raw"));
  await click(item(/^b\.tsv/));
  expect(screen.getByRole("table")).toBeTruthy();
  await click(item(/^a\.csv/));
  expect(viewer("a.csv").querySelector("code")?.textContent).toBe("A,B");
  await click(screen.getByText("Shown"));
});

test("a quoted cell across pages and a limit notice", async () => {
  const { files } = await start({ "data.csv": { text: "a" } });
  files.read
    .mockResolvedValueOnce(ok(page('a,b\n"x', { next: 6, size: 250 })))
    .mockResolvedValueOnce(ok(page(',y",' + ",".repeat(100), { start: 6, size: 250 })));
  await click(item(/^data/));
  expect(screen.getByText("x,y")).toBeTruthy();
  expect(screen.getByText(/More rows or columns/)).toBeTruthy();
});

test("an SVG goes through the picture reader and its raw text stays text", async () => {
  const { source } = await start({ "map.svg": { text: "<svg/>" } });
  const url = "data:image/svg+xml;base64," + btoa("<svg/>");
  vi.spyOn(source, "readPicture").mockResolvedValue(ok(url));
  await click(item(/^map/));
  expect(viewer("map.svg").querySelector("img")?.src).toBe(url);
  await click(screen.getByText("Raw"));
  expect(viewer("map.svg").querySelector("code")?.textContent).toBe("<svg/>");
  expect(viewer("map.svg").querySelector("code svg,img,iframe")).toBeNull();
  await click(screen.getByText("Shown"));
});

test("an older server keeps the lines", async () => {
  const { source } = await start({
    "first.md": { text: "# First" },
    "note.md": { text: "# Hello" },
  });
  await click(item(/^first/));
  expect(screen.getByText("Shown")).toBeTruthy();
  vi.spyOn(source, "getConnection").mockReturnValue({
    source: "server",
    state: connectedState(1),
    machine: "sample",
    live: true,
    tooOld: false,
  });
  await click(item(/^note/));
  expect(screen.queryByText("Shown")).toBeNull();
  expect(viewer("note.md").querySelector("code")?.textContent).toBe("# Hello");
});

test("Markdown is shown through the last page", async () => {
  const text = "# First\n\n" + "a".repeat(maxFilePageBytes) + "\n\n# Last";
  const { files } = await start({ "long.md": { text } });
  await click(item(/^long/));
  expect(screen.getByText("Shown")).toBeTruthy();
  expect(files.read).toHaveBeenCalledTimes(2);
  expect(Array.from(viewer("long.md").querySelectorAll("h1"), (h) => h.textContent)).toEqual([
    "First",
    "Last",
  ]);
});

test("formulas in Markdown are drawn in Shown and stay as written in Raw", async () => {
  await start({ "notes.md": { text: "Area $x^2$\n\n$$y$$" } });
  await click(item(/^notes/));
  const view = viewer("notes.md");
  await waitFor(() => expect(view.querySelectorAll(".katex")).toHaveLength(2));
  await click(screen.getByText("Raw"));
  expect(view.querySelector("code")?.textContent).toContain("Area $x^2$");
});

test("empty, binary, plain and oversized files keep their original views", async () => {
  const { files } = await start({
    "data.csv": { text: "a,b" },
    "empty.csv": { text: "" },
    "nothing.html": { text: "" },
    "binary.tsv": { hidden: "binary", size: 100 },
    "other.html": { hidden: "binary", size: 100 },
    "note.txt": { text: "# Hello" },
    "large.md": { text: "Hello" },
    "large.svg": { text: "<svg/>" },
    "large.html": { text: "<p>Hello" },
    "whole.html": { text: "<p>Hello" },
  });
  await click(item(/^data/));
  expect(screen.getByText("Shown")).toBeTruthy();
  for (const name of [/^empty/, /^nothing/, /^binary/, /^other/, /^note/]) {
    await click(item(name));
    expect(screen.queryByText("Shown")).toBeNull();
  }
  for (const [name, limit] of [
    ["large.md", 8 * 1024 * 1024],
    ["large.svg", maxReadSvgBytes],
    ["large.html", 4 * 1024 * 1024],
  ] as const) {
    files.read.mockResolvedValueOnce(ok(page("text", { size: limit + 1 })));
    await click(item(new RegExp("^" + name)));
    expect(viewer(name).querySelector("code")?.textContent).toBe("text");
    expect(screen.queryByText("Shown")).toBeNull();
  }
  files.read.mockResolvedValueOnce(ok(page("<p>Hello", { size: 4 * 1024 * 1024 })));
  await click(item(/^whole/));
  expect(shownPage("whole.html")).toBeTruthy();
});

const shownPage = (path: string) =>
  within(viewer(path))
    .queryByRole("region", { name: `Page ${path}` })
    ?.querySelector("iframe");
const frameOf = (html: string) => closedFrame(cleanPage(html));

test("an HTML file opens as a page, and its choice is its own", async () => {
  await start({
    "one.html": { text: "<h1>One</h1>" },
    "two.HTM": { text: "<h1>Two</h1>" },
    "notes.md": { text: "# Notes" },
  });
  await click(item(/^one/));
  const frame = shownPage("one.html")!;
  expect(frame.getAttribute("sandbox")).toBe("");
  expect(frame.getAttribute("srcdoc")).toBe(frameOf("<h1>One</h1>"));
  expect(frame.closest("section")!.contains(document.activeElement)).toBe(false);
  expect(viewer("one.html").querySelector("code")).toBeNull();
  await click(screen.getByText("Raw"));
  expect(shownPage("one.html")).toBeUndefined();
  expect(viewer("one.html").querySelector("code")?.textContent).toBe("<h1>One</h1>");
  await click(item(/^two/));
  expect(viewer("two.HTM").querySelector("code")?.textContent).toBe("<h1>Two</h1>");
  await click(item(/^notes/));
  expect(viewer("notes.md").querySelector("h1")).toBeTruthy();
  await click(item(/^two/));
  await click(screen.getByText("Shown"));
  expect(shownPage("two.HTM")).toBeTruthy();
  await act(async () => openFile("one.html", 1));
  expect(viewer("one.html").querySelector('[aria-current="location"]')).toBeTruthy();
  await click(item(/^two/));
  type("One");
  await enter();
  await click(within(screen.getByRole("list", { name: "Search results" })).getByRole("button"));
  expect(viewer("one.html").querySelector("mark")?.textContent).toBe("One");
  type("");
  await click(item(/^two/));
  await click(item(/^one/));
  expect(shownPage("one.html")).toBeTruthy();
});

test("a page says that something is left out only when it is", async () => {
  await start({
    "live.html": { text: "<script>draw()</script>" },
    "plain.html": { text: "<p>Words" },
  });
  const said = () => screen.queryByText("Scripts and linked files are left out.");
  await click(item(/^live/));
  expect(said()).toBeTruthy();
  await click(screen.getByText("Raw"));
  expect(said()).toBeNull();
  await click(screen.getByText("Shown"));
  await click(item(/^plain/));
  expect(shownPage("plain.html")).toBeTruthy();
  expect(said()).toBeNull();
});

test("a page of two parts is drawn once, when it is whole", async () => {
  const { files } = await start({ "long.html": { text: "a" } });
  const rest = deferred<Outcome<FilesReadResult>>();
  files.read
    .mockResolvedValueOnce(ok(page("<p>One", { next: 6, size: 12 })))
    .mockReturnValueOnce(rest.promise)
    .mockResolvedValueOnce(ok(page("", { content: { kind: "unchanged" } })));
  await click(item(/^long/));
  const view = viewer("long.html");
  expect(shownPage("long.html")).toBeUndefined();
  expect(view.querySelector("code")).toBeNull();
  expect(within(view).getByLabelText("Loading")).toBeTruthy();
  await act(async () => rest.resolve(ok(page("<p>Two", { start: 6, size: 12 }))));
  const frame = shownPage("long.html");
  expect(frame?.getAttribute("srcdoc")).toBe(frameOf("<p>One<p>Two"));
  await focusWindow();
  expect(shownPage("long.html")).toBe(frame);
});

test("a page that changed is drawn again by itself, and its source asks", async () => {
  const data = { "report.html": { text: "<p>Old" } };
  const { files } = await start(data);
  await click(item(/^report/));
  const next = deferred<Outcome<FilesReadResult>>();
  files.read
    .mockResolvedValueOnce(ok(page("<p>New", { version: "two" })))
    .mockReturnValueOnce(next.promise);
  await focusWindow();
  const view = viewer("report.html");
  expect(within(view).queryByText(/changed on disk/)).toBeNull();
  expect(within(view).getByLabelText("Loading")).toBeTruthy();
  expect(shownPage("report.html")).toBeUndefined();
  expect(view.querySelector("code")).toBeNull();
  expect(within(view).getByRole("button", { name: "Shown", pressed: true })).toBeTruthy();
  await act(async () => next.resolve(ok(page("<p>New", { version: "two" }))));
  expect(shownPage("report.html")?.getAttribute("srcdoc")).toBe(frameOf("<p>New"));
  await click(screen.getByText("Raw"));
  data["report.html"].text = "<p>Newest";
  await focusWindow();
  expect(within(view).getByText(/changed on disk/)).toBeTruthy();
  expect(view.querySelector("code")?.textContent).toBe("<p>New");
  await click(screen.getByText("Shown"));
  expect(shownPage("report.html")?.getAttribute("srcdoc")).toBe(frameOf("<p>Newest"));
  files.read.mockResolvedValueOnce(failed("Gone", "not_found"));
  await focusWindow();
  expect(within(view).getByText(/no longer exists/)).toBeTruthy();
});

const copyContents = () =>
  screen.queryByRole<HTMLButtonElement>("button", { name: "Copy contents" });

test("the contents are copied as they are, shown or raw", async () => {
  const text = "\uFEFF<p>One</p>\r\n<!-- two -->\n\n";
  const { user } = await start({ "one.html": { text }, "a.csv": { text: "a,b\n" } });
  await click(item(/^one/));
  await user.click(copyContents()!);
  expect(await navigator.clipboard.readText()).toBe(text.slice(1));
  expect(within(viewer("one.html")).getByText("Copied contents")).toBeTruthy();
  await waitFor(() => expect(copyContents()).toBeTruthy(), { timeout: 5000 });
  await navigator.clipboard.writeText("");
  await click(screen.getByText("Raw"));
  await user.click(copyContents()!);
  expect(await navigator.clipboard.readText()).toBe(text.slice(1));
  await click(screen.getByText("Shown"));
  await click(item(/^a\.csv/));
  await user.click(copyContents()!);
  expect(await navigator.clipboard.readText()).toBe("a,b\n");
});

test("the contents of a file that is not here yet are read first", async () => {
  const { files } = await start({ "long.txt": { text: "a\n".repeat(100) }, b: { text: "b" } });
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const first = ok(page("a\n".repeat(100), { next: 200, size: 204 }));
  const last = ok(page("end\n", { start: 200, size: 204 }));
  const open = async (rest: Promise<Outcome<FilesReadResult>>) => {
    await click(item(/^b/));
    files.read.mockResolvedValueOnce(first).mockReturnValueOnce(rest);
    await click(item(/^long/));
    await click(copyContents()!);
    expect(copyContents()!.getAttribute("aria-busy")).toBe("true");
  };
  let rest = deferred<Outcome<FilesReadResult>>();
  await open(rest.promise);
  expect(write).not.toHaveBeenCalled();
  await act(async () => rest.resolve(last));
  expect(write.mock.calls).toEqual([["a\n".repeat(100) + "end\n"]]);
  rest = deferred();
  await open(rest.promise);
  await click(item(/^b/));
  await act(async () => rest.resolve(last));
  rest = deferred();
  await open(rest.promise);
  await act(async () => rest.resolve(failed("Gone", "not_found")));
  expect(screen.getByText("Could not copy contents.")).toBeTruthy();
  expect(write).toHaveBeenCalledTimes(1);
});

test("contents that cannot be copied say so", async () => {
  const { files } = await start({
    "a.txt": { text: "a" },
    "big.txt": { text: "big" },
    "empty.txt": { text: "" },
    "photo.png": { hidden: "binary", size: 100 },
  });
  const write = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("No"));
  await click(item(/^a\.txt/));
  await click(copyContents()!);
  expect(screen.getByText("Could not copy contents.")).toBeTruthy();
  for (const name of [/^empty/, /^photo/]) {
    await click(item(name));
    expect(copyContents()).toBeNull();
  }
  files.read.mockResolvedValueOnce(ok(page("big", { size: 8 * 1024 * 1024 + 1 })));
  await click(item(/^big/));
  expect(copyContents()!.getAttribute("aria-disabled")).toBe("true");
  await click(copyContents()!);
  expect(write).toHaveBeenCalledTimes(1);
  act(() => copyContents()!.focus());
  fireEvent.focus(copyContents()!);
  expect(await screen.findByText("This file is too large to copy")).toBeTruthy();
});

test.each(["csv", "tsv"])(
  "copying through shown %s cells keeps columns, lines, quotes and only selected headers",
  async (extension) => {
    const text = ["A|B|C", '1|"two\n""lines"""|', '4|"a\tb"|6']
      .join("\n")
      .replaceAll("|", extension === "csv" ? "," : "\t");
    await start({ ["data." + extension]: { text } });
    await click(item(/^data\./));
    const [head, first, last] = screen.getByRole<HTMLTableElement>("table").rows;
    expect(copySelection(first!.cells[1]!, last!.cells[1]!)).toHaveBeenCalledWith(
      "text/plain",
      '\t"two\n""lines"""\t\n4\t"a\tb"',
    );
    expect(copySelection(head!.cells[0]!, first!.cells[0]!)).toHaveBeenCalledWith(
      "text/plain",
      "A\tB\tC\n1",
    );
    expect(copySelection(first!.cells[1]!)).not.toHaveBeenCalled();
    expect(copySelection(screen.getByText("Shown"))).not.toHaveBeenCalled();
  },
);
