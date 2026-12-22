import { useLayoutEffect, useRef, useState } from "react";

const gap = 4;
const menuWidth = 32;

export interface Fitting {
  /** What each tab takes, or undefined while it was not measured. */
  widths: readonly (number | undefined)[];
  active: number;
  room: number;
}

/**
  Says which tabs show. When they do not all fit, the active one always does, and the first
  others as far as the room goes beside the menu that holds the rest. A tab that was not measured
  shows, so that it can be.
*/
export function fittingTabs({ widths, active, room }: Fitting): boolean[] {
  const total = widths.reduce<number>((sum, width) => sum + (width ?? 0) + gap, -gap);
  if (room <= 0 || total <= room) return widths.map(() => true);
  let left = room - menuWidth - gap - (widths[active] ?? 0);
  let full = false;
  return widths.map((width, index) => {
    if (index === active || width === undefined) return true;
    left -= width + gap;
    full ||= left < 0;
    return !full;
  });
}

const widestTab = 240;

/** The width a slot takes when nothing squeezes its tab. */
function naturalWidth(slot: HTMLElement) {
  const tab = slot.querySelector<HTMLElement>("[role=tab]");
  const label = tab?.lastElementChild;
  if (!tab || !label) return slot.offsetWidth;
  const cut = label.scrollWidth - label.clientWidth;
  return slot.offsetWidth - tab.offsetWidth + Math.min(widestTab, tab.offsetWidth + cut);
}

/** Measures the elements marked `data-tab-slot` in the bar and says which of the tabs fit. */
export function useFittingTabs(names: readonly string[], active: number, enabled: boolean) {
  const bar = useRef<HTMLDivElement>(null);
  const beside = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  const [known, setKnown] = useState<ReadonlyMap<string, number>>(new Map());
  const keys = names.map((name, index) => (index === active ? "active " : "") + name);
  const measure = useRef(() => {});
  useLayoutEffect(() => {
    measure.current = () => {
      if (!enabled || !bar.current) return;
      const after = beside.current?.offsetWidth ?? 0;
      setRoom(bar.current.clientWidth - (after > 0 ? after + gap : 0));
      const measured = new Map<string, number>();
      for (const slot of bar.current.querySelectorAll<HTMLElement>("[data-tab-slot]"))
        measured.set(slot.dataset.tabSlot!, naturalWidth(slot));
      setKnown((before) => {
        const resized = [...measured].some(
          ([key, width]) =>
            before.has(key) && !key.startsWith("active ") && before.get(key) !== width,
        );
        if (resized) return measured;
        if ([...measured].every(([key, width]) => before.get(key) === width)) return before;
        return new Map([...before, ...measured]);
      });
    };
    measure.current();
  });
  useLayoutEffect(() => {
    if (!enabled || !bar.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure.current());
    observer.observe(bar.current);
    return () => observer.disconnect();
  }, [enabled]);
  const shown = enabled
    ? fittingTabs({ widths: keys.map((key) => known.get(key)), active, room })
    : names.map(() => true);
  return { bar, beside, keys, shown };
}
