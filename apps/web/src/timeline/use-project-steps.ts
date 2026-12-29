import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { type ChatThreads, modeWithSteps, useProjectChat } from "../missions";
import type { PlacedRow } from "./card-places";
import type { TimelineItem } from "./model";
import { type FailureFacts, placesOfSteps, withFailures } from "./project-steps";
import type { Mode } from "./reader";
import { nextRow, rowBelow, rowsOf } from "./rows-on-page";

/** Whether the person wants a conversation without its steps, which only the chat of a project can be. */
export function useHidesSteps(chat: ChatThreads | null) {
  const { steps } = useProjectChat();
  return chat !== null && !steps;
}

/** The rows with a line for what failed for good, while the steps that say it are hidden. */
export function useFailures(
  rows: readonly PlacedRow[],
  items: readonly TimelineItem[],
  isHidden: boolean,
  { active, hasNewer, foldedBefore }: FailureFacts,
) {
  const before = useRef<readonly PlacedRow[]>([]);
  const all = useMemo(
    () =>
      isHidden
        ? withFailures(rows, items, { active, hasNewer, foldedBefore }, before.current)
        : rows,
    [rows, items, isHidden, active, hasNewer, foldedBefore],
  );
  useLayoutEffect(() => {
    before.current = all;
  }, [all]);
  return all;
}

interface Pin {
  /** What the steps are when the pin holds. */
  isHidden: boolean;
  element: Element;
  /** How far it is to stand below the top of the view. */
  offset: number;
  /** An entry that is still found when the element was drawn anew. */
  entry: { seq: number; offset: number } | null;
}

function rowAtOrAfter(column: Element | null, seq: number) {
  for (const row of rowsOf(column)) {
    const at = row.getAttribute("data-seq") ?? row.getAttribute("data-pulls-at");
    if (at !== null && Number(at) >= seq) return row;
  }
}

/**
 * Hides and shows steps one drawing after it was asked for, so that it can note before what stands
 * at the top of the view, which stays there. A step at the top that goes gives its place to the
 * next row that stays.
 */
export function useStepsInPlace(
  chat: ChatThreads | null,
  given: Mode,
  items: readonly TimelineItem[],
  view: RefObject<HTMLElement | null>,
  column: RefObject<HTMLElement | null>,
) {
  const wanted = useHidesSteps(chat);
  const [isHidden, setHidden] = useState(wanted);
  const pin = useRef<Pin | null>(null);
  useLayoutEffect(() => {
    if (wanted === isHidden) return;
    pin.current = view.current && pinTop(view.current, column.current, items, wanted);
    setHidden(wanted);
  }, [wanted, isHidden, items, view, column]);
  /** Puts back what stood at the top. Returns whether the steps just came or went. */
  const restore = useCallback(() => {
    const held = pin.current;
    if (!held || !view.current || held.isHidden !== isHidden) return false;
    pin.current = null;
    const isThere = held.element.isConnected;
    const element = isThere
      ? held.element
      : held.entry && rowAtOrAfter(column.current, held.entry.seq);
    if (!element) return true;
    const offset = isThere ? held.offset : held.entry!.offset;
    const { top, height } = element.getBoundingClientRect();
    const wantedTop = view.current.getBoundingClientRect().top + Math.max(offset, -height);
    if (Math.abs(top - wantedTop) >= 0.5) view.current.scrollTop += top - wantedTop;
    return true;
  }, [isHidden, view, column]);
  return { isHidden, mode: chat === null || isHidden ? given : modeWithSteps(given), restore };
}

function pinTop(
  view: HTMLElement,
  column: HTMLElement | null,
  items: readonly TimelineItem[],
  isHidden: boolean,
): Pin | null {
  const top = view.getBoundingClientRect().top;
  const steps = placesOfSteps(items);
  const goes = (row: Element) =>
    row.hasAttribute("data-step") || steps.has(Number(row.getAttribute("data-seq") ?? NaN));
  const first = rowBelow(column, top);
  let stays: Element | null | undefined = first;
  while (stays && goes(stays)) stays = nextRow(stays);
  if (!first || !stays) return null;
  const element = (stays === first && stays.querySelector("[data-body]")) || stays;
  const own = element.getBoundingClientRect().top - top;
  const offset = stays === first ? own : Math.max(0, first.getBoundingClientRect().top - top);
  let entry: Element | null | undefined = stays;
  while (entry && !entry.hasAttribute("data-seq")) entry = nextRow(entry);
  return {
    isHidden,
    element,
    offset,
    entry: entry
      ? {
          seq: Number(entry.getAttribute("data-seq")),
          offset: offset + entry.getBoundingClientRect().top - top - own,
        }
      : null,
  };
}
