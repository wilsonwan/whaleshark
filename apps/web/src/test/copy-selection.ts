import { fireEvent } from "@testing-library/react";
import { vi } from "vite-plus/test";

export function copySelection(first: Node, last = first) {
  const range = document.createRange();
  range.setStart(first, 0);
  range.setEnd(last, last.childNodes.length);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const setData = vi.fn();
  fireEvent.copy(document, { clipboardData: { setData } });
  selection.removeAllRanges();
  return setData;
}
