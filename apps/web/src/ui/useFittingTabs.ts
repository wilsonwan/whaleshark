import { useLayoutEffect, useRef, useState } from "react";

const gap = 4;
const menuWidth = 32;

export interface Fitting {
  /** What each tab takes, or undefined while it was not measured. */
  widths: readonly (number | undefined)[];
  active: number;
  room: number;
}

const totalOf = (widths: Fitting["widths"], more = 0) =>
  widths.reduce<number>((sum, width) => sum + (width ?? 0) + more + gap, -gap);

/**
  Says which tabs show. When they do not all fit, the active one always does, and the first
  others as far as the room goes beside the menu that holds the rest. A tab that was not measured
  shows, so that it can be.
*/
export function fittingTabs({ widths, active, room }: Fitting): boolean[] {
  if (room <= 0 || totalOf(widths) <= room) return widths.map(() => true);
  let left = room - menuWidth - gap - (widths[active] ?? 0);
  let full = false;
  return widths.map((width, index) => {
    if (index === active || width === undefined) return true;
    left -= width + gap;
    full ||= left < 0;
    return !full;
  });
}

/** How the tabs share the bar with its buttons, from the most room to the least. */
export type BarLook = "icons" | "words" | "own line";

export interface BarRoom {
  /** What each tab takes without its icon. */
  widths: Fitting["widths"];
  /** What its icon adds to a tab. */
  icon: number;
  /** What the tabs may take beside the buttons, and on a line of their own. */
  beside: number;
  own: number;
}

/**
  Says how the tabs share the bar with its buttons. All it asks for is the same whatever it said
  before, so a bar cannot swing between two looks.
*/
export function barLook({ widths, icon, beside, own }: BarRoom): BarLook {
  if (own <= 0 || totalOf(widths, icon) <= beside) return "icons";
  return totalOf(widths) <= beside ? "words" : "own line";
}

const widestTab = 240;
/** Below this width, in rem, a bar shows dots in place of numbers. */
const shortBelow = 20;

const widthOf = (element: Element | null | undefined) =>
  element?.getBoundingClientRect().width ?? 0;
const pixels = (length: string) => parseFloat(length) || 0;
/** Browsers lay out in 64ths or 60ths of a pixel, so less than a hundredth is only noise. */
const wholePixels = (width: number) => Math.ceil(Math.round(width * 100) / 100);

/** What the icon of a tab adds to it, and what it adds while it may be hidden. */
function iconWidths(tab: HTMLElement | null) {
  const icon = tab?.querySelector(":scope > svg");
  if (!tab || !icon) return { full: 0, drawn: 0 };
  const style = getComputedStyle(icon);
  const full = pixels(style.width) + pixels(getComputedStyle(tab).columnGap);
  return { full, drawn: style.display === "none" ? 0 : full };
}

/** The width a slot takes when nothing squeezes the label of its tab. */
function naturalWidth(slot: HTMLElement, tab: HTMLElement | null) {
  const label = tab?.querySelector("[data-tab-label]");
  if (!tab || !label) return widthOf(slot);
  const natural = widthOf(tab) - widthOf(label) + widthOf(label.firstElementChild);
  return widthOf(slot) - widthOf(tab) + Math.min(widestTab, natural);
}

interface Room {
  /** What the tabs have now. */
  now: number;
  beside: number;
  own: number;
  icon: number;
  isShort: boolean;
}

/** What there is for the tabs beside the buttons, and on a line of their own. */
function roomIn(whole: HTMLElement, bar: HTMLElement, after: HTMLElement | null) {
  const { paddingLeft, paddingRight } = getComputedStyle(whole);
  const line = widthOf(whole) - pixels(paddingLeft) - pixels(paddingRight);
  const others = [...whole.children].filter((child) => child !== bar);
  const buttons = others.reduce((sum, child) => sum + widthOf(child) + gap, 0);
  const taken = widthOf(after);
  const kept = taken > 0 ? taken + gap : 0;
  return {
    now: Math.floor(widthOf(bar) - kept),
    beside: Math.floor(line - buttons - kept),
    own: Math.floor(line - kept),
  };
}

const isSame = (a: Room, b: Room) =>
  a.now === b.now &&
  a.beside === b.beside &&
  a.own === b.own &&
  a.icon === b.icon &&
  a.isShort === b.isShort;

/**
  Measures the elements marked `data-tab-slot` in the bar and says which of the tabs fit. With
  `ownLine` the tabs first give up their icons and then share no line with the buttons in `whole`,
  before one of them goes.
*/
export function useFittingTabs(
  tabs: readonly { value: string; count?: { number: number } | undefined }[],
  active: number,
  enabled: boolean,
  ownLine: boolean,
) {
  const whole = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const after = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<Room>({ now: 0, beside: 0, own: 0, icon: 0, isShort: false });
  const [known, setKnown] = useState<ReadonlyMap<string, number>>(new Map());
  const keys = tabs.map(({ value, count }, index) => {
    const counted = count ? ` ${room.isShort ? "dot" : count.number}` : "";
    return (index === active ? "active " : "") + value + counted;
  });
  const measure = useRef(() => {});
  useLayoutEffect(() => {
    measure.current = () => {
      if (!enabled || !whole.current || !bar.current || !widthOf(whole.current)) return;
      let icon = 0;
      const measured = new Map<string, number>();
      for (const slot of bar.current.querySelectorAll<HTMLElement>("[data-tab-slot]")) {
        const tab = slot.querySelector<HTMLElement>("[role=tab]");
        const { full, drawn } = ownLine ? iconWidths(tab) : { full: 0, drawn: 0 };
        icon = Math.max(icon, full);
        measured.set(slot.dataset.tabSlot!, wholePixels(naturalWidth(slot, tab) - drawn));
      }
      const rem = pixels(getComputedStyle(document.documentElement).fontSize) || 16;
      const next = {
        ...roomIn(whole.current, bar.current, after.current),
        icon: wholePixels(icon),
        isShort: widthOf(whole.current) < shortBelow * rem,
      };
      setRoom((before) => (isSame(before, next) ? before : next));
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
    if (!enabled || !whole.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure.current());
    observer.observe(whole.current);
    for (const child of whole.current.children) observer.observe(child);
    return () => observer.disconnect();
  }, [enabled]);
  const widths = keys.map((key) => known.get(key));
  const look = ownLine ? barLook({ ...room, widths }) : undefined;
  const shown =
    enabled && (!look || look === "own line")
      ? fittingTabs({ widths, active, room: look ? room.own : room.now })
      : tabs.map(() => true);
  return { whole, bar, after, keys, shown, look, isShort: room.isShort };
}
