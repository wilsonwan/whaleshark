import { answerNamesFile } from "@whaleshark/protocol/answer-markdown";
import { clipboardItems } from "../test/clipboard";
import userEvent from "@testing-library/user-event";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { TooltipProvider } from "../ui/Tooltip";
import { copiedFor } from "../ui/CopyButton";
import { CodeBlock } from "./CodeBlock";
import { highlight } from "./highlight";
import { Markdown } from "./Markdown";
import { restoreRealTimers } from "../test/timers";

afterEach(() => {
  restoreRealTimers();
  Reflect.deleteProperty(navigator, "clipboard");
});

function draw(element: React.ReactElement) {
  return render(<TooltipProvider>{element}</TooltipProvider>);
}

function markdown(text: string, options: { breaks?: boolean } = {}) {
  return draw(<Markdown text={text} breaks={options.breaks} />).container;
}

const coloured = (root: ParentNode) => root.querySelector("pre[data-highlighted]");

const highlighted = (root: ParentNode) =>
  vi.waitFor(
    () => {
      if (!coloured(root)) throw new Error("Not highlighted yet");
    },
    { timeout: 10_000 },
  );

describe("Markdown", () => {
  test("paragraphs, inline styles, headings, lists, quotes, breaks and code blocks", () => {
    const inline = markdown("One *em* **strong** ~~gone~~ `code`  \nnext line\n\nTwo");
    const paragraphs = inline.querySelectorAll("p");
    expect(paragraphs).toHaveLength(2);
    expect(inline.querySelector("em")?.textContent).toBe("em");
    expect(inline.querySelector("strong")?.textContent).toBe("strong");
    expect(inline.querySelector("del")?.textContent).toBe("gone");
    expect(inline.querySelector("code")?.textContent).toBe("code");
    expect(paragraphs[0]!.querySelector("br")).not.toBeNull();
    expect(paragraphs[1]!.textContent).toBe("Two");

    const headings = markdown("# One\n## Two\n### Three\n#### Four\n##### Five\n###### Six");
    for (const [level, name] of ["One", "Two", "Three", "Four", "Five", "Six"].entries()) {
      expect(within(headings).getByRole("heading", { level: level + 1, name })).toBeTruthy();
    }

    const lists = markdown("3. a\n4. b\n   - c\n     - d");
    const ordered = lists.querySelector("ol")!;
    expect(ordered.getAttribute("start")).toBe("3");
    expect(ordered.querySelectorAll(":scope > li")).toHaveLength(2);
    expect(lists.querySelectorAll("ol ul ul li")).toHaveLength(1);

    expect(markdown("> quoted\n> text").querySelector("blockquote p")?.textContent).toBe(
      "quoted\ntext",
    );
    expect(markdown("a\n\n---\n\nb").querySelector("hr")).not.toBeNull();
    expect(
      [...markdown("```\nfenced\n```\n\n    indented").querySelectorAll("pre")].map(
        (pre) => pre.textContent,
      ),
    ).toEqual(["fenced", "indented"]);

    expect(markdown("a\nb").querySelector("br")).toBeNull();
    expect(markdown("a\nb", { breaks: true }).querySelector("br")).not.toBeNull();
  });

  test("a task list's boxes are checked or not, and read only", () => {
    markdown("- [x] Done thing\n- [ ] Open thing\n- [] not a task");
    const done = screen.getByRole("checkbox", { name: "Done thing" });
    const open = screen.getByRole("checkbox", { name: "Open thing" });
    expect(done.getAttribute("aria-checked")).toBe("true");
    expect(open.getAttribute("aria-checked")).toBe("false");
    for (const box of [done, open]) expect(box.getAttribute("aria-readonly")).toBe("true");
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(screen.getByText("[] not a task")).toBeTruthy();
    expect(screen.queryByText(/\[x\]/)).toBeNull();
  });

  test("copies just the table as source and spreadsheet cells", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { items, write } = clipboardItems();
    const source = "| Name | Total |\n| --- | ---: |\n| **A & B** | 3 |";
    markdown("Intro\n\n" + source + "\n\nEnd");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy table" })));
    expect(write).toHaveBeenCalledOnce();
    expect(await (await items[0]!["text/plain"]!).text()).toBe(source);
    const html = await (await items[0]!["text/html"]!).text();
    expect(html).toContain("<th>Name</th><th>Total</th>");
    expect(html).toContain("<td>A &amp; B</td><td>3</td>");
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Copied table");
    await act(() => vi.advanceTimersByTimeAsync(1999));
    expect(status.textContent).toBe("Copied table");
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(status.textContent).toBe("");
  });

  test("a text-only clipboard still gets Markdown", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const source = "A | B\n--- | ---\n1 | 2";
    markdown(source);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy table" })));
    expect(writeText).toHaveBeenCalledWith(source);
  });

  test("tables, with a header row", () => {
    markdown("| a | b |\n| :- | -: |\n| 1 | **2** |");
    const table = screen.getByRole("table");
    const headers = within(table).getAllByRole("columnheader");
    expect(headers.map((cell) => cell.textContent)).toEqual(["a", "b"]);
    const cells = within(table).getAllByRole("cell");
    expect(cells.map((cell) => cell.textContent)).toEqual(["1", "2"]);
    expect(cells[1]!.querySelector("strong")).not.toBeNull();
  });

  test("web links open in a new tab with no opener or referrer, and anything else is text", () => {
    const linked = markdown(
      "[spec](https://example.com/spec) <https://example.com/auto> www.example.com a@b.co",
    );
    const links = within(linked).getAllByRole("link");
    expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["spec", "https://example.com/spec"],
      ["https://example.com/auto", "https://example.com/auto"],
      ["www.example.com", "http://www.example.com"],
      ["a@b.co", "mailto:a@b.co"],
    ]);
    for (const link of links) {
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
      expect(link.getAttribute("referrerpolicy")).toBe("no-referrer");
      expect(link.getAttribute("title")).toBe(link.getAttribute("href"));
    }

    expect(within(markdown("see example.com")).queryByRole("link")).toBeNull();
    const unsafe = markdown(
      "[run](javascript:alert(1)) [docs](docs/a.md) [data](data:text/html,x)",
    );
    expect(within(unsafe).queryByRole("link")).toBeNull();
    expect(unsafe.textContent).toBe("run docs data");

    const thread = markdown(String.raw`Look at [Blue \[big\]](thread:766izfh9qBxFkaLASMFc1w).`);
    expect(within(thread).queryByRole("link")).toBeNull();
    expect(within(thread).queryByRole("button")).toBeNull();
    expect(thread.textContent).toBe("Look at Blue [big].");

    const images = markdown(
      "![A chart](https://example.com/c.png) ![](https://example.com/d.png) ![local](a.png)",
    );
    expect(images.querySelector("img")).toBeNull();
    expect(
      within(images)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["A chart", "https://example.com/d.png"]);
    expect(images.textContent).toContain("local");
  });

  test("raw HTML is shown as text and adds no element", () => {
    const root = markdown(
      '<script>alert(1)</script> <img src=x onerror="alert(1)"> <b>bold</b>\n\n<div>\nblock\n</div>',
    );
    expect(root.querySelector("script, img, b")).toBeNull();
    expect([...root.querySelectorAll("*")].map((element) => element.tagName)).toEqual([
      "DIV",
      "P",
      "P",
    ]);
    expect(root.textContent).toContain("<script>alert(1)</script>");
    expect(root.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(root.textContent).toContain("<div>");
  });
});

