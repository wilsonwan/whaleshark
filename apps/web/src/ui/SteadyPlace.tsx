import { Component, createRef, type ReactNode } from "react";

interface Props {
  /** The place is kept each time this changes. */
  change: unknown;
  /**
   * What scrolls, and the elements to keep where they are, the most wanted first. The first one that
   * is still there after the change stays in its place.
   */
  find: (box: HTMLElement) => { scroller: Element; keep: readonly Element[] } | null;
  children: ReactNode;
}

type Before = { scroller: Element; tops: { element: Element; top: number }[] } | null;

const topOf = (element: Element) => element.getBoundingClientRect().top;

/** Keeps what the person reads in its place while something above it grows, shrinks or goes. */
export class SteadyPlace extends Component<Props> {
  #box = createRef<HTMLDivElement>();

  override getSnapshotBeforeUpdate(before: Props): Before {
    const box = this.#box.current;
    const found = box && before.change !== this.props.change ? this.props.find(box) : null;
    // At the very top nothing is above what the person reads.
    if (!found?.scroller.scrollTop) return null;
    return {
      scroller: found.scroller,
      tops: found.keep.map((element) => ({ element, top: topOf(element) })),
    };
  }

  override componentDidUpdate(_props: Props, _state: unknown, before: Before) {
    const kept = before?.tops.find(({ element }) => element.isConnected);
    if (before && kept) before.scroller.scrollTop += topOf(kept.element) - kept.top;
  }

  override render() {
    return <div ref={this.#box}>{this.props.children}</div>;
  }
}

/** To keep what follows `item` in its place, when the start of `item` is above the view. */
export function keepNext(item: Element | null, scroller: Element | null | undefined) {
  const next = item?.nextElementSibling;
  if (!next || !scroller) return null;
  const { top } = scroller.getBoundingClientRect();
  return topOf(item) < top ? { scroller, keep: [next] } : null;
}
