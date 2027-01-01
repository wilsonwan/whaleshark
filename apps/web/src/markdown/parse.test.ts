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

  test("reference links follow the same address rules and keep a local picture's source", () => {
    const text = [
      "[guide][web] [note][data] ![plot][local]",
      "",
      "[web]: <https://example.org/quick guide>",
      "[data]: data:text/plain,hello",
      "[local]: <charts/plot 1.png>",
    ].join("\n");
    expect(inline(text)).toEqual([
      {
        type: "link",
        href: "https://example.org/quick%20guide",
        children: [{ type: "text", value: "guide" }],
      },
      { type: "text", value: " " },
      { type: "caption", children: [{ type: "text", value: "note" }] },
      { type: "text", value: " " },
      { type: "picture", address: "charts/plot 1.png", name: "plot 1.png", text: "plot" },
    ]);
  });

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

  const project = "_a2Ws3Ed4Rf5Tg6Yh7Uj8_";
  const link = `whaleshark://project/${project}`;
  const other = `whaleshark://project/${thread}`;

  test("a link to a project is one with words, by itself, or in angle brackets", () => {
    expect(inline(`See [the *new* shop](${link}/).`)).toMatchObject([
      { type: "text", value: "See " },
      {
        type: "project",
        id: project,
        isBare: false,
        children: [{ value: "the " }, { type: "emphasis" }, { value: " shop" }],
      },
      { type: "text", value: "." },
    ]);
    const bare = { type: "project", id: project, isBare: true, children: [{ value: link }] };
    expect(inline(link)).toMatchObject([bare]);
    expect(inline(`(${link}), then`)).toMatchObject([{ value: "(" }, bare, { value: "), then" }]);
    expect(inline(`**${link}**`)[1]).toMatchObject({ type: "strong", children: [bare] });
    expect(inline(`<${link}>`)).toMatchObject([bare]);
    expect(inline(`[${other}](${other})`)).toMatchObject([{ id: thread, isBare: true }]);
    expect(linkTarget(link)).toBeNull();
  });

  test("any other address of the app and one in code stay text", () => {
    for (const text of [
      `${other}x`,
      `${other}/threads`,
      `${other}?a=1`,
      "whaleshark://project/",
      `whaleshark://thread/${thread}`,
      `whaleshark:${thread}`,
      `WHALESHARK://project/${thread}`,
      "whaleshark://example.com/a",
    ])
      expect(inline(text), text).toEqual([{ type: "text", value: text }]);
    for (const text of [`[words](${link}?a)`, "[words](whaleshark://settings)", `\`${link}\``])
      expect(JSON.stringify(inline(text)), text).not.toMatch(/"type":"(project|link|file)"/);
    expect(code(`\`\`\`\n${link}\n\`\`\``)).toMatchObject({ text: link + "\n" });
  });

  test("half a link to a project never shows its address while the text arrives", () => {
    const whole = `See **[the shop](${link})**`;
    for (let end = whole.indexOf("](") + 3; end <= whole.length; end++) {
      const part = JSON.stringify(inline(whole.slice(0, end), true));
      expect(part, whole.slice(0, end)).not.toMatch(/\]\(|whaleshark:/);
      expect(part).toContain("the shop");
    }
    expect(JSON.stringify(inline("[a](whale.md", true))).toContain("](whale.md");
  });
});
