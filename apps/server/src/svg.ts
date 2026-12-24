/** The most a drawing may ask of whoever draws it: its elements and data, as often as they are drawn. */
export const maxSvgWork = 20_000;

/** So much data of an element, in characters, counts as one more element. */
const dataPerWork = 64;
/** How many plain shapes take as long as a filter, measured in Electron 45 without a graphics card. */
const filterWork = 100;
const slowFilterWork = 1000;
const slowFilters = new Set(["feturbulence", "femorphology", "feconvolvematrix"]);
const maxDepth = 500;

/** The size of a drawing that does not state one, as browsers have it. */
const defaultWidth = 300;
const defaultHeight = 150;
const maxSide = 8192;

/** An attribute of the outermost element, and where it stands in the text. */
interface Written {
  value: string;
  from: number;
  to: number;
}

interface Element {
  name: string;
  work: number;
  children: Element[];
  references: string[];
  /** The text of a style sheet, which comments may split. */
  style: string | null;
  total: number | "adding" | null;
}

const nameStart = /[^\s"'<>/=!?]+/y;
const attribute = /\s+([^\s"'<>/=]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
const tagEnd = /\s*(\/?)>/y;
const closingTag = /<\/([^\s"'<>/=]+)\s*>/y;
const declaration = /^<\?xml\s[^?>]*\?>/;
const otherEncoding = /encoding\s*=\s*["'](?!utf-8["']|us-ascii["'])/i;
const plainDoctype = /<!DOCTYPE\s[^[>]*>/iy;
const namedEntities: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

/** A picture inside the drawing is one of the types that are shown on their own too. */
const otherData = /data:(?!image\/(?:png|jpe?g|gif|webp)[;,]|font\/|application\/(?:x-)?font-)/i;
const localReference = /#([^\s"'()<>;,]+)/g;
const maxIdLength = 200;
const localAddress = /url\(\s*(?:"#([^"]{1,200})"|'#([^']{1,200})'|#([^\s"')]{1,200}))/gi;

class NotDrawable extends Error {}

function codePoint(code: number): string {
  if (!Number.isInteger(code) || code > 0x10_ffff) throw new NotDrawable();
  return String.fromCodePoint(code);
}

const decoded = (text: string) =>
  text.replaceAll(
    /&(?:#x([0-9a-f]+)|#([0-9]+)|([a-z]+));/gi,
    (all: string, hex?: string, decimal?: string, name?: string) => {
      if (hex !== undefined) return codePoint(Number.parseInt(hex, 16));
      if (decimal !== undefined) return codePoint(Number(decimal));
      return namedEntities[name!] ?? all;
    },
  );

function unescaped(address: string): string {
  try {
    return decodeURIComponent(address);
  } catch {
    return address;
  }
}

/** Refuses what could hide an address from the checks, or hold a second drawing. */
function checkValue(value: string) {
  if (value.includes("\\") || otherData.test(value.replaceAll(/[\t\n\r]/g, "")))
    throw new NotDrawable();
}

function referencesOf(value: string): string[] {
  if (!value.includes("#")) return [];
  const whole = value.trim();
  const found = [
    ...(whole.startsWith("#") ? [whole.slice(1)] : []),
    ...Array.from(
      value.matchAll(localAddress),
      ([, double, single, bare]) => (double ?? single ?? bare)!,
    ),
    ...Array.from(value.matchAll(localReference), ([, name]) => name!),
  ];
  return [...new Set(found.flatMap((name) => [name, unescaped(name)]))];
}

const localName = (name: string) => name.slice(name.lastIndexOf(":") + 1);

/** Reads the elements of a drawing, and fails on whatever a strict XML reader would not take. */
class Reader {
  readonly #text: string;
  readonly ids = new Map<string, Element[]>();
  /** Where more attributes of the outermost element can go, and those it has. */
  readonly outermost = { at: 0, attributes: new Map<string, Written>() };
  #at = 0;

  constructor(text: string) {
    this.#text = text;
  }

  #match(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.#at;
    const match = pattern.exec(this.#text);
    if (match) this.#at = pattern.lastIndex;
    return match;
  }

  #skip(start: string, end: string): string | null {
    if (!this.#text.startsWith(start, this.#at)) return null;
    const from = this.#at + start.length;
    const to = this.#text.indexOf(end, from);
    if (to === -1) throw new NotDrawable();
    this.#at = to + end.length;
    return this.#text.slice(from, to);
  }

  read(): Element {
    const xml = declaration.exec(this.#text)?.[0] ?? "";
    if (otherEncoding.test(xml)) throw new NotDrawable();
    this.#at = xml.length;
    const open: Element[] = [];
    let root: Element | null = null;
    for (;;) {
      const next = this.#text.indexOf("<", this.#at);
      const words = this.#text.slice(this.#at, next === -1 ? undefined : next);
      this.#words(words, open.at(-1));
      if (next === -1) break;
      this.#at = next;
      if (this.#skip("<!--", "-->") !== null) continue;
      const data = open.length > 0 ? this.#skip("<![CDATA[", "]]>") : null;
      if (data !== null) {
        this.#words(data, open.at(-1), false);
        continue;
      }
      if (root === null && this.#match(plainDoctype)) continue;
      const closed = this.#match(closingTag);
      if (closed) {
        this.#close(open.pop(), closed[1]!);
        continue;
      }
      if (root !== null && open.length === 0) throw new NotDrawable();
      const { element, empty } = this.#element(root === null);
      open.at(-1)?.children.push(element);
      root ??= element;
      if (!empty) open.push(element);
      if (open.length > maxDepth) throw new NotDrawable();
    }
    if (root === null || open.length > 0) throw new NotDrawable();
    return root;
  }

  #words(text: string, parent: Element | undefined, escaped = true) {
    if (parent === undefined) {
      if (text.trim() !== "") throw new NotDrawable();
      return;
    }
    parent.work += Math.floor(text.length / dataPerWork);
    if (parent.style !== null) parent.style += escaped ? decoded(text) : text;
  }

  #close(element: Element | undefined, name: string) {
    if (element?.name !== name) throw new NotDrawable();
    if (element.style === null) return;
    checkValue(element.style);
    if (/url\([\s"']*#/i.test(element.style)) throw new NotDrawable();
  }

  #name(id: string, element: Element) {
    if (id.length > maxIdLength || /["']/.test(id)) throw new NotDrawable();
    const same = this.ids.get(id);
    if (same) same.push(element);
    else this.ids.set(id, [element]);
  }

  #element(outermost: boolean): { element: Element; empty: boolean } {
    this.#at++;
    const name = this.#match(nameStart)?.[0];
    if (name === undefined) throw new NotDrawable();
    if (outermost) this.outermost.at = this.#at;
    const kind = localName(name).toLowerCase();
    const element: Element = {
      name,
      work: slowFilters.has(kind) ? slowFilterWork : kind.startsWith("fe") ? filterWork : 1,
      children: [],
      references: [],
      style: kind === "style" ? "" : null,
      total: null,
    };
    for (let found = this.#match(attribute); found; found = this.#match(attribute)) {
      const value = decoded(found[2] ?? found[3] ?? "");
      const attributeName = localName(found[1]!);
      if (outermost) {
        const written = { value, from: found.index, to: this.#at };
        this.outermost.attributes.set(found[1]!, written);
      }
      element.work += Math.floor(value.length / dataPerWork);
      checkValue(value);
      if (attributeName === "id") this.#name(value, element);
      else if (kind !== "a" || attributeName !== "href")
        element.references.push(...referencesOf(value));
    }
    const end = this.#match(tagEnd);
    if (!end) throw new NotDrawable();
    return { element, empty: end[1] === "/" };
  }
}

/** Adds up what an element draws, with everything it refers to, each time it does so. */
function workOf(element: Element, ids: Reader["ids"], depth: number): number {
  if (typeof element.total === "number") return element.total;
  if (element.total === "adding" || depth > maxDepth) throw new NotDrawable();
  element.total = "adding";
  let total = element.work;
  const add = (part: Element) => {
    total += workOf(part, ids, depth + 1);
    if (total > maxSvgWork) throw new NotDrawable();
  };
  element.children.forEach(add);
  for (const name of element.references) ids.get(name)?.forEach(add);
  element.total = total;
  return total;
}

const pixelsIn: Record<string, number> = {
  "": 1,
  px: 1,
  pt: 4 / 3,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  em: 16,
  rem: 16,
  ex: 8,
};

/** The length in pixels, or null for one that depends on where the drawing is shown. */
function pixels(length: string | undefined): number | null {
  const [, number, unit = ""] =
    /^\s*\+?([0-9]*\.?[0-9]+(?:e[+-]?[0-9]{1,3})?)([a-z]*)\s*$/i.exec(length ?? "") ?? [];
  const factor = pixelsIn[unit.toLowerCase()];
  return number === undefined || factor === undefined ? null : Number(number) * factor;
}

function boxOf(viewBox: string | undefined): { width: number; height: number } | null {
  const [, , width = 0, height = 0] = (viewBox ?? "")
    .trim()
    .split(/[\s,]+/, 4)
    .map(Number);
  return width > 0 && height > 0 ? { width, height } : null;
}

/** The text with a size that every client draws alike, and the namespace that some leave out. */
function withSize(text: string, { at, attributes }: Reader["outermost"]): string {
  const stated = {
    width: pixels(attributes.get("width")?.value),
    height: pixels(attributes.get("height")?.value),
  };
  const box = boxOf(attributes.get("viewBox")?.value);
  const ratio = box === null ? null : box.width / box.height;
  const width =
    stated.width ??
    (stated.height !== null && ratio !== null
      ? stated.height * ratio
      : Math.max(defaultWidth, box?.width ?? 0));
  const height = stated.height ?? (ratio === null ? defaultHeight : width / ratio);
  if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height)))
    throw new NotDrawable();
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const added = attributes.has("xmlns") ? [] : ['xmlns="http://www.w3.org/2000/svg"'];
  const removed: Written[] = [];
  if (stated.width === null || stated.height === null || scale < 1) {
    for (const [name, side] of Object.entries({ width, height })) {
      const written = attributes.get(name);
      if (written) removed.push(written);
      added.push(`${name}="${Math.max(1, side * scale)}"`);
    }
    if (scale < 1 && !attributes.has("viewBox")) added.push(`viewBox="0 0 ${width} ${height}"`);
  }
  if (added.length === 0) return text;
  let sized = text;
  for (const { from, to } of removed.toSorted((a, b) => b.from - a.from))
    sized = sized.slice(0, from) + sized.slice(to);
  return `${sized.slice(0, at)} ${added.join(" ")}${sized.slice(at)}`;
}

/**
 * The SVG drawing in `bytes`, for an image element, or null when it cannot be drawn. It is whole
 * and small enough to draw, and holds no document of its own, no entities and no other drawing.
 * Scripts and addresses may still be in it: an image element runs and loads none. One that does
 * not state its size gets one.
 */
export function drawableSvg(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const reader = new Reader(text);
    const root = reader.read();
    if (localName(root.name) !== "svg" || workOf(root, reader.ids, 0) > maxSvgWork) return null;
    return withSize(text, reader.outermost);
  } catch (error) {
    if (error instanceof NotDrawable || error instanceof TypeError) return null;
    throw error;
  }
}
