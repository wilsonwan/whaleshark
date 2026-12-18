import { maxSessionQueue } from "@whaleshark/protocol";
import { useEffect, useState } from "react";
import { useSource, type QueueEntry } from "../sessions/data";
import type { Session } from "../sessions/model";

export interface Queue {
  entries: readonly QueueEntry[];
  /** Why the last read failed, in the source's words. Null after a read that worked. */
  failure: string | null;
}

const nothing: Queue = { entries: [], failure: null };

/** A read that fails keeps the entries shown. */
export function useQueue(session: Session): Queue {
  const source = useSource();
  const [queue, setQueue] = useState<Queue>(nothing);
  const { id } = session;
  const { version } = session.queue;
  useEffect(() => {
    let current = true;
    void source.queue(id).then((outcome) => {
      if (!current) return;
      setQueue((before) =>
        outcome.ok
          ? { entries: outcome.value.slice(0, maxSessionQueue), failure: null }
          : { entries: before.entries, failure: outcome.failure.message },
      );
    });
    return () => {
      current = false;
    };
  }, [source, id, version]);
  return session.queue.count > 0 ? queue : nothing;
}
