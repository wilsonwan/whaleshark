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

  const thread = "Qa2Ws3Ed4Rf5Tg6Yh7Uj8K";
  const inline = (text: string, streaming = false) => {
    const [block] = parseMarkdown(text, true, streaming);
    return block?.type === "paragraph" ? block.children : [];
  };

  test("a link to a thread has its id as the address, and nothing more", () => {
    expect(inline(`See [the *login* page](thread:${thread}).`)).toMatchObject([
      { type: "text", value: "See " },
      {
        type: "thread",
        id: thread,
        children: [{ value: "the " }, { type: "emphasis" }, { value: " page" }],
      },
      { type: "text", value: "." },
    ]);
    for (const address of [
      `thread:${thread}x`,
      `thread:${thread.slice(1)}`,
      `thread:/${thread}`,
      `THREAD:${thread}`,
      `thread:${thread}?a`,
      `threads:${thread}`,
      "thread:",
    ])
      expect(JSON.stringify(inline(`[words](${address})`)), address).not.toMatch(
        /"type":"(thread|link|file)"/,
      );
    expect(linkTarget(`thread:${thread}`)).toBeNull();
  });

  test("half a link to a thread never shows its address while the text arrives", () => {
    const whole = `See **[the [new] page](thread:${thread})**`;
    const shown = (text: string) => JSON.stringify(inline(text, true));
    const from = whole.indexOf("](");
    for (let end = from + 3; end <= whole.length; end++) {
      const part = shown(whole.slice(0, end));
      expect(part, whole.slice(0, end)).not.toMatch(/\]\(|thread:/);
      expect(part).toContain("page");
    }
    expect(shown("[a](the")).toContain("](the");
    expect(shown("a](thread:")).toContain("](thread:");
    expect(JSON.stringify(inline("[a](thread:"))).toContain("](thread:");
  });
});
