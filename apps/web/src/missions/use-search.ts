import type { MissionPart } from "@whaleshark/protocol";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { View } from "../history";
import {
  families,
  type Missions,
  ownerOf,
  type Session,
  type SourceState,
  titlesOnly,
  useMachineStores,
  useSource,
} from "../sessions";
import { byAge, indexMissions, type KnownMission, type MissionIndex, readWithin } from "./search";
import { threadsOf } from "./threads";
import { keyOf } from "./use";

/** The value while the condition holds, and the last one of that time afterwards. */
function useWhile<T>(condition: boolean, value: T): T | undefined {
  const [held, hold] = useState<T>();
  if (condition && held !== value) hold(() => value);
  return condition ? value : held;
}

type Stores = readonly { machine: string; store: Missions }[];

/** Reads the projects of several computers as one value that stays the same until one changes. */
function shelvesOf(stores: Stores) {
  const read = () =>
    stores.map(({ machine, store }) => ({
      machine,
      store,
      ...store.snapshot(),
      now: store.snapshot(),
    }));
  let shelves = read();
  return {
    subscribe(this: void, listener: () => void) {
      const stops = stores.map(({ store }) => store.subscribe(listener));
      return () => {
        for (const stop of stops) stop();
      };
    },
    read(this: void) {
      if (shelves.some(({ store, now }) => store.snapshot() !== now)) shelves = read();
      return shelves;
    },
  };
}

const idle = () => () => {};

export interface MissionSearch {
  /** The project with its computer, as the app knows it now. */
  shelves: ReturnType<ReturnType<typeof shelvesOf>["read"]>;
  /** Undefined until something is searched for. */
  index: MissionIndex | undefined;
  /** Gives the id that a session of a computer has among those of every computer. */
  whole: (machine: string, id: string) => string;
  sessions: readonly Session[];
  titlesOnly: ReadonlySet<string>;
}

const noSessions: readonly Session[] = [];

/**
 * What the search knows of the projects. Nothing is read while it is closed, and the projects are
 * prepared for searching only while they are needed.
 */
export function useMissionSearch(
  state: SourceState | undefined,
  isOpen: boolean,
  isNeeded: boolean,
): MissionSearch {
  const isWhole = !!useSource().forMachine;
  const stores = useMachineStores((source) => source.missions);
  const store = useMemo(() => shelvesOf(stores), [stores]);
  const shelves = useWhile(
    isOpen,
    useSyncExternalStore(isOpen ? store.subscribe : idle, store.read, store.read),
  );
  const needed = useWhile(isOpen, isNeeded);
  const sessions = useWhile(isOpen, state?.sessions);
  const folders = useWhile(isOpen, state?.projects);
  const machines = useWhile(isOpen, state?.machines);
  const whole = useMemo(
    () => (machine: string, id: string) => (isWhole ? keyOf(machine, id) : id),
    [isWhole],
  );
  const known = useMemo(
    () => ({ sessions: sessions ?? noSessions, titlesOnly: titlesOnly(machines ?? []), whole }),
    [sessions, machines, whole],
  );
  const index = useMemo(
    () =>
      needed && shelves ? indexMissions({ ...known, shelves, folders: folders ?? [] }) : undefined,
    [needed, shelves, known, folders],
  );
  return useMemo(() => ({ ...known, shelves: shelves ?? [], index }), [known, shelves, index]);
}

/** The project that a view shows, or that the session in it belongs to, by its key. */
export function missionIn(view: View, sessions: readonly Session[] | undefined) {
  if (view.kind === "mission") return keyOf(view.machine, view.id);
  if (view.kind !== "session") return undefined;
  const tree = families(sessions);
  const session = tree.directory.get(view.id);
  const owner = session && ownerOf(session, tree);
  return owner?.kind === "mission" ? keyOf(owner.session.machine, owner.id) : undefined;
}

/** The projects to choose from: the one on the screen, then the last active, then archived ones. */
export function missionChoices(
  { missions }: MissionIndex,
  onScreen: string | undefined,
  machine?: string | null,
): KnownMission[] {
  return [...missions.values()]
    .filter((mission) => !machine || mission.machine === machine)
    .sort((a, b) => Number(b.key === onScreen) - Number(a.key === onScreen) || byAge(a, b));
}

/** The parts as far as they are known by their sessions, until the project was read. */
function partsOf(index: MissionIndex, mission: KnownMission, prefix: string): MissionPart[] {
  return index.threads
    .filter((thread) => thread.mission.key === mission.key && !thread.look)
    .map(({ id, name, opens, active }) => ({
      id,
      title: name,
      detail: "",
      state: "working",
      note: "",
      session: opens && opens.slice(prefix.length),
      pullRequests: [],
      updatedAt: active,
    }));
}

export interface MissionWithin {
  /** Undefined when the computer that is shown has no project with the id. */
  mission: KnownMission | undefined;
  threads: ReturnType<typeof readWithin>;
  isRead: boolean;
  isAway: boolean;
  failure: string | undefined;
}

/** One project to search in. It is read from its computer for as long as the search is open. */
export function useMissionWithin(
  { shelves, index, sessions, titlesOnly: titles, whole }: MissionSearch,
  place: { machine: string; id: string } | null,
  isOpen: boolean,
): MissionWithin {
  const machine = place?.machine ?? "";
  const id = place?.id ?? "";
  const shelf = shelves.find((one) => one.machine === machine);
  const store = shelf?.store;
  useEffect(() => (isOpen && id ? store?.follow(id) : undefined), [store, id, isOpen]);
  const mission = index?.missions.get(keyOf(machine, id));
  const detail = store?.known(id);
  const named = shelf?.threads;
  const threads = useMemo(() => {
    if (!index || !mission) return [];
    const prefix = whole(machine, "");
    const { chat, archivedAt } = mission;
    const known = {
      mission: { id, session: chat && chat.slice(prefix.length), archivedAt },
      parts: partsOf(index, mission, prefix),
      asks: [],
    };
    const all = threadsOf({
      ...(detail ?? known),
      machine,
      whole: (session) => whole(machine, session),
      sessions: sessions.some((row) => row.machine === machine) ? sessions : undefined,
      ...(named && { named }),
    });
    return readWithin(all, mission, { sessions, titlesOnly: titles, whole });
  }, [index, mission, detail, named, machine, id, sessions, titles, whole]);
  return {
    mission,
    threads,
    isRead: !!detail,
    isAway: !shelf || shelf.connection === undefined,
    failure: store?.failure(id),
  };
}