describe("code blocks", () => {
  test("name their language once highlighted, by alias or odd case too, Text with none, and an unknown one as given without colours", async () => {
    const { container } = draw(
      <>
        <CodeBlock lang="TS" text="let x = 1;" highlightable />
        <CodeBlock lang="sh" text="echo hi" highlightable />
        <CodeBlock lang={null} text="plain" highlightable />
        <CodeBlock lang="zorblang" text="frob the widgets" highlightable />
      </>,
    );
    await vi.waitFor(
      () => expect(container.querySelectorAll("pre[data-highlighted]")).toHaveLength(2),
      { timeout: 10_000 },
    );
    expect(container.querySelector(".text-syn-kw")?.textContent).toBe("let");
    expect(screen.getByText("TypeScript")).toBeTruthy();
    expect(screen.getByText("Shell")).toBeTruthy();
    expect(screen.getByText("Text")).toBeTruthy();
    expect(screen.getByText("zorblang")).toBeTruthy();
    const unknown = screen.getByText("frob the widgets").closest("pre")!;
    expect(unknown.hasAttribute("data-highlighted")).toBe(false);
    expect(unknown.querySelector("span")).toBeNull();
  });

  test("gain colours by class once highlighted, with the same text and no style attribute", async () => {
    const { container } = draw(
      <CodeBlock lang="ts" text={'const greeting = "hi"; // say it\n'} highlightable />,
    );
    const pre = container.querySelector("pre")!;
    expect(coloured(container)).toBeNull();
    expect(pre.textContent).toBe('const greeting = "hi"; // say it');
    await highlighted(container);
    expect(pre.textContent).toBe('const greeting = "hi"; // say it');
    expect(pre.querySelector(".text-syn-kw")?.textContent).toBe("const");
    expect(pre.querySelector(".text-syn-str")?.textContent).toContain("hi");
    expect(pre.querySelector(".text-syn-comment")?.textContent).toContain("say it");
    expect(container.querySelector("[style]")).toBeNull();
  });

  test("the same block drawn again is coloured at once", async () => {
    const text = "fn main() {}";
    const first = draw(<CodeBlock lang="rust" text={text} highlightable />);
    await highlighted(first.container);
    first.unmount();
    const again = draw(<CodeBlock lang="rust" text={text} highlightable />);
    expect(coloured(again.container)).not.toBeNull();
  });

  test("an unclosed fence stays without colours while streaming, and gains them once closed or stopped", async () => {
    const open = "Here:\n\n```ts\nconst streamed = 1;\n";
    const closing = draw(<Markdown text={open} streaming />);
    await act(() => highlight("ts", "const streamed = 1;"));
    expect(coloured(closing.container)).toBeNull();
    closing.rerender(
      <TooltipProvider>
        <Markdown text={`${open}\`\`\`\n`} streaming />
      </TooltipProvider>,
    );
    await highlighted(closing.container);

    const unclosed = "```ts\nconst stopped = 2;\n";
    const stopping = draw(<Markdown text={unclosed} streaming />);
    await act(() => highlight("ts", "const stopped = 2;"));
    expect(coloured(stopping.container)).toBeNull();
    stopping.rerender(
      <TooltipProvider>
        <Markdown text={unclosed} />
      </TooltipProvider>,
    );
    await highlighted(stopping.container);
  });

  test('"Copy code" copies the text, and shows "Copied" for 2 seconds', async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    draw(<CodeBlock lang={null} text={"line one\nline two\n"} highlightable />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy code" })));
    expect(writeText).toHaveBeenCalledExactlyOnceWith("line one\nline two");
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(copiedFor - 1));
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByRole("button", { name: "Copy code" })).toBeTruthy();
  });

  test('a clipboard that refuses, at once or later, or is missing, does not throw or show "Copied"', async () => {
    const refusedLater = vi.fn(() => Promise.reject(new Error("Not allowed")));
    const refusedAtOnce = () => {
      throw new Error("Not allowed");
    };
    for (const clipboard of [
      { writeText: refusedLater },
      { writeText: refusedAtOnce },
      undefined,
    ]) {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
      const { unmount } = draw(<CodeBlock lang={null} text="secret" highlightable />);
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy code" })));
      expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
      expect(screen.getByRole("button", { name: "Copy code" })).toBeTruthy();
      unmount();
    }
    expect(refusedLater).toHaveBeenCalledOnce();
  });
});

