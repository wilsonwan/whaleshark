import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

interface Entry {
  id: string;
}

/** The entries with `entry` right before the one with the id, or at the end for null. */
export function moved<T extends Entry>(
  entries: readonly T[],
  entry: T,
  before: string | null,
): readonly T[] {
  const others = entries.filter(({ id }) => id !== entry.id);
  const at = others.findIndex(({ id }) => id === before);
  return others.toSpliced(at === -1 ? others.length : at, 0, entry);
}

interface Held<T> {
  entry: T;
  /** Null for the end. */
  before: string | null;
  /** Where the pointer went down, in the window and in the row. */
  from: { y: number; inRow: number };
  /** Whether it was drawn at a new place, or lifted, yet. */
  isOff: boolean;
}

export interface ReorderOptions<T> {
  /** How far the pointer goes before a press becomes a drag, in pixels. */
  threshold?: number;
  /** Whether the row follows the pointer while its place in the list opens. */
  lifts?: boolean;
  /** Gives the nearest place that the entry may have. */
  place?: (entry: T, before: string | null) => string | null;
  /** How many entries, from the first, can be moved by keys. */
  movable?: number;
}

const rowOf = (list: HTMLElement | null, id: string) =>
  [...(list?.querySelectorAll<HTMLElement>("[data-entry]") ?? [])].find(
    (row) => row.dataset.entry === id,
  );

/** Stops the click that a browser makes of the end of a drag. */
function swallowClick() {
  const stop = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("click", stop, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", stop, { capture: true }));
}

/**
 * The entries in the order a drag shows them, and what starts one or moves an entry by a key. Each
 * row of `list` has the id of its entry in `data-entry`. Escape puts a dragged entry back.
 */
export function useReorder<T extends Entry>(
  entries: readonly T[],
  onMove: (entry: T, before: string | null) => void,
  {
    threshold = 0,
    lifts = false,
    place = (_, before) => before,
    movable = entries.length,
  }: ReorderOptions<T> = {},
) {
  const list = useRef<HTMLUListElement>(null);
  const [dragged, setDragged] = useState<Held<T>>();
  const pointer = useRef(0);
  const stepped = useRef(false);
  const [said, say] = useState("");
  const held = dragged && entries.some(({ id }) => id === dragged.entry.id) ? dragged : undefined;
  const shown = held?.isOff ? moved(entries, held.entry, held.before) : entries;

  const placeAt = (y: number) => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>("[data-entry]") ?? [])];
    const others = rows.filter((row) => row.dataset.entry !== dragged?.entry.id);
    const next = others.find((row) => {
      const { top, height } = row.getBoundingClientRect();
      return y < top + height / 2;
    });
    return next?.dataset.entry ?? null;
  };
  /** Holds the row at the pointer, wherever its place in the list is. */
  const lift = () => {
    if (!lifts || !held?.isOff) return;
    const row = rowOf(list.current, held.entry.id);
    if (!row) return;
    row.style.translate = "";
    const top = row.getBoundingClientRect().top;
    row.style.translate = `0 ${pointer.current - held.from.inRow - top}px`;
  };
  const follow = useEffectEvent((event: PointerEvent) => {
    if (!dragged) return;
    pointer.current = event.clientY;
    if (!dragged.isOff && Math.abs(event.clientY - dragged.from.y) < threshold) return;
    const before = place(dragged.entry, placeAt(event.clientY));
    if (before !== dragged.before || !dragged.isOff)
      setDragged({ ...dragged, before, isOff: true });
    else lift();
  });
  const drop = useEffectEvent((event: PointerEvent) => {
    setDragged(undefined);
    if (held?.isOff && threshold) swallowClick();
    if (!held || event.type !== "pointerup") return;
    if (shown.some((entry, index) => entry.id !== entries[index]!.id))
      onMove(held.entry, held.before);
  });
  const giveUp = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || !held?.isOff) return;
    event.preventDefault();
    event.stopPropagation();
    setDragged(undefined);
    window.addEventListener("pointerup", swallowClick, { once: true });
  });
  const dragging = !!held;
  useEffect(() => {
    if (!dragging) return;
    const move = (event: PointerEvent) => follow(event);
    const end = (event: PointerEvent) => drop(event);
    const key = (event: KeyboardEvent) => giveUp(event);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("keydown", key, true);
    };
  }, [dragging]);
  useLayoutEffect(() => {
    if (!held?.isOff) return;
    const row = rowOf(list.current, held.entry.id);
    row?.scrollIntoView?.({ block: "nearest" });
    lift();
    return () => {
      if (row) row.style.translate = "";
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `lift` reads what this render shows.
  }, [held]);

  useLayoutEffect(() => {
    if (!stepped.current) return;
    stepped.current = false;
    list.current
      ?.querySelector("[data-entry]:focus-within")
      ?.scrollIntoView?.({ block: "nearest" });
  });

  return {
    list,
    shown,
    said,
    dragged: held?.isOff ? held.entry.id : undefined,
    drag: (entry: T, event: { clientY: number }) => {
      const at = entries.findIndex(({ id }) => id === entry.id);
      const top = rowOf(list.current, entry.id)?.getBoundingClientRect().top ?? 0;
      pointer.current = event.clientY;
      setDragged({
        entry,
        before: entries[at + 1]?.id ?? null,
        from: { y: event.clientY, inRow: event.clientY - top },
        isOff: !threshold,
      });
    },
    step: (entry: T, by: -1 | 1) => {
      const at = entries.findIndex(({ id }) => id === entry.id);
      const to = at + by;
      if (to < 0 || to >= movable) return;
      stepped.current = true;
      onMove(entry, entries[by === 1 ? at + 2 : to]?.id ?? null);
      say(`Now ${to + 1} of ${movable}.`);
    },
  };
}
