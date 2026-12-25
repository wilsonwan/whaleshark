import { useEffect, useMemo, useReducer, useState, useSyncExternalStore } from "react";
import {
  defaultMachine,
  families,
  ownerOf,
  useSource,
  useSourceState,
  type Session,
  type SessionSource,
} from "../sessions";
import type { ProofItem } from "../timeline";
import type { MissionDetail, MissionRow, Missions } from "../sessions";

export interface MissionStore {
  machine: string;
  store: Missions;
}

export interface ListedMission extends MissionRow {
  machine: string;
}

export function storesOf(source: SessionSource, machines: readonly string[]): MissionStore[] {
  if (!source.forMachine) {
    const state = source.getState();
    const machine = source.machineId ?? defaultMachine(state?.filter, state?.machines);
    return source.missions ? [{ machine, store: source.missions }] : [];
  }
  return machines.flatMap((machine) => {
    const store = source.forMachine!(machine).missions;
    return store ? [{ machine, store }] : [];
  });
}

function useStores(): MissionStore[] {
  const source = useSource();
  const ids = (useSourceState()?.machines ?? []).map((machine) => machine.id).join("\n");
  const stores = useMemo(() => storesOf(source, ids.split("\n").filter(Boolean)), [source, ids]);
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

/** Gives the session with an id of the mission's own computer. */
export function useSessionsOf(machine: string) {
  const source = useSource();
  const sessions = useSourceState()?.sessions;
  return useMemo(() => {
    const byId = new Map(
      (sessions ?? []).filter((row) => row.machine === machine).map((row) => [row.id, row]),
    );
    const whole = (id: string) => (source.forMachine ? `${machine}/${id}` : id);
    return {
      whole,
      get: (id: string | null): Session | undefined =>
        id === null ? undefined : byId.get(whole(id)),
      all: [...byId.values()],
    };
  }, [source, sessions, machine]);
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
