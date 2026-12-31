import { selectionBody } from "../ui/selection-body";
import type { Excerpt } from "./excerpts";

export interface SelectedWords {
  range: Pick<Range, "getBoundingClientRect">;
  excerpt: Excerpt;
}

/** The words of one message that are selected inside `root`. */
export function selectedWords(root: HTMLElement): SelectedWords | null {
  const selection = root.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  const body = selectionBody(range);
  if (!body || !root.contains(body)) return null;
  const text = selection.toString().replace(/^\s*\n|\s+$/g, "");
  if (!text.trim()) return null;
  const path = body.getAttribute("data-quote-file");
  if (path) {
    const parts = [];
    for (const line of body.querySelectorAll("[data-line]")) {
      if (!range.intersectsNode(line)) continue;
      const part = range.cloneRange();
      if (!line.contains(range.startContainer)) part.setStart(line, 0);
      if (!line.contains(range.endContainer)) part.setEnd(line, line.childNodes.length);
      parts.push({ number: line.getAttribute("data-line"), words: part.toString() });
    }
    const first = parts.find((part) => part.words.trim())?.number;
    const last = parts.findLast((part) => part.words.trim())?.number;
    if (!first || !last) return null;
    return {
      range,
      excerpt: {
        kind: "cited",
        source: `${path}:${first}${last === first ? "" : "-" + last}`,
        text: parts
          .map((part) => part.words)
          .join("\n")
          .replace(/^\s*\n|\s+$/g, ""),
      },
    };
  }
  const source = body.getAttribute("data-quote-body");
  if (source) return { range, excerpt: { kind: "cited", source, text } };
  const answer = body.closest<HTMLElement>("article[data-item][data-answer]");
  const place = answer?.dataset.item && {
    item: answer.dataset.item,
    seq: Number(answer.dataset.answer),
  };
  return {
    range,
    excerpt: { kind: "quote", source: sourceOf(body), text, ...(place && { place }) },
  };
}

export const sourceOf = (body: Element) =>
  body.closest("article")?.getAttribute("aria-label") ?? "the conversation";
