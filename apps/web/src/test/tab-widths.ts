import { onTestFinished, vi } from "vite-plus/test";

const isBar = (element: Element | null) => element?.hasAttribute("data-tab-bar") ?? false;

/** Gives bars of tabs the widths, in pixels, that a browser would lay out. All else has none. */
export function layOutTabs({
  bar,
  buttons = 0,
  tab,
  lacks = 0,
}: {
  bar: number;
  /** What stands beside the tabs in their bar. */
  buttons?: number;
  tab: (tab: HTMLElement) => number;
  /** By how much each label is cut. */
  lacks?: number;
}) {
  const label = 20;
  const widthOf = (element: Element) => {
    if (isBar(element)) return bar - buttons;
    if ([...element.children].some(isBar)) return bar;
    if ([...(element.parentElement?.children ?? [])].some(isBar)) return buttons;
    if (element.hasAttribute("data-tab-label")) return label;
    if (element.parentElement?.hasAttribute("data-tab-label")) return label + lacks;
    const drawn = element.matches("[data-tab-slot]")
      ? element.querySelector<HTMLElement>("[role=tab]")
      : element;
    return drawn instanceof HTMLElement && drawn.role === "tab" ? tab(drawn) : 0;
  };
  const measured = vi
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: Element) {
      return new DOMRect(0, 0, widthOf(this), 0);
    });
  onTestFinished(() => measured.mockRestore());
}
