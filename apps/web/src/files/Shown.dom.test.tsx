import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { maxFilePageBytes, maxReadSvgBytes } from "@whaleshark/protocol";
import { ok } from "../sessions";
import {
  click,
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
import { openFile } from "./context";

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
    "binary.tsv": { hidden: "binary", size: 100 },
    "note.txt": { text: "# Hello" },
    "large.md": { text: "Hello" },
    "large.svg": { text: "<svg/>" },
  });
  await click(item(/^data/));
  expect(screen.getByText("Shown")).toBeTruthy();
  for (const name of [/^empty/, /^binary/, /^note/]) {
    await click(item(name));
    expect(screen.queryByText("Shown")).toBeNull();
  }
  for (const [name, limit] of [
    ["large.md", 8 * 1024 * 1024],
    ["large.svg", maxReadSvgBytes],
  ] as const) {
    files.read.mockResolvedValueOnce(ok(page("text", { size: limit + 1 })));
    await click(item(new RegExp("^" + name)));
    expect(viewer(name).querySelector("code")?.textContent).toBe("text");
    expect(screen.queryByText("Shown")).toBeNull();
  }
});
