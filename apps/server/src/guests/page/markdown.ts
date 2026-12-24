const maxDepth = 8;
const maxTries = 50;
const schemes = new Set(["http:", "https:", "mailto:"]);

type Place = Node & { append(...nodes: (Node | string)[]): void };

function add<K extends keyof HTMLElementTagNameMap>(
  place: Place,
  name: K,
  className = "",
): HTMLElementTagNameMap[K] {
  const element = document.createElement(name);
  if (className) element.className = className;
  place.append(element);
  return element;
}

/** The address when a guest may follow it, or undefined. */
export function safeAddress(text: string): URL | undefined {
  if (/[\s\p{C}]/u.test(text) || !URL.canParse(text)) return undefined;
  const url = new URL(text);
  return schemes.has(url.protocol) && !url.username && !url.password ? url : undefined;
}

function link(place: Place, words: string, address: string, depth: number): void {
  const url = safeAddress(address);
  if (!url) {
    inline(place, words, depth + 1);
    return;
  }
  const anchor = add(place, "a");
  anchor.href = url.href;
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
  anchor.referrerPolicy = "no-referrer";
  if (words === address) anchor.append(url.href);
  else {
    inline(anchor, words, maxDepth);
    add(place, "span", "address").append(` (${url.href})`);
  }
}

const marks = [
  ["**", "strong"],
  ["__", "strong"],
  ["~~", "s"],
  ["*", "em"],
  ["_", "em"],
] as const;

const isWord = (text: string | undefined) => text !== undefined && /[\p{L}\p{N}]/u.test(text);

/** Where the mark that starts before `from` ends, or -1. */
function closing(text: string, mark: string, from: number): number {
  let at = from;
  for (let tries = 0; tries < maxTries; tries++) {
    at = text.indexOf(mark, at);
    if (at === -1) return -1;
    const ends = at > from && !/\s/.test(text[at - 1] ?? "") && text[at + mark.length] !== mark[0];
    if (ends && !(mark[0] === "_" && isWord(text[at + mark.length]))) return at;
    at += mark.length;
  }
  return -1;
}

