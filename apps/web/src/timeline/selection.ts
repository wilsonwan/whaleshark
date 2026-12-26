import type { QuoteLink } from "@whaleshark/protocol";
import { createContext } from "react";
import type { Excerpt } from "../composer";

/** Puts words into the message box, or null when it cannot take any. */
export const AskContext = createContext<((excerpt: Excerpt) => void) | null>(null);

export const QuoteAction = createContext<(link: QuoteLink) => (() => void) | null>(() => null);

export interface SelectedWords {
  range: Range;
  excerpt: Excerpt;
}

const bodyAt = (node: Node) =>
  (node instanceof Element ? node : node.parentElement)?.closest("[data-quote-body]") ?? null;

/**
  A press on a word three times also selects the start of what comes next, so a selection may end
  outside the message as long as it holds no words there.
*/
function bodyOf(range: Range) {
  const body = bodyAt(range.startContainer);
  if (!body || body.contains(range.endContainer)) return body;
  const rest = range.cloneRange();
  rest.setStartAfter(body);
  return rest.toString().trim() ? null : body;
}

/** The words of one message that are selected inside `root`. */
export function selectedWords(root: HTMLElement): SelectedWords | null {
  const selection = root.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  const body = bodyOf(range);
  if (!body || !root.contains(body)) return null;
  const text = selection.toString().replace(/^\s*\n|\s+$/g, "");
  if (!text.trim()) return null;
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
