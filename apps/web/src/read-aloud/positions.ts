import type { ReadingStart, SpokenUnit, SpokenWord } from "./speech";

const answers = new WeakMap<HTMLElement, string>();

export function registerAnswer(article: HTMLElement, text: string) {
  answers.set(article, text);
  return () => {
    answers.delete(article);
  };
}

export function selectedAnswer(range: Range) {
  const node = range.startContainer;
  const article = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(
    "article[data-answer]",
  );
  const body = article?.querySelector("[data-body]");
  if (!article || !body?.contains(node) || !body.contains(range.endContainer)) return;
  const text = answers.get(article);
  if (text && article.dataset.item) return { article, item: article.dataset.item, text };
}

export function wordRange(block: Element, word: SpokenWord) {
  const nodes = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let at = 0;
  for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
    const next = at + (node.textContent?.length ?? 0);
    if (at <= word.renderStart && word.renderStart < next)
      range.setStart(node, word.renderStart - at);
    if (word.renderEnd <= next) {
      range.setEnd(node, word.renderEnd - at);
      return range;
    }
    at = next;
  }
}

function offsetIn(block: Element, node: Node, offset: number) {
  const range = document.createRange();
  range.selectNodeContents(block);
  range.setEnd(node, offset);
  return range.toString().length;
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
      ? offsetIn(block, range.endContainer, range.endOffset)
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
