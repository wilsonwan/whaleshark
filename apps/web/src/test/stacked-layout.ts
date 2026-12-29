import { vi } from "vite-plus/test";

export const lineHeight = 20;
export const headerHeight = 40;

function ownHeight(element: Element) {
  if (element.matches("[data-line]")) return lineHeight;
  if (element.matches("[aria-expanded]")) return headerHeight;
  const room = element instanceof HTMLElement && element.style.minBlockSize;
  return room ? Number.parseFloat(room) * 16 : 0;
}

const withHeight = "[data-line], [aria-expanded], [style]";

const isBefore = (one: Element, other: Element) =>
  !!(one.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING);

/**
 * Puts the lines of code, the headers of files and the rooms for diffs in `scroller` below each
 * other, as jsdom has no layout. A test that calls this restores the mocks afterwards.
 */
export function stackLayout(scroller: Element, viewHeight: number) {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (!scroller.contains(this)) return new DOMRect();
    if (this === scroller) return new DOMRect(0, 0, 0, viewHeight);
    let top = -scroller.scrollTop;
    let height = 0;
    for (const element of scroller.querySelectorAll(withHeight)) {
      if (this.contains(element)) height += ownHeight(element);
      else if (isBefore(element, this) && !element.contains(this)) top += ownHeight(element);
    }
    return new DOMRect(0, top, 0, height);
  });
}
