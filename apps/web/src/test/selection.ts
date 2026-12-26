import { fireEvent } from "@testing-library/react";

export function markWords(first: Element, last = first) {
  const range = document.createRange();
  range.getBoundingClientRect = () => new DOMRect();
  range.setStart(first, 0);
  range.setEnd(last, last.childNodes.length);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  fireEvent(document, new Event("selectionchange"));
}
