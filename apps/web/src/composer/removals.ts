import { useEffect, useEffectEvent, useRef, useState } from "react";
import { type Outcome, type QueueEntry, type Removed, removedFrom } from "../sessions";

/** How long a removed message can be put back from its row. */
export const undoTime = 6000;

export interface Removal extends Removed {
  /** Resolves once the server removed the message, or refused to. */
  removed: Promise<Outcome<void>>;
}

/** The messages removed a moment ago, whose rows still offer Undo. The last removed is last. */
export function useRemovals() {
  const [removals, setRemovals] = useState<readonly Removal[]>([]);
  const drop = (id: string) =>
    setRemovals((all) => all.filter((removal) => removal.entry.id !== id));
  return {
    removals,
    drop,
    add: (entries: readonly QueueEntry[], entry: QueueEntry, removed: Promise<Outcome<void>>) => {
      setRemovals((all) => [...all, { ...removedFrom(entries, entry), removed }]);
      void removed.then((outcome) => {
        if (!outcome.ok) drop(entry.id);
      });
    },
  };
}

/** Calls `end` after `undoTime`, not counting the time that `held` is true. */
export function useUndoTime(held: boolean, end: () => void) {
  const left = useRef(undoTime);
  const onEnd = useEffectEvent(end);
  useEffect(() => {
    if (held) return;
    const since = performance.now();
    const timer = setTimeout(() => onEnd(), left.current);
    return () => {
      clearTimeout(timer);
      left.current = Math.max(1000, left.current - (performance.now() - since));
    };
  }, [held]);
}
