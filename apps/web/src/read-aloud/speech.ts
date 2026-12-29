import { maxReadAloudTextLength } from "@whaleshark/protocol";
import { parseMarkdown, type Block, type Inline } from "../markdown";

/**
 * One stretch to say, and the block it comes from: the index of the block among those that
 * carry `data-leaf` in the rendered message, in document order.
 */
export interface SpokenUnit {
  text: string;
  leaf: number;
}

const address = /\b(?:https?:\/\/|www\.)\S+/gi;
const isAddress = /\b(?:https?:\/\/|www\.)\S+/i;

function inlineText(nodes: readonly Inline[], conversation = false): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case "formula":
        case "text":
          return node.value;
        case "break":
        case "softbreak":
          return " ";
        case "code":
          if (conversation) return node.value.replace(address, "");
          return node.value.replace(/[^\p{L}\p{N}'\s]+/gu, " ");
        case "link": {
          const words = inlineText(node.children, conversation);
          return words.trim() === node.href || isAddress.test(words) ? "a link" : words;
        }
        case "project":
          return node.isBare ? "a link" : inlineText(node.children, conversation);
        case "image":
          return node.text === node.href ? "" : node.text;
        case "picture":
          return node.text;
        default:
          return inlineText(node.children, conversation);
      }
    })
    .join("");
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
  const say = (text: string) => {
    if (text) units.push({ text, leaf });
    leaf++;
  };
  const walk = (blocks: readonly Block[]) => {
    for (const block of blocks) {
      switch (block.type) {
        case "paragraph":
        case "heading":
          say(sentence(inlineText(block.children, conversation), conversation));
          break;
        case "list":
          for (const item of block.items) walk(item.children);
          break;
        case "blockquote":
          walk(block.children);
          break;
        case "table":
          for (const row of [block.head, ...block.rows])
            if (conversation) say("");
            else
              say(
                sentence(
                  row
                    .map((cell) => plainWords(inlineText(cell)))
                    .filter(Boolean)
                    .join(", "),
                ),
              );
          break;
        case "code":
          say(skipCode ? "" : sentence(block.text.replace(/[^\p{L}\p{N}'.,\s]+/gu, " ")));
          break;
        case "rule":
          break;
      }
    }
  };
  walk(parseMarkdown(markdown));
  return units;
}

type ReadingPart = SpokenUnit & { index: number };

/**
 * Units in groups that fit one reading: each group's text, its units joined by line breaks,
 * within the server's limit. A unit longer than the limit is cut at sentences.
 */
export function readingGroups(
  units: readonly SpokenUnit[],
  limit = maxReadAloudTextLength,
  maxLines = 500,
): ReadingPart[][] {
  const fitted = units.flatMap((unit, index) => {
    if (unit.text.length <= limit) return [{ ...unit, index }];
    const parts: ReadingPart[] = [];
    let rest = unit.text;
    while (rest.length > limit) {
      const window = rest.slice(0, limit);
      const cut = Math.max(window.lastIndexOf(". "), window.lastIndexOf(" "));
      const at = cut > 0 ? cut + 1 : limit;
      parts.push({ text: rest.slice(0, at).trim(), leaf: unit.leaf, index });
      rest = rest.slice(at).trim();
    }
    if (rest) parts.push({ text: rest, leaf: unit.leaf, index });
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
