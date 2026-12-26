import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { moved, type QueueEntry } from "../sessions";

/** The entries in the order a drag shows them, and what starts one or moves an entry by a key. */
export function useReorder(
  entries: readonly QueueEntry[],
  onMove: (entry: QueueEntry, before: string | null) => void,
) {
  const list = useRef<HTMLUListElement>(null);
  const [dragged, setDragged] = useState<{ entry: QueueEntry; before: string | null }>();
  const stepped = useRef(false);
  const [said, say] = useState("");
  const held = dragged && entries.some(({ id }) => id === dragged.entry.id) ? dragged : undefined;
  const shown = held ? moved(entries, held.entry, held.before) : entries;

  const placeAt = (y: number) => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>("[data-entry]") ?? [])];
    const others = rows.filter((row) => row.dataset.entry !== dragged?.entry.id);
    const next = others.find((row) => {
      const { top, height } = row.getBoundingClientRect();
      return y < top + height / 2;
    });
    return next?.dataset.entry ?? null;
  };
  const follow = useEffectEvent((event: PointerEvent) => {
    if (!dragged) return;
    const before = placeAt(event.clientY);
    if (before !== dragged.before) setDragged({ ...dragged, before });
  });
  const drop = useEffectEvent((event: PointerEvent) => {
    setDragged(undefined);
    if (!held || event.type !== "pointerup") return;
    if (shown.some((entry, index) => entry !== entries[index])) onMove(held.entry, held.before);
  });
  const dragging = !!held;
  useEffect(() => {
    if (!dragging) return;
    const move = (event: PointerEvent) => follow(event);
    const end = (event: PointerEvent) => drop(event);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, [dragging]);
  useEffect(() => {
    if (!held) return;
    const row = list.current?.querySelector(`[data-entry="${held.entry.id}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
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
    dragged: held?.entry.id,
    drag: (entry: QueueEntry) => {
      const after = entries[entries.indexOf(entry) + 1];
      setDragged({ entry, before: after?.id ?? null });
    },
    step: (entry: QueueEntry, by: -1 | 1) => {
      const at = entries.indexOf(entry);
      const to = at + by;
      if (to < 0 || to >= entries.length) return;
      stepped.current = true;
      onMove(entry, entries[by === 1 ? at + 2 : to]?.id ?? null);
      say(`Now ${to + 1} of ${entries.length}.`);
    },
  };
}
