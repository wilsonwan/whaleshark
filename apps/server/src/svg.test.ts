import { expect, test } from "vite-plus/test";
import { drawableSvg, maxSvgWork } from "./svg.ts";

const drawable = (text: string) => drawableSvg(Buffer.from(text)) !== null;
const svg = (inside: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${inside}</svg>`;

/** Ten uses of ten uses, and so on, of one square. */
const nested = (levels: number, reference: (id: string) => string) =>
  svg(
    `<rect id="a0" width="1" height="1"/>${Array.from(
      { length: levels },
      (_, level) => `<g id="a${level + 1}">${reference(`a${level}`).repeat(10)}</g>`,
    ).join("")}`,
  );

test("the drawings that agents and tools write can be drawn", () => {
  for (const text of [
    svg(""),
    `\uFEFF<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<!-- made by hand -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n${svg("")}\n`,
    svg('<style>#mug .a{fill:#fa0}</style><g id="mug"><path class="a" d="M0 0"/></g>'),
    svg(
      '<style><![CDATA[g > path { fill: red }]]></style><text x="1">1 &lt; 2 &amp; &#x2192;</text>',
    ),
    svg('<g id="Group (1)" fill="url(#grad)"/><linearGradient id="grad"/>'),
    svg('<image href="data:image/png;base64,AAAA"/>'),
    svg('<a href="#top"><g id="top"/></a>'),
    svg("<filter id='s'><feDropShadow dx='1'/></filter><g filter='url(#s)'/>"),
    nested(3, (id) => `<use href="#${id}"/>`),
  ])
    expect(drawable(text), text.slice(0, 200)).toBe(true);
});

test("a drawing that is not whole or no SVG is refused", () => {
  for (const text of [
    "",
    "<html></html>",
    "<svg><g></svg>",
    "<svg><g/>",
    "<svg/><svg/>",
    "<svg a=1/>",
    "<svg/>words",
    "<svg><!-- </svg>",
    '<?xml version="1.0" encoding="UTF-16"?><svg/>',
    '<svg><?xml-stylesheet href="data:text/css,a"?></svg>',
  ])
    expect(drawable(text), text).toBe(false);
  expect(drawableSvg(Buffer.from([0x3c, 0x73, 0x76, 0x67, 0xff]))).toBeNull();
});

test("entities of a document type are refused, so text cannot grow", () => {
  expect(drawable('<!DOCTYPE svg [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;">]><svg>&b;</svg>')).toBe(
    false,
  );
});

test("a drawing that draws its parts over and over is refused, however it refers to them", () => {
  for (const reference of [
    (id: string) => `<use href="#${id}"/>`,
    (id: string) => `<use xlink:href=' #${id} '/>`,
    (id: string) => `<use href="#%61${id.slice(1)}"/>`,
    (id: string) => `<use href="&#35;${id}"/>`,
    (id: string) => `<rect fill="url(#${id})"/>`,
    (id: string) => `<rect style="mask: URL( '#${id}' )"/>`,
  ])
    expect(drawable(nested(6, reference)), reference("a0")).toBe(false);
  expect(drawable(svg('<g id="a"><use href="#a"/></g>'))).toBe(false);
  expect(drawable(svg('<g id="a b"><use href="#a b"/></g>'))).toBe(false);
  expect(drawable(svg("<g/>".repeat(maxSvgWork)))).toBe(false);
  for (const [filter, most] of [
    ["feOffset", 150],
    ["feTurbulence", 15],
  ] as const) {
    const drawing = (count: number) =>
      svg(`<filter id="f"><${filter}/></filter>${'<g filter="url(#f)"/>'.repeat(count)}`);
    expect(drawable(drawing(most))).toBe(true);
    expect(drawable(drawing(most * 2))).toBe(false);
  }
  expect(drawable(`${"<g>".repeat(5000)}${"</g>".repeat(5000)}`)).toBe(false);
});

test("a style sheet cannot refer to a part, also when a comment or an escape hides it", () => {
  for (const style of [
    "fill:url(#a)",
    'fill:url( "#a" )',
    "fill:ur<!-- -->l(#a)",
    "fill:\\75rl(#a)",
  ])
    expect(drawable(svg(`<style>g{${style}}</style>`)), style).toBe(false);
});

test("a drawing within a drawing is refused, also when it is written apart", () => {
  for (const address of [
    "data:image/svg+xml,%3Csvg/%3E",
    "da&#10;ta:image/svg+xml,a",
    "DATA:text/html,a",
    "data:,a",
  ])
    expect(drawable(svg(`<image href="${address}"/>`)), address).toBe(false);
});

test("a drawing without a size of its own gets one, and any other stays as it is", () => {
  const xmlns = 'xmlns="http://www.w3.org/2000/svg"';
  const given = (attributes: string) =>
    /^<svg(.*)\/>$/.exec(drawableSvg(Buffer.from(`<svg ${xmlns}${attributes}/>`))!)![1]!;
  for (const stated of [' width="40" height="30px"', " width='2in' viewBox='0 0 1 1' height='1e2'"])
    expect(given(stated)).toBe(` ${xmlns}${stated}`);
  for (const [attributes, size] of [
    [' viewBox="0 0 400 200"', 'width="400" height="200"'],
    [' viewBox="0,0,24,24"', 'width="300" height="300"'],
    [' width="100%" height="100%" viewBox="0 0 400 200"', 'width="400" height="200"'],
    [' height="50" viewBox="0 0 400 200"', 'width="100" height="50"'],
    ["", 'width="300" height="150"'],
    [' width="819200" height="8192"', 'width="8192" height="81.92" viewBox="0 0 819200 8192"'],
  ] as const) {
    const sized = given(attributes);
    expect(sized.startsWith(` ${size}`), sized).toBe(true);
    expect(sized.match(/ width=/g)).toHaveLength(1);
    expect(sized.match(/ height=/g)).toHaveLength(1);
  }
  expect(drawableSvg(Buffer.from('<svg width="1" height="1"/>'))).toContain(xmlns);
  expect(drawable('<svg width="0" height="10"/>')).toBe(false);
});

test("a hostile file is refused in little time", () => {
  const size = 1024 * 1024;
  const started = performance.now();
  for (const part of ["<", "<g ", "url(#", "<!--", "&", " ", "/*", '<g id="a"/>', "url( "]) {
    const many = part.repeat(size / part.length);
    drawable(many);
    drawable(svg(many));
    drawable(svg(`<g a="${many.replaceAll(/["<]/g, "")}"/>`));
    drawable(svg(`<style>${many}</style>`));
  }
  expect(performance.now() - started).toBeLessThan(5000);
});