test("only the words that arrive while a text is written appear softly", () => {
  const long = "Words that were there. ".repeat(6).trim();
  const soft = () =>
    [...document.querySelectorAll(".arriving-text")].map((words) => words.textContent);
  const { rerender, container } = render(<Markdown text={long} streaming />);
  expect(soft()).toEqual([]);
  rerender(<Markdown text={`${long} And`} streaming />);
  rerender(<Markdown text={`${long} And more\n\nNew`} streaming />);
  expect(soft()).toEqual([" And", " more", "New"]);
  expect(container.querySelector("p")!.textContent).toBe(`${long} And more`);
  rerender(<Markdown text={`${long} And more\n\nNew`} />);
  expect(soft()).toEqual([]);
});

test("Escape returns from the keyboard menu to the table control", async () => {
  const user = userEvent.setup();
  markdown("A | B\n--- | ---\n1 | 2");
  const trigger = screen.getByRole("button", { name: "Copy table as" });
  trigger.focus();
  await user.keyboard("{Enter}");
  await screen.findByRole("menuitem", { name: "Markdown" });
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

async function choose(name: string) {
  fireEvent.click(screen.getByRole("button", { name: "Copy table as" }));
  const option = await screen.findByRole("menuitem", { name });
  await act(async () => fireEvent.click(option));
}

test("table choices use parsed cells, keeping TeX, empty cells, line breaks and escaped text", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const source = 'A | B | C\n--- | --- | ---\n**a,"b"** | | $x^2$\n&lt;&amp; | hi&#10;bye | end';
  draw(<Markdown formulas text={"Before\n\n" + source + "\n\nAfter"} />);
  await choose("Markdown");
  expect(writeText).toHaveBeenLastCalledWith(source);
  await choose("CSV");
  expect(writeText).toHaveBeenLastCalledWith('A,B,C\n"a,""b""",,$x^2$\n<&,"hi\nbye",end');
  await choose("HTML");
  expect(writeText.mock.calls.at(-1)![0]).toContain(
    '<td>a,"b"</td><td></td><td>$x^2$</td></tr><tr><td>&lt;&amp;</td><td>hi\nbye</td>',
  );
  await choose("Plain columns");
  expect(writeText).toHaveBeenLastCalledWith(
    'A      B    C\na,"b"       $x^2$\n<&     hi   end\n       bye',
  );
  await choose("Picture");
  expect(screen.getByRole("status").textContent).toMatch(/unavailable/);
  writeText.mockRejectedValueOnce(new Error("Denied"));
  await choose("Markdown");
  expect(screen.getByRole("status").textContent).toMatch(/Could not copy/);
  await choose("CSV");
  expect(screen.getByRole("status").textContent).toBe("Copied table");
});

test("a PNG draws the entire table independent of the visible width", async () => {
  const { items } = clipboardItems();
  const fillText = vi.fn<(text: string, x: number, y: number) => void>();
  const context = {
    fillStyle: "",
    strokeStyle: "",
    fillText,
    fillRect: vi.fn((): string => context.fillStyle),
    strokeRect: vi.fn(),
    measureText: () => ({ width: 800 }),
  };
  const canvas = HTMLCanvasElement.prototype;
  const get = vi
    .spyOn(canvas, "getContext")
    .mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const blob = vi
    .spyOn(canvas, "toBlob")
    .mockImplementation((callback, type) => callback(new Blob(["image"], { type })));
  const computed = window.getComputedStyle;
  const colours = vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    if (!(element instanceof HTMLCanvasElement)) return computed(element, pseudo);
    expect(element.isConnected).toBe(true);
    expect(element.style.colorScheme).toBe("light");
    const style = document.createElement("span").style;
    style.backgroundColor = "ivory";
    style.borderTopColor = "silver";
    style.color = "navy";
    return style;
  });
  try {
    markdown("First | Last\n--- | ---\nLeft | Right");
    await choose("Picture");
    expect((await items[0]!["image/png"]!).type).toBe("image/png");
    expect(context.fillRect).toHaveReturnedWith("ivory");
    expect(context.strokeStyle).toBe("silver");
    expect(context.fillStyle).toBe("navy");
    expect(document.querySelector("canvas")).toBeNull();
    expect(fillText.mock.calls.map((call) => call[0])).toEqual(["First", "Last", "Left", "Right"]);
    expect(fillText.mock.calls[3]![1]).toBeGreaterThan(800);
    blob.mockImplementationOnce((callback) => callback(null));
    await choose("Picture");
    expect(screen.getByRole("status").textContent).toBe("Could not copy table");
  } finally {
    colours.mockRestore();
    get.mockRestore();
    blob.mockRestore();
  }
});

