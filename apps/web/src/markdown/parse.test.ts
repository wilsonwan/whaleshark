import { describe, expect, test } from "vite-plus/test";
import { linkTarget, parseMarkdown } from "./parse";

const code = (text: string) => parseMarkdown(text).find((block) => block.type === "code");

describe("parsing Markdown", () => {
  test("a fenced block knows whether its closing fence has arrived", () => {
    expect(code("```ts\nconst a = 1;\n")).toMatchObject({ lang: "ts", closed: false });
    expect(code("```ts\n")).toMatchObject({ closed: false });
    expect(code("```ts\nconst a = 1;\n```")).toMatchObject({ closed: true });
    expect(code("```ts\r\nconst a = 1;\r\n```\r\n")).toMatchObject({ closed: true });
    expect(code("~~~~\nx\n~~~")).toMatchObject({ closed: false });
    const [quote] = parseMarkdown("> ```\n> quoted\n> ```");
    expect(quote?.type === "blockquote" && quote.children[0]).toMatchObject({ closed: true });
    expect(code("    indented")).toMatchObject({ lang: null, closed: true });
  });

  test("only http, https and mailto addresses may become links", () => {
    expect(linkTarget("https://example.com/")).toBe("https://example.com/");
    expect(linkTarget("http://example.com/")).toBe("http://example.com/");
    expect(linkTarget("mailto:a@b.co")).toBe("mailto:a@b.co");
    for (const other of [
      "javascript:alert(1)",
      "data:text/html,x",
      "file:///etc",
      "docs/a.md",
      "/a",
      "#top",
      "",
    ]) {
      expect(linkTarget(other)).toBeNull();
    }
  });
});
