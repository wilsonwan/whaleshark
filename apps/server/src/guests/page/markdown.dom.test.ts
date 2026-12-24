import { expect, test } from "vite-plus/test";
import { markdown, safeAddress } from "./markdown.ts";

function show(text: string): HTMLElement {
  const place = document.createElement("div");
  markdown(place, text);
  return place;
}
const html = (text: string) => show(text).innerHTML;

test("headings, lists, code, tables and quotes are shown as such", () => {
  expect(html("# One\n\nTwo **three** _four_ `five`")).toBe(
    "<h2>One</h2><p>Two <strong>three</strong> <em>four</em> <code>five</code></p>",
  );
  expect(html("- a\n- b\n  - c\n\n3. d\n4. e")).toBe(
    '<ul><li>a</li><li>b<ul><li>c</li></ul></li></ul><ol start="3"><li>d</li><li>e</li></ol>',
  );
  expect(html("```ts\nconst a = '<b>';\n```")).toBe(
    "<pre><code>const a = '&lt;b&gt;';</code></pre>",
  );
  expect(html("| a | b |\n| - | - |\n| 1 | 2 |")).toBe(
    '<div class="table"><table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table></div>',
  );
  expect(html("> a\n\n---")).toBe("<blockquote><p>a</p></blockquote><hr>");
});

test("odd lines are read as they look", () => {
  expect(html("## Two ##  ")).toBe("<h3>Two</h3>");
  expect(html("####### no\n#no")).toBe("<p>####### no\n#no</p>");
  expect(html("~~~~\na\n~~~\nb\n~~~~~ \nc")).toBe("<pre><code>a\n~~~\nb</code></pre><p>c</p>");
  expect(html("* * *\n\n- -")).toBe("<hr><ul><li><ul><li></li></ul></li></ul>");
  expect(html("|a|b|\n|:-|-:|\n|1|2|3|\n|4|")).toBe(
    '<div class="table"><table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr><tr><td>4</td></tr></tbody></table></div>',
  );
});

test.each([
  ["a heading of spaces", `# a${" ".repeat(64_000)}b`],
  ["a heading of spaces and marks", `# a${" #".repeat(32_000)}b`],
  ["a fence of spaces", `\`\`\`${" ".repeat(64_000)}\``],
  ["a long fence", `${"`".repeat(32_000)}\n${`${"`".repeat(31_000)}\n`}`],
  ["a divider of spaces", `|\n${"- ".repeat(32_000)}x`],
  ["a divider of dashes", `|\n${"-".repeat(64_000)}x`],
  ["a divider of cells", `|\n${"|-".repeat(32_000)}x`],
  ["a rule of spaces", `-${" ".repeat(64_000)}-`],
  ["a rule that is none", `${"- ".repeat(32_000)}x`],
  ["an item of spaces", `-${" ".repeat(64_000)}\u2028`],
  ["a wide table", `${"|".repeat(32_000)}\n|-|\n${"|\n".repeat(15_000)}`],
  ["marks after an address", `https://a.example/${".".repeat(1900)} `.repeat(33)],
])("64 KB of %s do not hold the page up", (_name, text) => {
  const start = performance.now();
  show(text);
  show(`x\n${text}\nx`);
  expect(performance.now() - start).toBeLessThan(2500);
});

test("a link opens elsewhere, tells nobody where it was, and shows its address", () => {
  const link = show("[docs](https://example.com/a)").querySelector("a");
  expect(link?.target).toBe("_blank");
  expect(link?.rel).toBe("noopener noreferrer");
  expect(link?.referrerPolicy).toBe("no-referrer");
  expect(show("[docs](https://example.com/a)").textContent).toBe("docs (https://example.com/a)");
  expect(show("[https://bank.example](https://evil.example/)").textContent).toBe(
    "https://bank.example (https://evil.example/)",
  );
  expect(show("https://example.com/a.").textContent).toBe("https://example.com/a.");
  expect(show("https://example.com/a.").querySelector("a")?.href).toBe("https://example.com/a");
});

