import { useMemo, useState, useSyncExternalStore } from "react";
import type { Detail, Row, Schedules } from "../schedules";
import { useSource, type MissionDetail } from "../sessions";
import {
  belongsTo,
  byNextRun,
  sameSessions,
  sessionsOfProject,
  type ProjectSessions,
  type ScheduledItem,
} from "./project-schedules";
import type { useSessionsOf } from "./use";

export interface Scheduled {
  /** In the order in which they run. */
  items: readonly ScheduledItem[];
  /** `reading` and `offline` only while there are no items. */
  state: "read" | "reading" | "offline" | "old";
  /** Whether some could not be read, so that nobody knows whose they are. */
  hasFailed: boolean;
}

const nothing: Scheduled = { items: [], state: "reading", hasFailed: false };

const same = (a: Scheduled, b: Scheduled) =>
  a.state === b.state &&
  a.hasFailed === b.hasFailed &&
  a.items.length === b.items.length &&
  a.items.every(({ row, value }, at) => row === b.items[at]!.row && value === b.items[at]!.value);

/** Reads the automations of one computer for as long as somebody listens, each once. */
export function createScheduledReader(store: Schedules) {
  const listeners = new Set<() => void>();
  /** What was read last, also while newer details come. */
  const kept = new Map<string, Detail>();
  const failed = new Set<Row>();
  /** Whether only an automation that was made just now can be unread. */
  let hasReadAll = false;
  const results = new Map<string, Scheduled>();
  let reading: { controller: AbortController; asked: WeakSet<Row> } | undefined;
  let stopFollowing = () => {};

  function valueOf({ id }: Row) {
    const value = store.known(id);
    if (value) kept.set(id, value);
    return value ?? kept.get(id);
  }
  const hasFailed = (row: Row) => failed.has(row) && !store.known(row.id);

  function look() {
    const { rows, connection, old } = store.snapshot();
    const canAsk = connection !== undefined && !old;
    for (const row of rows.values()) {
      valueOf(row);
      if (!canAsk || !reading || store.known(row.id)) continue;
      if (failed.has(row) || reading.asked.has(row)) continue;
      reading.asked.add(row);
      const { signal } = reading.controller;
      store.detail(row, signal).catch(() => {
        if (signal.aborted || store.snapshot().rows.get(row.id) !== row) return;
        failed.add(row);
        hasReadAll = false;
        announce();
      });
    }
    if (rows.size > 0 && [...rows.values()].every((row) => valueOf(row) && !hasFailed(row)))
      hasReadAll = true;
    announce();
  }

  function announce() {
    for (const listener of listeners) listener();
  }

  function begin() {
    const { rows } = store.snapshot();
    for (const id of kept.keys()) if (!rows.has(id)) kept.delete(id);
    for (const row of failed) if (rows.get(row.id) !== row) failed.delete(row);
    hasReadAll = false;
    reading = { controller: new AbortController(), asked: new WeakSet() };
    stopFollowing = store.subscribe(look);
    look();
  }

  function end() {
    stopFollowing();
    reading?.controller.abort();
    reading = undefined;
  }

  function resultOf(sessions: ProjectSessions): Scheduled {
    const { rows, connection, old } = store.snapshot();
    if (old) return { items: [], state: "old", hasFailed: false };
    const all = [...rows.values()];
    const items = all
      .flatMap((row): ScheduledItem[] => {
        const value = valueOf(row);
        return value && belongsTo(value, sessions) ? [{ row, value }] : [];
      })
      .sort(byNextRun);
    if (connection === undefined)
      return { items, state: items.length ? "read" : "offline", hasFailed: false };
    const isReading =
      !items.length && !hasReadAll && all.some((row) => !valueOf(row) && !failed.has(row));
    if (isReading) return nothing;
    return { items, state: "read", hasFailed: all.some(hasFailed) };
  }

  return {
    /** The automations of a project: the same object for as long as nothing of it changed. */
    of(sessions: ProjectSessions): Scheduled {
      const before = results.get(sessions.project);
      const now = resultOf(sessions);
      if (before && same(before, now)) return before;
      results.set(sessions.project, now);
      return now;
    },
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) begin();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) end();
      };
    },
    /** Asks again for those that could not be read. */
    retry() {
      for (const row of failed) reading?.asked.delete(row);
      failed.clear();
      look();
    },
  };
}
type Reader = ReturnType<typeof createScheduledReader>;

const readers = new WeakMap<Schedules, Reader>();

function readerOf(store: Schedules): Reader {
  const reader = readers.get(store) ?? createScheduledReader(store);
  readers.set(store, reader);
  return reader;
}

type Sessions = ReturnType<typeof useSessionsOf>;

function useProjectSessions(detail: MissionDetail | undefined, sessions: Sessions) {
  const found = useMemo(() => detail && sessionsOfProject(detail, sessions), [detail, sessions]);
  const [before, keep] = useState(found);
  const own = before && found && sameSessions(before, found) ? before : found;
  if (own !== before) keep(own);
  return own;
}

const noStop = () => () => {};

function useOfProject<Value>(
  detail: MissionDetail | undefined,
  sessions: Sessions,
  pick: (scheduled: Scheduled) => Value,
) {
  const store = useSource().schedules;
  const own = useProjectSessions(detail, sessions);
  const reader = store && own && readerOf(store);
  const read = () => pick(reader ? reader.of(own) : nothing);
  const value = useSyncExternalStore(reader?.subscribe ?? noStop, read, read);
  return { value, store, retry: () => reader?.retry() };
}

const hasSome = ({ items }: Scheduled) => items.length > 0;
const whole = (scheduled: Scheduled) => scheduled;

/** Whether the project has an automation. It is looked for once the project itself was read. */
export const useHasScheduled = (detail: MissionDetail | undefined, sessions: Sessions) =>
  useOfProject(detail, sessions, hasSome).value;

/** The automations of a project, with the store that they are in. */
export function useScheduled(detail: MissionDetail, sessions: Sessions) {
  const { value: scheduled, store, retry } = useOfProject(detail, sessions, whole);
  return { scheduled, store, retry };
}
