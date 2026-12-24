import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Excerpt } from "../composer";
import { WordsBar } from "../ui/WordsBar";
import { selectedWords, type SelectedWords } from "./selection";

const gap = 8;

const between = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(value, Math.max(low, high)));

/** What can be done with the words selected in `root`. It stands in the parent of `root`. */
export function SelectionBar({
  root,
  ask,
  askAside,
}: {
  root: HTMLElement | null;
  ask: ((excerpt: Excerpt) => void) | null;
  /** Asks in the side chat of the session. */
  askAside?: ((excerpt: Excerpt) => void) | undefined;
}) {
  const [selected, setSelected] = useState<SelectedWords | null>(null);
  const bar = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!root) return;
    let pressed = false;
    const read = () => {
      if (pressed) return;
      setSelected(selectedWords(root));
    };
    const down = (event: PointerEvent) => {
      pressed = event.pointerType !== "touch" && event.button === 0;
    };
    const up = () => {
      pressed = false;
      read();
    };
    document.addEventListener("selectionchange", read);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", up);
    return () => {
      document.removeEventListener("selectionchange", read);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", up);
    };
  }, [root]);

  const place = useCallback(() => {
    const element = bar.current;
    if (!element || !root || !selected) return;
    const words = selected.range.getBoundingClientRect();
    const view = root.getBoundingClientRect();
    const { width, height } = element.getBoundingClientRect();
    const above = words.top - height - gap;
    const below = words.bottom + gap;
    const top = above >= view.top + gap ? above : below;
    const lowest = view.bottom - height - gap;
    const left = words.left + (words.width - width) / 2;
    element.style.visibility =
      words.bottom < view.top || words.top > view.bottom ? "hidden" : "visible";
    element.style.top = `${between(top, view.top + gap, lowest) - view.top + root.offsetTop}px`;
    element.style.left = `${between(left, view.left + gap, view.right - width - gap) - view.left + root.offsetLeft}px`;
  }, [root, selected]);
  useLayoutEffect(place, [place]);
  useEffect(() => {
    if (!root || !selected) return;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(root);
    root.addEventListener("scroll", place, { passive: true });
    return () => {
      observer?.disconnect();
      root.removeEventListener("scroll", place);
    };
  }, [root, selected, place]);

  if (!selected) return null;
  const { excerpt } = selected;
  async function copy() {
    await navigator.clipboard.writeText(excerpt.text);
    document.getSelection()?.removeAllRanges();
    setSelected(null);
  }
  const then = (act: ((excerpt: Excerpt) => void) | null | undefined) =>
    act &&
    (() => {
      document.getSelection()?.removeAllRanges();
      setSelected(null);
      act(excerpt);
    });
  return (
    <WordsBar key={excerpt.text} ref={bar} copy={copy} ask={then(ask)} askAside={then(askAside)} />
  );
}
