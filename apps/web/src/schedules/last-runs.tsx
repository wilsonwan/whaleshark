import { useEffect, useMemo } from "react";
import {
  listFamilies,
  runState,
  type RunState,
  type Session,
  useSource,
  useSourceState,
} from "../sessions";
import { whole } from "./Links";
import type { Row, Schedules } from "./source";

/** What the sessions say of the last run of each automation, by the id of the automation. */
export function useLastRuns(rows: readonly Row[]) {
  const sessions = useSourceState()?.sessions;
  return useMemo(() => {
    const tree = listFamilies(sessions);
    const lastRuns = new Map(rows.map((row) => [row.id, row.data.lastRun]));
    const earlier = new Map<string, RunState>();
    const current = new Map<string, RunState>();
    const latest = new Map<string, Session>();
    for (const session of sessions ?? []) {
      const { automation } = session;
      if (!automation) continue;
      const previous = latest.get(automation);
      if (!previous || previous.created < session.created) latest.set(automation, session);
      const last = lastRuns.get(automation);
      const found = last?.outcome === "started" && session.created >= last.at ? current : earlier;
      const state = found.get(automation) !== "needs-you" && runState(session, tree);
      if (state) found.set(automation, state);
    }
    return { earlier, current, latest };
  }, [sessions, rows]);
}

function MissingRun({ store, row }: { store: Schedules; row: Row }) {
  const source = useSource();
  useEffect(() => {
    const controller = new AbortController();
    let release: (() => void) | undefined;
    void store.lastSession(row, controller.signal).then(
      (id) => {
        if (id && !controller.signal.aborted) release = source.showReference(whole(source, id));
      },
      () => {},
    );
    return () => {
      controller.abort();
      release?.();
    };
  }, [source, store, row]);
  return null;
}

/** Brings in the sessions of last runs that are not among `latest`. */
export function MissingRuns({
  store,
  rows,
  latest,
}: {
  store: Schedules;
  rows: readonly Row[];
  latest: ReadonlyMap<string, Session>;
}) {
  return rows.map((row) => {
    const last = row.data.lastRun;
    const session = latest.get(row.id);
    return (
      last?.outcome === "started" &&
      (!session || session.created < last.at) && <MissingRun key={row.id} row={row} store={store} />
    );
  });
}