test("a sent lock leaves the rest of the message formatted", () => {
  const { container } = render(<Markdown secretMarks text="**Use** 🔒TOKEN and 🔒$SECOND" />);
  expect(container.querySelector("strong")?.textContent).toBe("Use");
  expect(container.querySelectorAll("svg.text-green-600")).toHaveLength(2);
  expect(screen.getByText("🔒TOKEN").tagName).toBe("SPAN");
  expect(screen.getByText("🔒$SECOND").tagName).toBe("SPAN");
});

test.each([
  ["/home/me/app/[id]/page.tsx", "/home/me/app/[id]/page.tsx"],
  ["See /tmp/q&a.md", "/tmp/q&a.md"],
  ["/srv/notes/2026,report.md", "/srv/notes/2026,report.md"],
  ["/tmp/release+notes.md", "/tmp/release+notes.md"],
  ["/tmp/foo=bar.sh", "/tmp/foo=bar.sh"],
  ["/tmp/a%20b.md", "/tmp/a%20b.md"],
  ["/tmp/foo+bar.txt", "/tmp/foo+bar.txt"],
  ["See /tmp/q&a.md#L12.", "/tmp/q&a.md"],
  ["[/tmp/a.md]", "/tmp/a.md"],
  ["_/tmp/a.md_", "/tmp/a.md"],
  ["__/tmp/a.md__", "/tmp/a.md"],
  ["~~/tmp/a.md~~", "/tmp/a.md"],
  ["/tmp/my\\_report.md", "/tmp/my_report.md"],
  ["[r](/tmp/my\\_report.md#L12)", "/tmp/my_report.md"],
  ["[r](/tmp/a&amp;b.md)", "/tmp/a&b.md"],
  ["<file:///tmp/a.md>", "/tmp/a.md"],
  ["![r](/tmp/a.mp4)", "/tmp/a.mp4"],
  ["One ` then /tmp/a.md", "/tmp/a.md"],
])("the server accepts exactly the file rendered for %s", (text, path) => {
  const { container } = draw(
    <Markdown
      formulas
      text={text}
      FileLink={({ file, preview }) => (preview ? null : <button>{file.name}</button>)}
    />,
  );
  const links = within(container)
    .getAllByRole("button")
    .map((link) => link.textContent);
  expect(links).toEqual([path]);
  expect(answerNamesFile(text, path)).toBe(true);
  expect(answerNamesFile(text, path + ".bak")).toBe(false);
});

