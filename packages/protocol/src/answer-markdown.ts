import MarkdownIt, { type MarkdownIt as Parser, type Token } from "markdown-it";
import { linkedFile, namedPieces } from "./file-names.ts";
import { displayFormula, inlineFormula } from "./formulas.ts";
import { mediaTypeFor } from "./media.ts";

export function createAnswerMarkdown() {
  const parser = new MarkdownIt("default", { html: false, linkify: true, typographer: false });
  parser.inline.ruler.before("escape", "formula", inlineFormula);
  parser.block.ruler.before("fence", "display_formula", displayFormula, { alt: ["paragraph"] });
  parser.linkify.set({ fuzzyLink: true, fuzzyEmail: true });
  // Linkify can wrap part of a path like /tmp/q&a.md. Let text_join reunite it with the path.
  parser.core.ruler.before("text_join", "bare_domains", ({ tokens }) => {
    for (const block of tokens) {
      if (block.type !== "inline" || !block.children) continue;
      let bare = false;
      block.children = block.children.filter((token, index, children) => {
        if (token.markup !== "linkify") return true;
        if (token.type === "link_open") {
          const text = children[index + 1]?.content ?? "";
          bare =
            !String(token.attrGet("href") ?? "").startsWith("mailto:") &&
            !/^(?:[a-z][a-z0-9+.-]*:|www\.)/i.test(text);
        }
        return !bare;
      });
    }
  });
  parser.validateLink = () => true;
  const normalizeLink = parser.normalizeLink.bind(parser);
  // Local files and pictures use the address before URL normalization.
  parser.normalizeLink = (address) => address;
  return { parser, normalizeLink };
}

export function fileDestination(token: Token) {
  if (token.type === "link_open") return linkedFile(String(token.attrGet("href") ?? ""));
  if (token.type !== "image") return null;
  const file = linkedFile(String(token.attrGet("src") ?? ""));
  return file && mediaTypeFor(file.name) ? file : null;
}

let reader: Parser | undefined;

export function answerNamesFile(text: string, path: string) {
  reader ??= createAnswerMarkdown().parser;
  for (const block of reader.parse(text, { formulas: true })) {
    if (block.type !== "inline" || !block.children) continue;
    let caption = false;
    for (const token of block.children) {
      if (caption) {
        if (token.type === "link_close") caption = false;
        continue;
      }
      if (token.type === "link_open" || token.type === "image") {
        if (fileDestination(token)?.name === path) return true;
        caption = token.type === "link_open";
      } else if (token.type === "text" || token.type === "code_inline") {
        const pieces = namedPieces(token.content, token.type === "code_inline");
        if (pieces.some((piece) => piece.file?.name === path)) return true;
      }
    }
  }
  return false;
}
