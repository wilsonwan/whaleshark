import { queueRestoreMs } from "@whaleshark/protocol";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  mayHaveArrived,
  ready,
  type SessionSource,
  type Outcome,
  type QueueEntry,
  type Removed,
  removedFrom,
} from "../sessions";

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
        if (!outcome.ok && !mayHaveArrived(outcome.failure)) drop(entry.id);
      });
    },
  };
}

export function waitForQueue(source: SessionSource) {
  if (ready(source.getConnection())) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const finish = (connected: boolean) => {
      stop();
      clearTimeout(timer);
      resolve(connected);
    };
    const stop = source.subscribeConnection(() => {
      if (ready(source.getConnection())) finish(true);
    });
    const timer = setTimeout(() => finish(false), queueRestoreMs);
  });
}

export async function inConversation(source: SessionSource, session: string, entry: QueueEntry) {
  let before: number | undefined;
  try {
    for (;;) {
      const { items, hasOlder } = await source.fetchTimeline(session, before);
      if (items.some((item) => item.kind === "user" && item.id === entry.id)) return true;
      const first = items[0];
      if (
        !hasOlder ||
        !first ||
        first.time < entry.at ||
        (before !== undefined && first.seq >= before)
      )
        return false;
      before = first.seq;
    }
  } catch {
    return false;
  }
}

/** Calls `end` after `time` in milliseconds, not counting the time that `held` is true. */
export function useUndoTime(held: boolean, end: () => void, time = undoTime) {
  const left = useRef(time);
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
