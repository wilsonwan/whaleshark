import { useLayoutEffect, useRef } from "react";
import { clamp } from "../ui/size";
import { WordsBar } from "../ui/WordsBar";

const gap = 8;

/** Where the selected lines are, in pixels from the top of the terminal. */
export interface LinesPlace {
  top: number;
  bottom: number;
}

/** Stands over the selected lines, or under them where there is no room. */
export function LinesBar({
  place,
  copy,
  ask,
}: {
  place: LinesPlace;
  copy: () => Promise<void>;
  ask: (() => void) | null;
}) {
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = bar.current!;
    const room = element.parentElement!.clientHeight;
    const above = place.top - element.offsetHeight - gap;
    const top = above >= gap ? above : place.bottom + gap;
    const lowest = Math.max(gap, room - element.offsetHeight - gap);
    element.style.visibility = place.bottom < 0 || place.top > room ? "hidden" : "visible";
    element.style.top = `${clamp(top, gap, lowest)}px`;
    element.style.right = `${gap * 2}px`;
  }, [place]);
  return <WordsBar ref={bar} copy={copy} ask={ask} />;
}
