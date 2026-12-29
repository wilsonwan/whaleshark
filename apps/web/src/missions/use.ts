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
import { threadBoard } from "./thread-board";
import { standingsIn, works, type Thread } from "./threads";

export interface ListedMission extends MissionRow {
  machine: string;
  store: Missions;
}

function useStores() {
  const stores = useMachineStores((source) => source.missions);
  const [, changed] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    const stops = stores.map(({ store }) => {
      let shown = store.missions();
      return store.subscribe(() => {
        if (store.missions() === shown) return;
        shown = store.missions();
        changed();
      });
    });
    changed();
    return () => {
      for (const stop of stops) stop();
    };
  }, [stores]);
  return stores;
}

/** A project by its id, on whichever computer it is. Undefined when the app knows none. */
export function useKnownProject(id: string): { machine: string; row: MissionRow } | undefined {
  for (const { machine, store } of useStores()) {
    const row = store.snapshot().rows.get(id);
    if (row) return { machine, row };
  }
  return undefined;
}

export type WaitingSession = Session & { state: "needs-you" };

export const waits = (session: Session): session is WaitingSession =>
  session.state === "needs-you" && session.archivedAt === null;

/** Tells the projects of every computer apart. */
export const keyOf = (machine: string, id: string) => `${machine}/${id}`;

/**
 * The sessions that wait for the person and that a session of a mission started on another
 * computer, by the computer and the id of the mission. The server of the mission does not count them.
 */
export function waitingAway(
  sessions: readonly Session[] = [],
): ReadonlyMap<string, readonly WaitingSession[]> {
  const tree = families(sessions);
  const found = new Map<string, WaitingSession[]>();
  for (const session of sessions) {
    if (session.mission || !waits(session)) continue;
    const owner = ownerOf(session, tree);
    if (owner?.kind !== "mission") continue;
    const key = keyOf(owner.session.machine, owner.id);
    found.set(key, [...(found.get(key) ?? []), session]);
  }
  return found;
}

function useWaitingAway() {
  const sessions = useSourceState()?.sessions;
  return useMemo(() => waitingAway(sessions), [sessions]);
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
        return { ...row, data: { ...row.data, needsYou }, machine, store };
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
  /** Whether its server keeps files for projects. */
  hasLibrary: boolean;
}

const nothing = () => () => {};

/** A mission of the computer whose source is in use. Undefined when that has none with the id. */
export function useMission(id: string): ShownMission | undefined {
  const store = useSource().missions;
  const snapshot = useSyncExternalStore(
    store?.subscribe ?? nothing,
    () => store?.missions(),
    () => store?.missions(),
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
    hasLibrary: snapshot!.hasLibrary,
  };
}

/** A project in a list of them, with how it stands. */
export interface ListedProject extends Project {
  /** How many things wait for the person, on every computer. */
  needsYou: number;
  /** How many of its threads work. */
  working: number;
  /** Whether the coordinator itself works. */
  isCoordinating: boolean;
  /** Its last activity, or when it was archived. */
  active: number;
}

/** The projects of every computer, the newest first, and the computers that can have them. */
export function useProjects() {
  const source = useSource();
  const sessions = useSourceState()?.sessions;
  useProjectActions();
  const { active, archived, machines } = useMissions();
  const standings = standingsIn(sessions ?? noSessions);
  const projects = [...active, ...archived].map((row): ListedProject => {
    const project = projectOf({ source, store: row.store, machine: row.machine, row });
    const { archivedAt, updatedAt, needsYou } = row.data;
    const { coordinator, key } = project;
    const standing = standings.get(key);
    const isActive = archivedAt === null;
    return {
      ...project,
      needsYou,
      working: isActive ? (standing?.working ?? 0) : 0,
      isCoordinating: isActive && !!coordinator && works(coordinator),
      active:
        archivedAt ?? Math.max(updatedAt, coordinator?.lastActivity ?? 0, standing?.active ?? 0),
    };
  });
  return { projects, machines };
}

const noSessions: readonly Session[] = [];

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

/** The threads of a project. One that did not change stays the same object. */
export function useThreads(machine: string, mission: string): readonly Thread[] {
  const board = threadBoard(useSource(), machine, mission);
  return useSyncExternalStore(board.subscribe, board.threads, board.threads);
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
 * What waits in a mission: how much for the person, and whether something is new, besides in the
 * session that is `open`. In an archived mission nothing is new, because nothing there can be
 * marked as seen.
 */
export function useWaitsInMission(machine: string, id: string, open?: string) {
  const shown = useMission(id);
  const away = useWaitingAwayOf(machine, id);
  const whole = useWhole(machine);
  const sessions = useSourceState()?.sessions;
  const data = shown?.row.data;
  const parts = shown?.detail?.parts;
  const hasUnread = useMemo(() => {
    const threads = new Set(parts?.flatMap(({ session }) => (session ? [whole(session)] : [])));
    return !!sessions?.some(
      (row) => row.unread && row.id !== open && row.archivedAt === null && threads.has(row.id),
    );
  }, [parts, sessions, whole, open]);
  return {
    forPerson: (data?.needsYou ?? 0) + away.length,
    hasNews: data?.archivedAt === null && (hasUnread || data.newDecisions > 0),
  };
}
