import { GripVertical } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { IconButton } from "../ui/IconButton";

interface Movable<Id extends string> {
  id: Id;
  name: string;
}

/**
 * Moves the entries of a list by dragging or with Up and Down. The first children of `list` are the
 * rows of the entries, in their order; rows after them stay where they are. `said` is for a screen
 * reader.
 */
export function useMoving<Id extends string>(
  entries: readonly Movable<Id>[],
  onMove: (id: Id, target: Id) => void,
) {
  const list = useRef<HTMLUListElement>(null);
  const [dragged, drag] = useState<Id>();
  const [said, say] = useState("");
  const move = (id: Id, to: number) => {
    const entry = entries.find((other) => other.id === id);
    const target = entries[to];
    if (!entry || !target || target.id === id) return;
    onMove(id, target.id);
    say(`${entry.name} is now ${to + 1} of ${entries.length}.`);
  };
  const placeAt = (y: number) => {
    const rows = [...(list.current?.children ?? [])].slice(0, entries.length);
    const at = rows.findIndex((row) => y < row.getBoundingClientRect().bottom);
    return at === -1 ? rows.length - 1 : at;
  };
  const follow = useEffectEvent((event: PointerEvent) => {
    if (dragged !== undefined) move(dragged, placeAt(event.clientY));
  });
  useEffect(() => {
    if (dragged === undefined) return;
    const stop = () => drag(undefined);
    const listen = (event: PointerEvent) => follow(event);
    window.addEventListener("pointermove", listen);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    return () => {
      window.removeEventListener("pointermove", listen);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
  }, [dragged]);
  const grip = ({ id, name }: Movable<Id>, index: number) => (
    <IconButton
      label={`Move ${name}, ${index + 1} of ${entries.length}`}
      tooltip="Drag, or press Up or Down"
      icon={<GripVertical />}
      className="cursor-grab touch-none active:cursor-grabbing"
      onKeyDown={(event) => {
        const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
        if (!by) return;
        event.preventDefault();
        move(id, index + by);
      }}
      onPointerDown={(event) => {
        if (event.button === 0) drag(id);
      }}
    />
  );
  return { list, dragged, said, grip };
}
