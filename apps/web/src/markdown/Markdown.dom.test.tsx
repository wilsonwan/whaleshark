import { render, screen, within } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import { TooltipProvider } from "../ui/Tooltip";
import { Markdown } from "./Markdown";

function draw(text: string, options: { breaks?: boolean } = {}) {
  const { container } = render(
    <TooltipProvider>
      <Markdown text={text} breaks={options.breaks} />
    </TooltipProvider>,
  );
  return container;
}

describe("Markdown", () => {
  test("paragraphs, hard breaks, emphasis, strong, strikethrough and inline code", () => {
    const root = draw("One *em* **strong** ~~gone~~ `code`  \nnext line\n\nTwo");
    const paragraphs = root.querySelectorAll("p");
    expect(paragraphs).toHaveLength(2);
    expect(root.querySelector("em")?.textContent).toBe("em");
    expect(root.querySelector("strong")?.textContent).toBe("strong");
    expect(root.querySelector("del")?.textContent).toBe("gone");
    expect(root.querySelector("code")?.textContent).toBe("code");
    expect(paragraphs[0]!.querySelector("br")).not.toBeNull();
    expect(paragraphs[1]!.textContent).toBe("Two");
  });

  test("a line ending in a paragraph breaks the line only when asked", () => {
    expect(draw("a\nb").querySelector("br")).toBeNull();
    expect(draw("a\nb", { breaks: true }).querySelector("br")).not.toBeNull();
  });

  test("headings of every level", () => {
    draw("# One\n## Two\n### Three\n#### Four\n##### Five\n###### Six");
    for (const [level, name] of ["One", "Two", "Three", "Four", "Five", "Six"].entries()) {
      expect(screen.getByRole("heading", { level: level + 1, name })).toBeTruthy();
    }
  });

  test("ordered, unordered and nested lists", () => {
    const root = draw("3. a\n4. b\n   - c\n     - d");
    const ordered = root.querySelector("ol")!;
    expect(ordered.getAttribute("start")).toBe("3");
    expect(ordered.querySelectorAll(":scope > li")).toHaveLength(2);
    expect(root.querySelectorAll("ol ul ul li")).toHaveLength(1);
  });

  test("a task list's boxes are checked or not, and read only", () => {
    draw("- [x] Done thing\n- [ ] Open thing\n- [] not a task");
    const done = screen.getByRole("checkbox", { name: "Done thing" });
    const open = screen.getByRole("checkbox", { name: "Open thing" });
    expect(done.getAttribute("aria-checked")).toBe("true");
    expect(open.getAttribute("aria-checked")).toBe("false");
    for (const box of [done, open]) expect(box.getAttribute("aria-readonly")).toBe("true");
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(screen.getByText("[] not a task")).toBeTruthy();
    expect(screen.queryByText(/\[x\]/)).toBeNull();
  });

  test("block quotes", () => {
    const root = draw("> quoted\n> text");
    expect(root.querySelector("blockquote p")?.textContent).toBe("quoted\ntext");
  });

  test("tables, with a header row and their alignment, in a box that scrolls sideways", () => {
    const root = draw("| a | b |\n| :- | -: |\n| 1 | **2** |");
    const table = screen.getByRole("table");
    expect(table.parentElement?.className).toContain("overflow-x-auto");
    const headers = within(table).getAllByRole("columnheader");
    expect(headers.map((cell) => cell.textContent)).toEqual(["a", "b"]);
    expect(headers[1]!.className).toContain("text-right");
    const cells = within(table).getAllByRole("cell");
    expect(cells.map((cell) => cell.textContent)).toEqual(["1", "2"]);
    expect(cells[1]!.querySelector("strong")).not.toBeNull();
    expect(root.querySelector("thead")?.className).toContain("bg-surface");
  });

  test("thematic breaks", () => {
    expect(draw("a\n\n---\n\nb").querySelector("hr")).not.toBeNull();
  });

  test("fenced and indented code blocks", () => {
    const root = draw("```\nfenced\n```\n\n    indented");
    expect([...root.querySelectorAll("pre")].map((pre) => pre.textContent)).toEqual([
      "fenced",
      "indented",
    ]);
  });

  test("links and autolinks open in a new tab, with no opener and no referrer", () => {
    draw("[spec](https://example.com/spec) <https://example.com/auto> www.example.com a@b.co");
    const links = screen.getAllByRole("link");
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
  });

  test("a bare domain is not a link", () => {
    draw("see example.com");
    expect(screen.queryByRole("link")).toBeNull();
  });

  test("raw HTML is shown as text and adds no element", () => {
    const root = draw(
      '<script>alert(1)</script> <img src=x onerror="alert(1)"> <b>bold</b>\n\n<div>\nblock\n</div>',
    );
    expect(root.querySelector("script, img, b")).toBeNull();
    // The only element that is not a paragraph is the Markdown's own wrapper.
    expect([...root.querySelectorAll("*")].map((element) => element.tagName)).toEqual([
      "DIV",
      "P",
      "P",
    ]);
    expect(root.textContent).toContain("<script>alert(1)</script>");
    expect(root.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(root.textContent).toContain("<div>");
  });

  test("javascript: and relative links are plain text", () => {
    const root = draw("[run](javascript:alert(1)) [docs](docs/a.md) [data](data:text/html,x)");
    expect(screen.queryByRole("link")).toBeNull();
    expect(root.textContent).toBe("run docs data");
  });

  test("an image is a link with its alt text, or its address, and adds no img element", () => {
    const root = draw(
      "![A chart](https://example.com/c.png) ![](https://example.com/d.png) ![local](a.png)",
    );
    expect(root.querySelector("img")).toBeNull();
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "A chart",
      "https://example.com/d.png",
    ]);
    expect(root.textContent).toContain("local");
  });

  test("a very long word can wrap anywhere", () => {
    const root = draw("x".repeat(5000));
    expect(root.firstElementChild?.className).toContain("wrap-anywhere");
  });
});
