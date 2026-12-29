import { mediaTypeFor, missionIdSchema, type NamedThreads } from "@whaleshark/protocol";
import MarkdownIt from "markdown-it";
import type { Token } from "markdown-it";
import { type FileName, linkedFile } from "./file-names";
import { displayFormula, inlineFormula } from "./formulas";
import { namedIn, namedThread, notePlaces } from "./named-threads";
import { picturePath } from "./picture-path";
import { lengthAfterScheme, linkedProject, projectAddress } from "./project-link";

/*
  It follows CommonMark with the GitHub extensions for tables, strikethrough, task lists and
  autolinks. Raw HTML stays text, and no HTML string is ever made.
*/

export type Inline =
  | { type: "text"; value: string }
  | { type: "formula"; value: string; display: boolean }
  | { type: "break" }
  /** A line ending inside a paragraph. */
  | { type: "softbreak" }
  | { type: "emphasis" | "strong" | "delete"; children: Inline[] }
  | { type: "code"; value: string }
  | { type: "link"; href: string; children: Inline[] }
  /** A link to a file on the computer of the session. */
  | { type: "file"; file: FileName; children: Inline[] }
  /** A link to a thread of the project that the text is about, or its name after "@". */
  | { type: "thread"; id: string; isNamed?: true; children: Inline[] }
  /** A link to a project. `isBare` when the words are only its address. */
  | { type: "project"; id: string; isBare: boolean; children: Inline[] }
  /** An image, which is never loaded. Its text is the alt text, or else its address. */
  | { type: "image"; href: string | null; text: string }
  /** A picture file by itself in a paragraph. Its `address` is as the source gives it. */
  | { type: "picture"; address: string; name: string; text: string };

export type Align = "left" | "center" | "right" | null;

export interface ListItem {
  /** For a task list item, whether its box is checked. Otherwise null. */
  checked: boolean | null;
  children: Block[];
}

