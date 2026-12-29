import { Component, createRef, type ReactNode } from "react";

/** Something to keep where it is: its place before the change, and what it is after it. */
export interface Kept {
  top: number;
  after: () => Element | undefined;
}

interface Props {
  /** The place is kept each time this changes. */
  change: unknown;
  /**
   * What scrolls, and the things to keep where they are, the most wanted first. The first one that
   * is still there after the change stays in its place. `earlier` is what `change` was.
   */
  find: (box: HTMLElement, earlier: unknown) => { scroller: Element; keep: Kept[] } | null;
  children: ReactNode;
}

type Before = ReturnType<Props["find"]>;

const topOf = (element: Element) => element.getBoundingClientRect().top;

export const keepElement = (element: Element): Kept => ({
  top: topOf(element),
  after: () => (element.isConnected ? element : undefined),
});

/** Keeps what the person reads in its place while something above it grows, shrinks or goes. */
export class SteadyPlace extends Component<Props> {
  #box = createRef<HTMLDivElement>();

  override getSnapshotBeforeUpdate({ change }: Props): Before {
    const box = this.#box.current;
    const found = box && change !== this.props.change ? this.props.find(box, change) : null;
    // At the very top nothing is above what the person reads.
    return found?.scroller.scrollTop ? found : null;
  }

  override componentDidUpdate(_props: Props, _state: unknown, before: Before) {
    for (const { top, after } of before?.keep ?? []) {
      const element = after();
      if (!element) continue;
      before!.scroller.scrollTop += topOf(element) - top;
      return;
    }
  }

  override render() {
    return <div ref={this.#box}>{this.props.children}</div>;
  }
}

/**
 * To keep what is on screen while the diff of a file is read or changes. `box` holds the diff and
 * `item` the whole file in the list. `isEmpty` says that `box` has only the room for a diff.
 */
export function keepReading(
  box: Element,
  item: Element,
  scroller: Element | null,
  isEmpty: boolean,
) {
  if (!scroller) return null;
  const view = scroller.getBoundingClientRect();
  const { top, bottom } = box.getBoundingClientRect();
  if (top >= view.top) return null;
  const next = item.nextElementSibling;
  if (bottom <= (isEmpty ? view.top + view.height / 2 : view.top))
    return next && { scroller, keep: [keepElement(next)] };
  const { top: place, after } =
    next && topOf(next) < view.bottom ? keepElement(next) : { top: view.top, after: () => item };
  const endsAbove = () => box.getBoundingClientRect().bottom <= view.top;
  return {
    scroller,
    keep: [
      ...keepUniqueLinesInView(box, view),
      { top: place, after: () => (endsAbove() ? after() : undefined) },
    ],
  };
}

function linesOf(box: Element) {
  const lines = new Map<string, Element[]>();
  for (const line of box.querySelectorAll("[data-line]:not([aria-hidden])")) {
    const code = line.lastElementChild?.textContent ?? "";
    const same = lines.get(code);
    if (same) same.push(line);
    else lines.set(code, [line]);
  }
  return lines;
}

function keepUniqueLinesInView(box: Element, view: DOMRect): Kept[] {
  let now: ReturnType<typeof linesOf> | undefined;
  return [...linesOf(box)].flatMap(([code, [line, another]]) => {
    const { top, bottom } = line!.getBoundingClientRect();
    if (another || bottom <= view.top || top >= view.bottom) return [];
    const after = () => {
      const [same, more] = (now ??= linesOf(box)).get(code) ?? [];
      return more ? undefined : same;
    };
    return [{ top, after }];
  });
}
