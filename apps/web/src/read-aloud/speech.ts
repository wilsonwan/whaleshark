import { maxReadAloudTextLength } from "@whaleshark/protocol";
import { parseMarkdown, type Block, type Inline } from "../markdown";

/**
 * One stretch to say, and the block it comes from: the index of the block among those that
 * carry `data-leaf` in the rendered message, in document order.
 */
export interface SpokenUnit {
  text: string;
  leaf: number;
  words?: readonly SpokenWord[];
}

/** UTF-16 ranges in the speech and in the rendered leaf, with exclusive ends. */
export interface SpokenWord {
  start: number;
  end: number;
  renderStart: number;
  renderEnd: number;
}

const address = /\b(?:https?:\/\/|www\.)\S+/gi;
const isAddress = /\b(?:https?:\/\/|www\.)\S+/i;

const wordPattern = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’][\p{L}\p{M}\p{N}]+)*/gu;

const renderedWord = new RegExp(address.source + "|" + wordPattern.source, "giu");

class Passage {
  text = "";
  length = 0;
  starts: number[] = [];
  ends: number[] = [];

  append(value: string, rendered = value.length, alias = false) {
    for (let i = 0; i < value.length; i++) {
      this.starts.push(this.length + (alias ? 0 : i));
      this.ends.push(this.length + (alias ? rendered : i + 1));
    }
    this.text += value;
    this.length += rendered;
  }

  inline(nodes: readonly Inline[], conversation: boolean) {
    for (const node of nodes) {
      switch (node.type) {
        case "text":
        case "formula":
          this.append(node.value);
          break;
        case "break":
          this.append(" ", 0);
          break;
        case "softbreak":
          this.append(" ");
          break;
        case "code":
          this.append(
            conversation
              ? node.value.replace(address, "")
              : node.value.replace(/[^\p{L}\p{N}'\s]/gu, (mark) => " ".repeat(mark.length)),
          );
          break;
        case "image":
          this.append(node.text === node.href ? "" : node.text, node.text.length);
          break;
        case "picture":
          this.append(node.text);
          break;
        case "thread":
          if (node.isNamed) this.length++;
          this.inline(node.children, conversation);
          break;
        case "project":
        case "link": {
          const at = this.text.length;
          const before = this.length;
          this.inline(node.children, conversation);
          const label = this.text.slice(at);
          if (
            node.type === "project"
              ? node.isBare
              : label.trim() === node.href || isAddress.test(label)
          ) {
            const size = this.length - before;
            this.text = this.text.slice(0, at);
            this.starts.length = this.ends.length = at;
            this.length = before;
            this.append("a link", size, true);
          }
          break;
        }
        default:
          this.inline(node.children, conversation);
      }
    }
    return this;
  }

  words(speech: string, base = 0) {
    const words: SpokenWord[] = [];
    const spoken = speech.matchAll(wordPattern);
    const next = (start: number, end: number) => {
      const match = spoken.next().value;
      if (match)
        words.push({
          start: base + match.index,
          end: base + match.index + match[0].length,
          renderStart: this.starts[start]!,
          renderEnd: this.ends[end - 1]!,
        });
    };
    for (const match of this.text.matchAll(renderedWord)) {
      const end = match.index + match[0].length;
      next(match.index, end);
      if (isAddress.test(match[0])) next(match.index, end);
    }
    return words;
  }
}

/** Plain words: no addresses, no Markdown marks, sentence marks kept. */
export function plainWords(text: string): string {
  return text
    .replace(address, "a link")
    .replace(/[*_`~#|<>[\]{}\\^]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sentence(text: string, conversation = false): string {
  const words = conversation
    ? text.replace(address, "a link").replace(/\s+/g, " ").trim()
    : plainWords(text);
  return words && !/[.!?…:;]["')\]]*$/.test(words) ? `${words}.` : words;
}

/**
 * What a reply says, a stretch for each paragraph, heading and, unless skipped, table row and code
 * block, in the order the message shows them.
 */
export function spokenUnits(
  markdown: string,
  skipCode: boolean,
  conversation = false,
): SpokenUnit[] {
  const units: SpokenUnit[] = [];
  let leaf = 0;
  const say = (passage?: Passage) => {
    const text = passage && sentence(passage.text, conversation);
    if (passage && text)
      units.push({ text, leaf, ...(!conversation && { words: passage.words(text) }) });
    leaf++;
  };
  const walk = (blocks: readonly Block[]) => {
    for (const block of blocks) {
      switch (block.type) {
        case "paragraph":
        case "heading":
          say(new Passage().inline(block.children, conversation));
          break;
        case "list":
          for (const item of block.items) walk(item.children);
          break;
        case "blockquote":
          walk(block.children);
          break;
        case "table":
          for (const row of [block.head, ...block.rows]) {
            if (conversation) {
              say();
              continue;
            }
            const words: SpokenWord[] = [];
            let text = "";
            let offset = 0;
            for (const cell of row) {
              const passage = new Passage().inline(cell, false);
              const value = plainWords(passage.text);
              if (value) {
                if (text) text += ", ";
                for (const word of passage.words(value, text.length))
                  words.push({
                    ...word,
                    renderStart: offset + word.renderStart,
                    renderEnd: offset + word.renderEnd,
                  });
                text += value;
              }
              offset += passage.length;
            }
            if (text) units.push({ text: sentence(text), leaf, words });
            leaf++;
          }
          break;
        case "code": {
          const passage = new Passage();
          if (!skipCode)
            passage.append(
              block.text.replace(/[^\p{L}\p{N}'.,\s]/gu, (mark) => " ".repeat(mark.length)),
            );
          say(passage);
          break;
        }
        case "rule":
          break;
      }
    }
  };
  walk(parseMarkdown(markdown));
  return units;
}

type ReadingPart = SpokenUnit & { index: number; offset?: number };
export interface ReadingStart {
  unit: number;
  offset: number;
}

/**
 * Units in groups that fit one reading: each group's text, its units joined by line breaks,
 * within the server's limit. A unit longer than the limit is cut at sentences.
 */
export function readingGroups(
  units: readonly SpokenUnit[],
  limit = maxReadAloudTextLength,
  maxLines = 500,
  start?: ReadingStart,
): ReadingPart[][] {
  const fitted = units.flatMap((unit, index) => {
    if (start && index < start.unit) return [];
    let offset = start?.unit === index ? start.offset : 0;
    const parts: ReadingPart[] = [];
    while (offset < unit.text.length) {
      let end = Math.min(unit.text.length, offset + limit);
      if (end < unit.text.length) {
        const window = unit.text.slice(offset, end);
        const cut = window.lastIndexOf(" ");
        if (cut > 0) end = offset + cut;
        else if (end > offset + 1 && /[\uD800-\uDBFF]/.test(unit.text[end - 1]!)) end--;
      }
      const text = unit.text.slice(offset, end).trimEnd();
      if (text) parts.push({ ...unit, text, index, ...(offset && { offset }) });
      offset = end;
      while (unit.text[offset] === " ") offset++;
    }
    return parts;
  });
  const groups: ReadingPart[][] = [];
  let group: ReadingPart[] = [];
  let length = 0;
  for (const unit of fitted) {
    if (group.length && (length + unit.text.length + 1 > limit || group.length >= maxLines)) {
      groups.push(group);
      group = [];
      length = 0;
    }
    group.push(unit);
    length += unit.text.length + 1;
  }
  if (group.length) groups.push(group);
  return groups;
}