export type Block =
  /** A tight list's paragraphs are drawn without a paragraph element. */
  | { type: "paragraph"; tight: boolean; children: Inline[] }
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; children: Inline[] }
  | { type: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { type: "blockquote"; children: Block[] }
  | { type: "table"; source: string; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { type: "rule" }
  /** `closed` is false for a fenced block whose closing fence has not arrived yet. */
  | { type: "code"; lang: string | null; text: string; closed: boolean };

const parser = new MarkdownIt("default", { html: false, linkify: true, typographer: false });
parser.inline.ruler.before("escape", "formula", inlineFormula);
parser.inline.ruler.before("escape", "named_thread", namedThread);
parser.core.ruler.before("inline", "named_places", notePlaces);
parser.block.ruler.before("fence", "display_formula", displayFormula, { alt: ["paragraph"] });
// GitHub links bare `www.` addresses.
parser.linkify.set({ fuzzyLink: true, fuzzyEmail: true });
parser.linkify.add("whaleshark:", { validate: lengthAfterScheme });
parser.validateLink = () => true;
const normalizeLink = parser.normalizeLink.bind(parser);
// `images.read` takes the address of a picture as the source gives it.
parser.normalizeLink = (address) => address;

const allowedProtocols = new Set(["http:", "https:", "mailto:"]);

/** The address when it may become a link: http, https or mailto only. Otherwise null. */
export function linkTarget(href: string): string | null {
  try {
    return allowedProtocols.has(new URL(href).protocol) ? href : null;
  } catch {
    return null;
  }
}

const threadScheme = "thread:";

/** The id of the thread that the address of a link names, or null for any other address. */
function linkedThread(address: string): string | null {
  if (!address.startsWith(threadScheme)) return null;
  const { success, data } = missionIdSchema.safeParse(address.slice(threadScheme.length));
  return success ? data : null;
}

const innerAddresses = [threadScheme, projectAddress];

/** Text that still arrives, without the start of a link to a thread or a project at its end. */
function withoutHalfLink(text: string): string {
  const half = /\]\(([^()\n]+)$/.exec(text);
  const address = half?.[1];
  if (!half || !address) return text;
  if (!innerAddresses.some((start) => start.startsWith(address) || address.startsWith(start)))
    return text;
  let depth = 0;
  for (let at = half.index; at >= 0 && text[at] !== "\n"; at--) {
    if (text[at] === "]") depth++;
    else if (text[at] === "[" && --depth === 0)
      return text.slice(0, at) + text.slice(at + 1, half.index);
  }
  return text;
}

function projectNode(id: string, children: Inline[]): Inline {
  const [words] = children;
  const isBare = children.length === 1 && words?.type === "text" && !!linkedProject(words.value);
  return { type: "project", id, isBare, children };
}

function plainText(children: readonly Token[] | null): string {
  return (children ?? [])
    .map((token) => (token.children ? plainText(token.children) : token.content))
    .join("");
}

function attr(token: Token, name: string): string {
  return String(token.attrGet(name) ?? "");
}

function inlines(tokens: readonly Token[], paragraph = false): Inline[] {
  const root: Inline[] = [];
  const stack: Array<{ children: Inline[]; done: (children: Inline[]) => void }> = [];
  const push = (node: Inline) => {
    const list = stack.at(-1)?.children ?? root;
    const last = list.at(-1);
    if (node.type === "text" && last?.type === "text")
      list[list.length - 1] = { type: "text", value: last.value + node.value };
    else list.push(node);
  };
  const open = (done: (children: Inline[]) => void) => stack.push({ children: [], done });
  const close = () => {
    const frame = stack.pop();
    frame?.done(frame.children);
  };
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    switch (token.type) {
      case "text":
      case "html_inline":
        push({ type: "text", value: token.content });
        break;
      case "softbreak":
        push({ type: "softbreak" });
        break;
      case "hardbreak":
        push({ type: "break" });
        break;
      case "formula":
        push({ type: "formula", value: token.content, display: false });
        break;
      case "named_thread":
        push({
          type: "thread",
          id: token.info,
          isNamed: true,
          children: [{ type: "text", value: token.content }],
        });
        break;
      case "code_inline":
        push({ type: "code", value: token.content });
        break;
      case "em_open":
        open((children) => push({ type: "emphasis", children }));
        break;
      case "strong_open":
        open((children) => push({ type: "strong", children }));
        break;
      case "s_open":
        open((children) => push({ type: "delete", children }));
        break;
      case "link_open": {
        const href = normalizeLink(attr(token, "href"));
        // GitHub links only `www.` and addresses.
        const text = tokens[index + 1]?.content ?? "";
        const bare =
          token.markup === "linkify" &&
          !href.startsWith("mailto:") &&
          !/^(?:[a-z][a-z0-9+.-]*:|www\.)/i.test(text);
        const target = bare ? null : linkTarget(href);
        const file = bare || target ? null : linkedFile(attr(token, "href"));
        const thread = linkedThread(attr(token, "href"));
        const project = linkedProject(attr(token, "href"));
        open((children) => {
          if (thread !== null) push({ type: "thread", id: thread, children });
          else if (project !== null) push(projectNode(project, children));
          else if (target) push({ type: "link", href: target, children });
          else if (file) push({ type: "file", file, children });
          else children.forEach(push);
        });
        break;
      }
      case "image": {
        const address = attr(token, "src");
        const href = normalizeLink(address);
        const alt = plainText(token.children);
        const media = linkedFile(address);
        if (media && mediaTypeFor(media.name)) {
          push({
            type: "file",
            file: media,
            children: [{ type: "text", value: alt || media.name }],
          });
          break;
        }
        const path = paragraph && stack.length === 0 ? picturePath(address) : null;
        if (path !== null) {
          const name = path.slice(path.lastIndexOf("/") + 1);
          push({ type: "picture", address, name, text: alt || href });
          break;
        }
        const target = linkTarget(href);
        push(
          target
            ? { type: "image", href: target, text: alt || href }
            : { type: "text", value: alt || href },
        );
        break;
      }
      default:
        if (token.nesting === -1) close();
        else if (token.nesting === 1) open((children) => children.forEach(push));
        else if (token.content) push({ type: "text", value: token.content });
    }
  }
  while (stack.length > 0) close();
  return root;
}

function alignOf(token: Token): Align {
  const style = attr(token, "style");
  const match = /text-align:(left|center|right)/.exec(style);
  return (match?.[1] as Align) ?? null;
}

const fenceLine = /^[ \t>]*([`~]{3,})[ \t]*$/;

function fenceClosed(token: Token, lines: readonly string[]): boolean {
  const [start, end] = token.map ?? [0, 0];
  if (end - start < 2) return false;
  const closing = fenceLine.exec(lines[end - 1] ?? "");
  const fence = closing?.[1];
  return fence !== undefined && fence[0] === token.markup[0] && fence.length >= token.markup.length;
}

interface Cursor {
  tokens: readonly Token[];
  index: number;
  lines: readonly string[];
}

function blocks(cursor: Cursor, close: string | null): Block[] {
  const out: Block[] = [];
  while (cursor.index < cursor.tokens.length) {
    const token = cursor.tokens[cursor.index++]!;
    if (close !== null && token.type === close) return out;
    switch (token.type) {
      case "display_formula":
        out.push({
          type: "paragraph",
          tight: false,
          children: [{ type: "formula", display: true, value: token.content }],
        });
        break;
      case "paragraph_open": {
        const inline = cursor.tokens[cursor.index++]!;
        cursor.index++;
        out.push({
          type: "paragraph",
          tight: token.hidden,
          children: inlines(inline.children ?? [], true),
        });
        break;
      }
      case "heading_open": {
        const inline = cursor.tokens[cursor.index++]!;
        cursor.index++;
        const level = Number(token.tag.slice(1)) as 1 | 2 | 3 | 4 | 5 | 6;
        out.push({ type: "heading", level, children: inlines(inline.children ?? []) });
        break;
      }
      case "bullet_list_open":
      case "ordered_list_open": {
        const ordered = token.type === "ordered_list_open";
        const items: ListItem[] = [];
        const closeList = ordered ? "ordered_list_close" : "bullet_list_close";
        while (cursor.index < cursor.tokens.length) {
          const next = cursor.tokens[cursor.index++]!;
          if (next.type === closeList) break;
          if (next.type === "list_item_open")
            items.push(taskItem(blocks(cursor, "list_item_close")));
        }
        out.push({ type: "list", ordered, start: Number(token.attrGet("start") ?? 1), items });
        break;
      }
      case "blockquote_open":
        out.push({ type: "blockquote", children: blocks(cursor, "blockquote_close") });
        break;
      case "table_open":
        out.push(table(cursor, cursor.lines.slice(...token.map!).join("\n")));
        break;
      case "hr":
        out.push({ type: "rule" });
        break;
      case "fence": {
        const lang = token.info.trim().split(/\s+/)[0] || null;
        out.push({
          type: "code",
          lang,
          text: token.content,
          closed: fenceClosed(token, cursor.lines),
        });
        break;
      }
      case "code_block":
        out.push({ type: "code", lang: null, text: token.content, closed: true });
        break;
      default:
        // html_block never appears with raw HTML off.
        if (token.content)
          out.push({
            type: "paragraph",
            tight: false,
            children: [{ type: "text", value: token.content }],
          });
    }
  }
  return out;
}

const taskMarker = /^\[([ xX])\](?=[ \t]|$)[ \t]?/;

function taskItem(children: Block[]): ListItem {
  const first = children[0];
  const text = first?.type === "paragraph" ? first.children[0] : undefined;
  if (text?.type === "text") {
    const match = taskMarker.exec(text.value);
    if (match) {
      text.value = text.value.slice(match[0].length);
      if (!text.value && first?.type === "paragraph") first.children.shift();
      return { checked: match[1] !== " ", children };
    }
  }
  return { checked: null, children };
}

function table(cursor: Cursor, source: string): Block {
  const align: Align[] = [];
  const head: Inline[][] = [];
  const rows: Inline[][][] = [];
  let row: Inline[][] | null = null;
  let inHead = false;
  while (cursor.index < cursor.tokens.length) {
    const token = cursor.tokens[cursor.index++]!;
    if (token.type === "table_close") break;
    if (token.type === "thead_open") inHead = true;
    else if (token.type === "thead_close") inHead = false;
    else if (token.type === "tr_open") row = [];
    else if (token.type === "tr_close" && row) {
      if (!inHead) rows.push(row);
      row = null;
    } else if (token.type === "th_open" || token.type === "td_open") {
      if (inHead) align.push(alignOf(token));
      const inline = cursor.tokens[cursor.index];
      const cell = inline?.type === "inline" ? inlines(inline.children ?? []) : [];
      if (inline?.type === "inline") cursor.index++;
      if (inHead) head.push(cell);
      else row?.push(cell);
    }
  }
  return { type: "table", source, align, head, rows };
}

export function parseMarkdown(
  text: string,
  formulas = true,
  streaming = false,
  names?: NamedThreads,
): Block[] {
  const shown = streaming ? withoutHalfLink(text) : text;
  const named = names && namedIn(shown, names);
  const tokens = parser.parse(shown, { formulas, streaming, named });
  // The parser reads any line ending as a new line, and so do the fence checks.
  return blocks({ tokens, index: 0, lines: shown.split(/\r\n?|\n/) }, null);
}
