import { maxSessionQueue } from "@whaleshark/protocol";
import { useCallback, useEffect, useState } from "react";
import { connectionId, useConnection, useSource, type QueueEntry, type Session } from "../sessions";

export interface Queue {
  version?: number;
  entries: readonly QueueEntry[];
  /** Why the last read failed, in the source's words. Null after a read that worked. */
  failure: string | null;
}

const nothing: Queue = { entries: [], failure: null };

type Change = (entries: readonly QueueEntry[]) => readonly QueueEntry[];

/**
 * A read that fails keeps the entries shown. `expect` shows a change at once, until the next read,
 * and `reread` asks for the entries again.
 */
export function useQueue(session: Session) {
  const source = useSource();
  const connection = connectionId(useConnection());
  const [queue, setQueue] = useState<Queue>(nothing);
  const [reads, setReads] = useState(0);
  const { id } = session;
  const { version } = session.queue;
  useEffect(() => {
    if (connection === null) return;
    let current = true;
    void source.queue(id).then((outcome) => {
      if (!current) return;
      setQueue((before) =>
        outcome.ok
          ? { version, entries: outcome.value.slice(0, maxSessionQueue), failure: null }
          : { entries: before.entries, failure: outcome.failure.message },
      );
    });
    return () => {
      current = false;
    };
  }, [source, connection, id, version, reads]);
  const expect = useCallback(
    (change: Change) =>
      setQueue((before) => ({ ...before, entries: change(before.entries).slice() })),
    [],
  );
  const reread = useCallback(() => setReads((count) => count + 1), []);
  return {
    ...(session.queue.count > 0 && session.move?.step !== "done" ? queue : nothing),
    expect,
    reread,
  };
}
