import { useLayoutEffect, useRef, type RefObject } from "react";
import { cx } from "../ui/classes";
import type { Active } from "./dictate";
import type { Draft } from "./drafts";
import { liveTextOf, wholeText, type LiveText } from "./live-words";

/**
  Shows the text over its field, with the live words in a quieter colour. The field must hold the
  same text in no colour, and `className` must give both the same type and padding.
*/
export function LiveWords({
  live: { before, settled, tentative, after },
  mirror,
  className,
}: {
  live: LiveText;
  mirror: RefObject<HTMLDivElement | null>;
  className: string;
}) {
  return (
    <div
      ref={mirror}
      aria-hidden
      data-live-words
      className={cx(
        "pointer-events-none absolute inset-0 overflow-y-auto wrap-break-word whitespace-pre-wrap",
        className,
      )}
    >
      {before}
      <span className="text-muted">{settled}</span>
      <span data-live-end className="text-subtle">
        {tentative}
      </span>
      {after}
    </div>
  );
}

function follow(field: HTMLElement, shown: HTMLElement) {
  const end = shown.querySelector<HTMLElement>("[data-live-end]")!;
  const bottom = end.offsetTop + end.offsetHeight;
  if (bottom > field.scrollTop + field.clientHeight) field.scrollTop = bottom - field.clientHeight;
  shown.scrollTop = field.scrollTop;
}

/**
  What a field shows while a dictation writes in it. The newest live words stay in view, and when
  they go without being written, the field gets back the selection they stood in.
*/
export function useLiveWords(
  field: RefObject<HTMLTextAreaElement | null>,
  state: Pick<ReturnType<Draft["read"]>, "text" | "insertion" | "dictation">,
) {
  const { text, insertion, dictation } = state;
  const live = liveTextOf(state);
  const value = live ? wholeText(live) : text;
  const mirror = useRef<HTMLDivElement>(null);
  const scroll = useRef<number>(undefined);
  const selection = useRef<Active["selection"]>(undefined);
  const current = dictation && "selection" in dictation ? dictation.selection : undefined;
  const dictating = !!dictation;
  useLayoutEffect(() => {
    if (current) selection.current = current;
    const element = field.current;
    if (!element) return;
    if (scroll.current !== undefined) element.scrollTop = scroll.current;
    if (mirror.current) {
      follow(element, mirror.current);
      scroll.current = element.scrollTop;
      return;
    }
    const kept = selection.current;
    if (scroll.current !== undefined && !insertion && kept?.text === text)
      element.setSelectionRange(kept.start, kept.end);
    if (dictating) return;
    scroll.current = undefined;
    selection.current = undefined;
  }, [field, value, text, insertion, current, dictating]);
  return {
    live,
    value,
    mirror,
    onScroll: () => {
      if (mirror.current && field.current) mirror.current.scrollTop = field.current.scrollTop;
    },
  };
}
