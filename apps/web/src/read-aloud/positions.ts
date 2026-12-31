import { selectionBody } from "../ui/selection-body";
import type { ReadingStart, SpokenUnit, SpokenWord } from "./speech";

const answers = new WeakMap<HTMLElement, string>();

export function registerAnswer(article: HTMLElement, text: string) {
  answers.set(article, text);
  return () => {
    answers.delete(article);
  };
}

export function selectedAnswer(range: Range) {
  const body = selectionBody(range);
  if (!body?.hasAttribute("data-body")) return;
  const article = body.closest<HTMLElement>("article[data-answer]");
  if (!article) return;
  const text = answers.get(article);
  if (text && article.dataset.item) return { article, item: article.dataset.item, text };
}

function* renderedNodes(block: Element): Generator<Text | HTMLElement> {
  for (const node of block.childNodes) {
    if (
      node instanceof Text ||
      (node instanceof HTMLElement && node.hasAttribute("data-reading-length"))
    )
      yield node;
    else if (node instanceof Element) yield* renderedNodes(node);
  }
}

function renderedLength(node: Text | HTMLElement) {
  return node instanceof Text ? node.length : Number(node.dataset.readingLength);
}

export function wordRange(block: Element, word: SpokenWord) {
  const range = document.createRange();
  let at = 0;
  for (const node of renderedNodes(block)) {
    const next = at + renderedLength(node);
    if (at <= word.renderStart && word.renderStart < next) {
      if (node instanceof Text) range.setStart(node, word.renderStart - at);
      else range.setStartBefore(node);
    }
    if (word.renderEnd <= next) {
      if (node instanceof Text) range.setEnd(node, word.renderEnd - at);
      else range.setEndAfter(node);
      return range;
    }
    at = next;
  }
}

function offsetIn(block: Element, node: Node, offset: number, end = false) {
  const range = document.createRange();
  range.selectNodeContents(block);
  range.setEnd(node, offset);
  let length = 0;
  for (const part of renderedNodes(block)) {
    if (part === node && part instanceof Text) return length + offset;
    if (!range.intersectsNode(part)) break;
    if (part.contains(node) && !end) break;
    length += renderedLength(part);
  }
  return length;
}

export function selectedStart(
  article: HTMLElement,
  units: readonly SpokenUnit[],
  range: Range,
): ReadingStart | undefined {
  const blocks = article.querySelectorAll("[data-body] [data-leaf]");
  for (const [unit, passage] of units.entries()) {
    const block = blocks[passage.leaf];
    if (!block || !range.intersectsNode(block)) continue;
    const start = block.contains(range.startContainer)
      ? offsetIn(block, range.startContainer, range.startOffset)
      : 0;
    const end = block.contains(range.endContainer)
      ? offsetIn(block, range.endContainer, range.endOffset, true)
      : Infinity;
    const word = passage.words?.find((word) => word.renderEnd > start && word.renderStart < end);
    if (word) return { unit, offset: word.start };
  }
}

export function pointedWord(article: HTMLElement, units: readonly SpokenUnit[], event: MouseEvent) {
  if (
    !(event.target instanceof Element) ||
    event.target.closest(
      "a,button,input,textarea,select,summary,[role=button],[role=link],[contenteditable]",
    )
  )
    return;
  const block = event.target.closest("[data-leaf]");
  if (!block || !article.contains(block)) return;
  const leaf = [...article.querySelectorAll("[data-body] [data-leaf]")].indexOf(block);
  const unit = units.findIndex((part) => part.leaf === leaf);
  const words = units[unit]?.words;
  if (!words) return;
  const { clientX: x, clientY: y } = event;
  const caret = document.caretPositionFromPoint?.(x, y);
  const fallback = caret ? null : document.caretRangeFromPoint?.(x, y);
  const node = caret?.offsetNode ?? fallback?.startContainer;
  if (!node || !block.contains(node)) return;
  const at = offsetIn(block, node, caret?.offset ?? fallback!.startOffset);
  for (const word of words) {
    if (word.renderStart > at) break;
    if (word.renderEnd < at) continue;
    const range = wordRange(block, word);
    if (!range) continue;
    const rects = range.getClientRects?.();
    if (
      rects &&
      ![...rects].some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)
    )
      continue;
    return { range, start: { unit, offset: word.start } };
  }
}