test("the server ignores partial paths and link captions that look like files", () => {
  expect(answerNamesFile("See /tmp/q&a.md", "/tmp/q&")).toBe(false);
  expect(answerNamesFile("[/tmp/q&a.md](https://example.org)", "/tmp/q&a.md")).toBe(false);
});

test("only a recording inside the session folder gets a link and preview in a web caption", () => {
  const text = "[![one](/code/p1/take.wav) ![two](/code/p10/take.wav)](https://example.org/a)";
  const { container } = draw(
    <Markdown
      text={text}
      sessionFolder="/code/p1"
      FileLink={({ file, preview }) => (
        <button>{`${preview ? "Play" : "Open"} ${file.name}`}</button>
      )}
    />,
  );
  const buttons = within(container).getAllByRole("button");
  expect(within(container).getByRole("link").textContent).toBe("one two");
  expect(buttons.map((button) => button.textContent)).toEqual([
    "Open /code/p1/take.wav",
    "Play /code/p1/take.wav",
  ]);
  expect(answerNamesFile(text, "/code/p10/take.wav")).toBe(false);
});

test.each([
  "[/tmp/a.md](vscode://file/tmp/a.md)",
  "[`/tmp/a.md`](vscode://file/tmp/a.md:3)",
  "[/tmp/a.md](sandbox:/tmp/a.md)",
  "[/tmp/a.md](#x)",
  "[/tmp/a.md]()",
  "[/tmp/a.md](file://host/tmp/a.md)",
  "[**/tmp/a.md**][ref]\n\n[ref]: #x",
  "![/tmp/a.md](#x)",
  "[![/tmp/a.md](/tmp/clip.mp4)](#x)",
])("only the path outside the caption counts for %s", (caption) => {
  const text = `See /tmp/b.md and ${caption}`;
  const { container } = draw(
    <Markdown formulas text={text} FileLink={({ file }) => <button>{file.name}</button>} />,
  );
  expect(answerNamesFile(text, "/tmp/a.md")).toBe(false);
  expect(answerNamesFile(text, "/tmp/clip.mp4")).toBe(false);
  expect(answerNamesFile(text, "/tmp/b.md")).toBe(true);
  expect(container.textContent).toBe("See /tmp/b.md and /tmp/a.md");
  expect(within(container).getByRole("button").textContent).toBe("/tmp/b.md");
  expect(within(container).queryByRole("link")).toBeNull();
  if (caption.includes("`")) expect(container.querySelector("code")?.textContent).toBe("/tmp/a.md");
});