const linkPattern =
  /(!?)\[((?:[^[\]\\]|\\.){0,1000})\]\(\s{0,9}<?([^\s()<>]{1,2000}(?:\([^\s()]{0,500}\)[^\s()<>]{0,500})?)>?(?:\s{1,9}"[^"\n]{0,300}")?\s{0,9}\)/uy;
const barePattern = /<?((?:https?:\/\/|mailto:)[^\s<>"`]{1,2000})>?/iuy;

/** The address without the marks after it that belong to the sentence. */
function withoutStops(address: string): string {
  let end = address.length;
  while (end > 0 && ".,;:!?'*_~)]".includes(address[end - 1] as string)) end--;
  return address.slice(0, end);
}

/** Adds the text with its emphasis, code and links. A picture is its words. */
export function inline(place: Place, text: string, depth = 0): void {
  let plain = "";
  const flush = () => {
    if (plain) place.append(plain);
    plain = "";
  };
  const never = new Set<string>();
  let at = 0;
  outer: while (at < text.length) {
    const character = text[at] as string;
    if (character === "\\" && /[!-/:-@[-`{-~]/.test(text[at + 1] ?? "")) {
      plain += text[at + 1];
      at += 2;
      continue;
    }
    if (character === "`") {
      const ticks = /`+/y;
      ticks.lastIndex = at;
      const fence = ticks.exec(text)?.[0] ?? "`";
      const end = never.has(fence) ? -1 : text.indexOf(fence, at + fence.length);
      if (end === -1) never.add(fence);
      else {
        flush();
        add(place, "code").append(text.slice(at + fence.length, end).trim());
        at = end + fence.length;
        continue;
      }
      plain += fence;
      at += fence.length;
      continue;
    }
    if (depth < maxDepth && (character === "[" || character === "!")) {
      linkPattern.lastIndex = at;
      const found = linkPattern.exec(text);
      if (found) {
        const [whole, picture, words = "", address = ""] = found;
        flush();
        if (picture) inline(place, words || "Picture", depth + 1);
        else link(place, words || address, address, depth);
        at += whole.length;
        continue;
      }
    }
    if (depth < maxDepth && /[<hm]/i.test(character) && !isWord(text[at - 1])) {
      barePattern.lastIndex = at;
      const found = barePattern.exec(text);
      if (found) {
        const [whole, all = ""] = found;
        const address = whole.startsWith("<") ? all : withoutStops(all);
        if (safeAddress(address)) {
          flush();
          link(place, address, address, depth);
          at += whole.startsWith("<") ? whole.length : address.length;
          continue;
        }
        plain += whole;
        at += whole.length;
        continue;
      }
    }
    if (depth < maxDepth) {
      for (const [mark, name] of marks) {
        if (!text.startsWith(mark, at) || never.has(mark)) continue;
        if (/\s/.test(text[at + mark.length] ?? " ")) continue;
        if (mark[0] === "_" && isWord(text[at - 1])) continue;
        const end = closing(text, mark, at + mark.length);
        if (end === -1) {
          never.add(mark);
          continue;
        }
        flush();
        inline(add(place, name), text.slice(at + mark.length, end), depth + 1);
        at = end + mark.length;
        continue outer;
      }
    }
    plain += character;
    at++;
  }
  flush();
}

const isBlank = (text: string) => !text.trim();

/** The spaces a line starts with, or -1 when there are more than `most`. */
function indentOf(line: string, most = 3): number {
  let at = 0;
  while (line[at] === " ") if (++at > most) return -1;
  return at;
}

function runOf(line: string, from: number): number {
  let at = from;
  while (at < line.length && line[at] === line[from]) at++;
  return at - from;
}

interface Fence {
  mark: string;
  length: number;
  /** What follows it on its line. */
  rest: string;
}

function fenceOf(line: string): Fence | undefined {
  const start = indentOf(line);
  const mark = line[start] ?? "";
  if (mark !== "`" && mark !== "~") return undefined;
  const length = runOf(line, start);
  return length < 3 ? undefined : { mark, length, rest: line.slice(start + length) };
}

function headingOf(line: string): { level: number; text: string } | undefined {
  const start = indentOf(line);
  if (line[start] !== "#") return undefined;
  const level = runOf(line, start);
  const text = line.slice(start + level);
  if (level > 6 || !/^\s/.test(text)) return undefined;
  const words = text.trim();
  let end = words.length;
  while (words[end - 1] === "#") end--;
  return { level, text: words.slice(0, end).trimEnd() };
}

function isRule(line: string): boolean {
  const mark = line[indentOf(line)] ?? "";
  if (mark !== "-" && mark !== "*" && mark !== "_") return false;
  let count = 0;
  for (const character of line)
    if (character === mark) count++;
    else if (!isBlank(character)) return false;
  return count >= 3;
}

interface Item {
  indent: number;
  mark: string;
  text: string;
}

function itemOf(line: string): Item | undefined {
  const indent = indentOf(line, 12);
  if (indent === -1) return undefined;
  const mark = /^(?:[-*+]|\d{1,9}[.)])/.exec(line.slice(indent, indent + 10))?.[0];
  if (!mark) return undefined;
  const text = line.slice(indent + mark.length);
  return !text || /^\s/.test(text) ? { indent, mark, text: text.trimStart() } : undefined;
}

const isNumbered = ({ mark }: Item) => mark.length > 1;

const isDivider = (line: string) =>
  !/[^\s|:-]/.test(line) &&
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .every((cell) => /^:?-+:?$/.test(cell.trim()));

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll("\\|", "|"));

function table(place: Place, lines: readonly string[]): void {
  const whole = add(add(place, "div", "table"), "table");
  const head = cells(lines[0] ?? "");
  const row = add(add(whole, "thead"), "tr");
  for (const cell of head) inline(add(row, "th"), cell);
  const body = add(whole, "tbody");
  for (const line of lines.slice(2)) {
    const next = add(body, "tr");
    for (const cell of cells(line).slice(0, head.length)) inline(add(next, "td"), cell);
  }
}

/** Whether an item at the same place starts a list of the other sort, numbered or not. */
const isOtherList = (before: Item, next: Item) =>
  next.indent <= before.indent + 1 && isNumbered(before) !== isNumbered(next);

function list(place: Place, lines: readonly string[], { indent, mark }: Item, depth: number): void {
  const whole = add(place, mark.length > 1 ? "ol" : "ul");
  if (whole instanceof HTMLOListElement) whole.start = Number.parseInt(mark, 10);
  let held: string[] = [];
  const flush = () => {
    if (held.length) blocks(add(whole, "li"), held, depth + 1, true);
    held = [];
  };
  for (const line of lines) {
    const found = itemOf(line);
    if (found && found.indent <= indent + 1) {
      flush();
      held.push(found.text);
    } else held.push(line.slice(Math.min(line.search(/\S|$/), indent + mark.length + 1)));
  }
  flush();
}

function blocks(place: Place, lines: readonly string[], depth: number, tight = false): void {
  let words: string[] = [];
  const flush = () => {
    if (words.length) inline(tight ? place : add(place, "p"), words.join("\n"));
    words = [];
  };
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] as string;
    const fence = fenceOf(line);
    if (fence && !fence.rest.includes("`")) {
      flush();
      const closes = (each: string) => {
        const end = fenceOf(each);
        return end?.mark === fence.mark && end.length >= fence.length && isBlank(end.rest);
      };
      const start = at + 1;
      for (at = start; at < lines.length && !closes(lines[at] as string);) at++;
      add(add(place, "pre"), "code").append(lines.slice(start, at).join("\n"));
      continue;
    }
    if (isBlank(line)) {
      flush();
      continue;
    }
    const heading = headingOf(line);
    if (heading) {
      flush();
      const level = Math.min(6, heading.level + 1) as 2 | 3 | 4 | 5 | 6;
      inline(add(place, `h${level}`), heading.text);
      continue;
    }
    if (isRule(line)) {
      flush();
      add(place, "hr");
      continue;
    }
    const start = at;
    if (depth < maxDepth && /^ {0,3}>/.test(line)) {
      flush();
      while (at + 1 < lines.length && /^ {0,3}>/.test(lines[at + 1] as string)) at++;
      const inside = lines.slice(start, at + 1).map((each) => each.replace(/^ {0,3}> ?/, ""));
      blocks(add(place, "blockquote"), inside, depth + 1);
      continue;
    }
    const item = depth < maxDepth ? itemOf(line) : undefined;
    if (item && (!words.length || !isNumbered(item) || tight)) {
      flush();
      while (at + 1 < lines.length) {
        const next = lines[at + 1] as string;
        const other = itemOf(next);
        if (other && isOtherList(item, other)) break;
        const follows = other !== undefined || /^\s{2,}\S/.test(next);
        const goesOn =
          !next.trim() && /^\s{2,}\S|^ {0,3}(?:[-*+]|\d{1,9}[.)])\s/.test(lines[at + 2] ?? "");
        if (!follows && !goesOn) break;
        at++;
      }
      list(place, lines.slice(start, at + 1), item, depth);
      continue;
    }
    if (line.includes("|") && isDivider(lines[at + 1] ?? "") && !words.length) {
      while (at + 1 < lines.length && (lines[at + 1] as string).includes("|")) at++;
      if (at > start) {
        table(place, lines.slice(start, at + 1));
        continue;
      }
    }
    words.push(line);
  }
  flush();
}

/** Shows an answer that nobody checked. It is built from nodes alone, never from HTML. */
export function markdown(place: HTMLElement, text: string): void {
  place.replaceChildren();
  blocks(place, text.split(/\r\n|[\n\r]/), 0);
}
