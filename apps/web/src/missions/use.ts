import { useCallback, useEffect, useMemo, useReducer, useState, useSyncExternalStore } from "react";
import {
  useMachineStores,
  families,
  ownerOf,
  useFromSource,
  useSource,
  useSourceState,
  type Session,
} from "../sessions";
import type { ProofItem } from "../timeline";
import type { MissionDetail, MissionRow, Missions } from "../sessions";
import { coordinatorOf, projectOf, useProjectActions, type Project } from "./acts";
import { threadsOf, type Thread } from "./threads";

export interface ListedMission extends MissionRow {
  machine: string;
}

function useStores() {
  const stores = useMachineStores((source) => source.missions);
  const [, changed] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    const stops = stores.map(({ store }) => store.subscribe(changed));
    changed();
    return () => {
      for (const stop of stops) stop();
    };
  }, [stores]);
  return stores;
}

export type WaitingSession = Session & { state: "needs-you" };

export const waits = (session: Session): session is WaitingSession =>
  session.state === "needs-you" && session.archivedAt === null;

const keyOf = (machine: string, id: string) => `${machine}/${id}`;

/**
 * The sessions that wait for the person and that a session of a mission started on another
 * computer, by the computer and the id of the mission. The server of the mission does not count them.
 */
function useWaitingAway(): ReadonlyMap<string, readonly WaitingSession[]> {
  const sessions = useSourceState()?.sessions;
  return useMemo(() => {
    const tree = families(sessions);
    const found = new Map<string, WaitingSession[]>();
    for (const session of sessions ?? []) {
      if (session.mission || !waits(session)) continue;
      const owner = ownerOf(session, tree);
      if (owner?.kind !== "mission") continue;
      const key = keyOf(owner.session.machine, owner.id);
      found.set(key, [...(found.get(key) ?? []), session]);
    }
    return found;
  }, [sessions]);
}

const none: readonly WaitingSession[] = [];

export const useWaitingAwayOf = (machine: string, id: string) =>
  useWaitingAway().get(keyOf(machine, id)) ?? none;

/** The missions of every connection, the newest first, and the connections that can have them. */
export function useMissions() {
  const stores = useStores();
  const away = useWaitingAway();
  const missions = stores
    .flatMap(({ machine, store }): ListedMission[] =>
      [...store.snapshot().rows.values()].map((row) => {
        const needsYou = row.data.needsYou + (away.get(keyOf(machine, row.id))?.length ?? 0);
        return { ...row, data: { ...row.data, needsYou }, machine };
      }),
    )
    .sort((a, b) => b.data.createdAt - a.data.createdAt);
  return {
    active: missions.filter(({ data }) => data.archivedAt === null),
    archived: missions.filter(({ data }) => data.archivedAt !== null),
    machines: stores
      .filter(({ store }) => store.snapshot().supported)
      .map(({ machine }) => machine),
  };
}

export interface ShownMission {
  store: Missions;
  row: MissionRow;
  /** Undefined while it was not read yet. */
  detail: MissionDetail | undefined;
  failure: string | undefined;
  offline: boolean;
}

const nothing = () => () => {};

/** A mission of the computer whose source is in use. Undefined when that has none with the id. */
export function useMission(id: string): ShownMission | undefined {
  const store = useSource().missions;
  const snapshot = useSyncExternalStore(
    store?.subscribe ?? nothing,
    () => store?.snapshot(),
    () => store?.snapshot(),
  );
  useEffect(() => store?.follow(id), [store, id]);
  const row = snapshot?.rows.get(id);
  if (!store || !row) return undefined;
  return {
    store,
    row,
    detail: store.known(id),
    failure: store.failure(id),
    offline: snapshot!.connection === undefined,
  };
}

/** A project of the source in use, for its menu and its name. Undefined when it has none with the id. */
export function useProject(machine: string, id: string): Project | undefined {
  const source = useSource();
  useProjectActions();
  const shown = useMission(id);
  useFromSource(() => coordinatorOf(source, machine, shown?.row.data.session));
  return shown && projectOf({ source, store: shown.store, machine, row: shown.row });
}

/** Gives the id that a session of the computer has among those of every computer. */
function useWhole(machine: string) {
  const source = useSource();
  return useCallback(
    (id: string) => (source.forMachine ? `${machine}/${id}` : id),
    [source, machine],
  );
}

/** Gives the session with an id of the mission's own computer. */
export function useSessionsOf(machine: string) {
  const whole = useWhole(machine);
  const sessions = useSourceState()?.sessions;
  return useMemo(() => {
    const byId = new Map(
      (sessions ?? []).filter((row) => row.machine === machine).map((row) => [row.id, row]),
    );
    return {
      machine,
      whole,
      get: (id: string | null): Session | undefined =>
        id === null ? undefined : byId.get(whole(id)),
      all: [...byId.values()],
    };
  }, [whole, sessions, machine]);
}

/** The threads of a mission. One that did not change stays the same object. */
export function useThreads(detail: MissionDetail, machine: string): readonly Thread[] {
  const state = useSourceState();
  const whole = useWhole(machine);
  const { sessions, projects } = state ?? {};
  const isRead =
    projects?.some((row) => row.machine === machine) ||
    sessions?.some((row) => row.machine === machine);
  const [before, keep] = useState<readonly Thread[]>([]);
  const threads = useMemo(() => {
    const { mission, parts, asks } = detail;
    const rows = isRead ? sessions : undefined;
    return threadsOf({ mission, parts, asks, machine, whole, sessions: rows }, before);
  }, [detail, machine, whole, sessions, isRead, before]);
  if (threads !== before) keep(threads);
  return threads;
}

/** The card of finished work that an item is, when it is among the newest of its session. */
export function useShownWork(
  session: string | undefined,
  item: string | null,
): ProofItem | undefined {
  const source = useSource();
  const [found, setFound] = useState<ProofItem>();
  useEffect(() => {
    if (session === undefined || item === null) return;
    let isCurrent = true;
    source.fetchTimeline(session).then(
      ({ items }) => {
        const card = items.find(({ id }) => id === item);
        if (isCurrent && card?.kind === "proof") setFound(card);
      },
      () => {},
    );
    return () => {
      isCurrent = false;
    };
  }, [source, session, item]);
  return found?.id === item ? found : undefined;
}

/** Whether the computer whose source is in use has the mission. */
export function useHasMission(id: string | null): boolean {
  const store = useSource().missions;
  const has = () => id !== null && !!store?.snapshot().rows.has(id);
  return useSyncExternalStore(store?.subscribe ?? nothing, has, has);
}

/**
 * What waits in a mission: how much for the person, and whether something is new. In an archived
 * mission nothing is, because nothing there can be marked as seen.
 */
export function useWaitsInMission(machine: string, id: string) {
  const shown = useMission(id);
  const away = useWaitingAwayOf(machine, id);
  const whole = useWhole(machine);
  const sessions = useSourceState()?.sessions;
  const data = shown?.row.data;
  const parts = shown?.detail?.parts;
  const hasUnread = useMemo(() => {
    const threads = new Set(parts?.flatMap(({ session }) => (session ? [whole(session)] : [])));
    return !!sessions?.some((row) => row.unread && row.archivedAt === null && threads.has(row.id));
  }, [parts, sessions, whole]);
  return {
    forPerson: (data?.needsYou ?? 0) + away.length,
    hasNews: data?.archivedAt === null && (hasUnread || data.newDecisions > 0),
  };
}
