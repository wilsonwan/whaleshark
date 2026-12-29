import { expect, test } from "vite-plus/test";
import { cleanPage, closedFrame } from "./closed-page";

const read = (html: string) => new DOMParser().parseFromString(html, "text/html");
const body = (html: string) => read(cleanPage(html)).body.innerHTML;

test.each([
  ["a script", "<p>a</p><script>alert(1)</script>", "<p>a</p>"],
  ["capital letters", "<SCRIPT SRC=x></SCRIPT><IFRAME SRC=x></IFRAME><p>a</p>", "<p>a</p>"],
  ["frames", '<iframe src="x"></iframe><object data="x"></object><embed src="x">a', "a"],
  [
    "links elsewhere",
    '<a href="/x" ping="/p" target="_top" download="d">a</a><a href="https://example.test/">b</a>',
    "<a>a</a><a>b</a>",
  ],
  [
    "links that run or hold something",
    '<a href="javascript:alert(1)">a</a><a href="data:text/html,x">b</a><a href=" x#part">c</a>',
    "<a>a</a><a>b</a><a>c</a>",
  ],
  [
    "a link to a part",
    '<a href=" #part" target="_blank">a</a><a href="#">b</a>',
    '<a href="about:srcdoc#part">a</a><a href="about:srcdoc#">b</a>',
  ],
  [
    "a map",
    '<map><area href="/x"><area href="#a"></map>',
    '<map><area><area href="about:srcdoc#a"></map>',
  ],
  [
    "links in a drawing",
    '<svg><a href="/x"><path></path></a><a xlink:href="/x"></a><a xlink:href="#a"></a><script>1</script></svg>',
    '<svg><a><path></path></a><a></a><a xlink:href="about:srcdoc#a"></a></svg>',
  ],
  [
    "a link that a drawing changes",
    '<svg><a><set attributeName="href" to="/x"></set><animate attributeName="x"></animate></a></svg>',
    '<svg><a><animate attributeName="x"></animate></a></svg>',
  ],
  ["links in a formula", '<math><mi href="/x">a</mi></math>', "<math><mi>a</mi></math>"],
  [
    "a shadow root",
    '<div><template shadowrootmode="open"><a href="/x">a</a><a href="#b">b</a><script>1</script><template><iframe></iframe>c</template></template></div>',
    '<div><template shadowrootmode="open"><a>a</a><a href="about:srcdoc#b">b</a><template>c</template></template></div>',
  ],
  ["broken HTML", "<p>a<b>b<script>1</script><a href=/x>c", "<p>a<b>b<a>c</a></b></p>"],
  [
    "what another reading would bring back",
    '<svg><p><style><!--</style><img title="--&gt;&lt;iframe src=/x&gt;">',
    '<svg></svg><p><style><!--</style><img title="--&gt;&lt;iframe src=/x&gt;"></p>',
  ],
  ["the first empty lines of code", "<pre>\n\n\na</pre>", "<pre>\n\na</pre>"],
  [
    "what stays",
    '<h1 style="color:red" onclick="x()">a</h1><img src="data:image/png;base64,AA=="><form action="/x"><button>b</button></form>',
    '<h1 style="color:red" onclick="x()">a</h1><img src="data:image/png;base64,AA=="><form action="/x"><button>b</button></form>',
  ],
])("cleans %s", (_name, html, expected) => {
  expect(body(html)).toBe(expected);
  expect(cleanPage(cleanPage(html))).toBe(cleanPage(html));
});

test("the head keeps its styles and loses what leads elsewhere", () => {
  const html =
    '\uFEFF<!DOCTYPE html><html lang="en"><head><base href="/x"><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/x"><link rel="stylesheet" href="a.css"><link rel="preconnect" href="//example.test"><style>p{color:red}</style></head><body class="a">b</body></html>';
  expect(cleanPage(html)).toBe(
    '<html lang="en"><head><meta charset="utf-8"><style>p{color:red}</style></head><body class="a">b</body></html>',
  );
});

const holderPolicy =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:";
const pagePolicy =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; base-uri 'none'; form-action 'none'";

test.each([
  "a",
  "<!doctype html><title>a</title>",
  '<html lang="en"><head id="own"><title>a</title></head><body>b</body></html>',
  "<meta http-equiv=\"Content-Security-Policy\" content=\"script-src 'unsafe-inline'\">a",
  '"></iframe><script>1</script>&quot;',
])("both frames are closed and their policies stand first for %s", (html) => {
  const holder = read(closedFrame(html));
  const policyOf = (page: Document) => {
    const first = page.head.firstElementChild!;
    expect(first.getAttribute("http-equiv")).toBe("Content-Security-Policy");
    return first.getAttribute("content");
  };
  expect(holder.compatMode).toBe("CSS1Compat");
  expect(policyOf(holder)).toBe(holderPolicy);
  expect(holder.body.children).toHaveLength(1);
  const frame = holder.body.querySelector("iframe")!;
  expect(frame.getAttribute("sandbox")).toBe("");
  const inside = frame.getAttribute("srcdoc")!;
  expect(inside.endsWith(html)).toBe(true);
  expect(policyOf(read(inside))).toBe(pagePolicy);
});