test.each([
  "javascript:alert(1)",
  "JaVaScRiPt:alert(1)",
  "java\tscript:alert(1)",
  "\u0001javascript:alert(1)",
  "data:text/html,<script>alert(1)</script>",
  "vbscript:msgbox(1)",
  "blob:null/a",
  "file:///etc/passwd",
  "intent://a#Intent;end",
  "//evil.example",
  "/open",
  "#a",
  "ws://example.com",
  "https://bank.example@evil.example/",
  "https://robin:pass@example.com/",
])("an address such as %j is never a link", (address) => {
  expect(safeAddress(address)).toBeUndefined();
  for (const text of [`[a](${address})`, `<${address}>`, `![a](${address})`, address])
    expect(show(text).querySelector("a, img, iframe, [src], [href]")).toBeNull();
});

test("a picture is its words, and nothing is loaded", () => {
  const place = show("![A kite](https://evil.example/pixel.png) ![](https://evil.example/b.png)");
  expect(place.querySelector("img, [src]")).toBeNull();
  expect(place.textContent).toBe("A kite Picture");
});

const allowed = new Set(
  "A,BLOCKQUOTE,CODE,DIV,EM,H2,H3,H4,H5,H6,HR,LI,OL,P,PRE,S,SPAN,STRONG,TABLE,TBODY,TD,TH,THEAD,TR,UL".split(
    ",",
  ),
);
const allowedAttributes = new Set(["href", "target", "rel", "referrerpolicy", "class", "start"]);

test("whatever an answer holds, the page gets only plain elements and safe links", () => {
  const pieces = [
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    "<svg/onload=alert(1)>",
    '"><iframe srcdoc="<script>">',
    "[a](javascript:alert`1`)",
    '[a](https://x.example/" onclick="alert(1))',
    "[<img src=x>](https://x.example)",
    "`</code><script>`",
    "```\n</pre><script>\n```",
    "| <b> | [x](data:a) |\n| - | - |\n| <i> | y |",
    "**[a](https://x.example 'b')**",
    "&lt;script&gt;",
    "<a href=javascript:alert(1)>a</a>",
    "\\[a](https://x.example)",
    "- > # <h1>",
  ];
  let seed = 7;
  const next = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
  for (let round = 0; round < 500; round++) {
    const text = Array.from(
      { length: 1 + next(6) },
      () => pieces[next(pieces.length)] + ["", " ", "\n", "\n\n", "*", "`"][next(6)],
    ).join("");
    for (const element of show(text).querySelectorAll("*")) {
      expect({ text, name: element.tagName, ok: allowed.has(element.tagName) }).toMatchObject({
        ok: true,
      });
      for (const { name } of element.attributes) expect(allowedAttributes).toContain(name);
      if (element instanceof HTMLAnchorElement)
        expect(["http:", "https:", "mailto:"]).toContain(element.protocol);
    }
  }
});

test.each([
  ["**", 30_000],
  ["[", 60_000],
  ["![", 30_000],
  ["[a](", 15_000],
  ["`", 60_000],
  ["` ``", 15_000],
  ["_a ", 20_000],
  ["*a _b ~~c ", 6000],
  ["> ", 30_000],
  ["- ", 30_000],
  ["  - a\n", 10_000],
  ["|", 60_000],
  ["|-|\n", 15_000],
  ["https://", 8000],
  ["- - - ", 10_000],
  ["# # ", 15_000],
  ["\\", 60_000],
  ["-", 60_000],
  [" ", 60_000],
  ["# a", 20_000],
  ["https://.", 7000],
  ["https://a b", 6000],
  ["`````", 12_000],
  ["\\|", 30_000],
])("a hostile answer of %j repeated does not hold the page up", (piece, count) => {
  const start = performance.now();
  show(piece.repeat(count));
  show(`${piece.repeat(count)}\nx`);
  expect(performance.now() - start).toBeLessThan(4000);
});
