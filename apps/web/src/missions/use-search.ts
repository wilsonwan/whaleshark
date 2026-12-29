import { useMemo, useState, useSyncExternalStore } from "react";
import {
  type Missions,
  type Session,
  type SourceState,
  titlesOnly,
  useMachineStores,
  useSource,
} from "../sessions";
import { indexMissions, type MissionIndex } from "./search";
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
