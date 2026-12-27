import type { ModelsRefresh } from "@whaleshark/protocol";
import { useCallback, useEffect, useEffectEvent, useSyncExternalStore } from "react";
import { useConnection, type Model, type SessionSource, type SetupEvent } from "../sessions";
import { refreshAgents } from "./agents";

export type ModelList = (
  | { status: "loading" }
  | { status: "failed"; message: string }
  /** `outdated` says that the models could not be read again since. */
  | { status: "listed"; models: readonly Model[]; outdated?: boolean }
) & { inspection?: { reading: number; failure?: string } };

interface ModelStore {
  lists: Map<string, ModelList>;
  /** The number of the last reading that was asked for, and of the last that answered. */
  asked: Map<string, number>;
  answered: Map<string, number>;
  subscribe: (listener: () => void) => () => void;
  listeners: Set<() => void>;
  /** Counts the changes of `lists`. */
  version: number;
}

const stores = new WeakMap<SessionSource, ModelStore>();
const loading: ModelList = { status: "loading" };

function storeOf(source: SessionSource): ModelStore {
  const known = stores.get(source);
  if (known) return known;
  let unfollow = () => {};
  const listeners = new Set<() => void>();
  const store: ModelStore = {
    lists: new Map(),
    asked: new Map(),
    answered: new Map(),
    listeners,
    version: 0,
    subscribe(listener) {
      if (listeners.size === 0) unfollow = source.subscribeSetup((event) => follow(source, event));
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) unfollow();
      };
    },
  };
  stores.set(source, store);
  return store;
}

/** The agent whose sign-in, program or settings the event says have changed. */
function changedAgent(event: SetupEvent) {
  if (event.name === "agents.modelsChanged") return event.data.agent;
  if (event.name === "agents.setupChanged" && event.data.run.state !== "running")
    return event.data.run.agent;
}

function follow(source: SessionSource, event: SetupEvent) {
  const agent = changedAgent(event);
  if (agent === undefined) return;
  void refreshAgents(source);
  if (storeOf(source).lists.has(agent)) void listModels(source, agent);
}

function set(store: ModelStore, agent: string, list: ModelList) {
  store.lists.set(agent, list);
  store.version++;
  for (const listener of store.listeners) listener();
}

/** Reads the models again. A list that is there stays until the new one comes, or if none does. */
export function listModels(source: SessionSource, agent: string, refresh?: ModelsRefresh) {
  const store = storeOf(source);
  const reading = (store.asked.get(agent) ?? 0) + 1;
  store.asked.set(agent, reading);
  const prior = store.lists.get(agent);
  if (refresh === "now" || prior?.status !== "listed")
    set(store, agent, {
      ...(prior?.status === "listed" ? prior : loading),
      inspection: refresh === "now" ? { reading } : prior?.inspection,
    });
  const answer = refresh ? source.listModels(agent, refresh) : source.listModels(agent);
  return answer.then((outcome) => {
    const list = store.lists.get(agent) ?? loading;
    const inspection =
      list.inspection?.reading === reading && !outcome.ok
        ? { reading, failure: outcome.failure.message }
        : list.inspection;
    const shown = list.status === "listed" ? list : undefined;
    if (outcome.ok) {
      if (reading < (store.answered.get(agent) ?? 0)) return;
      store.answered.set(agent, reading);
      const same = shown && JSON.stringify(shown.models) === JSON.stringify(outcome.value);
      if (same && !shown.outdated) return;
      set(store, agent, {
        status: "listed",
        models: same ? shown.models : outcome.value,
        inspection,
      });
    } else if (reading === store.asked.get(agent)) {
      set(store, agent, {
        ...(shown
          ? { ...shown, outdated: true }
          : { status: "failed" as const, message: outcome.failure.message }),
        inspection,
      });
    } else if (inspection !== list.inspection) set(store, agent, { ...list, inspection });
  });
}

/** With `offered`, it reads the models when it is first shown, on a new connection, and after a change. */
export function useModelList(
  source: SessionSource,
  agent: string,
  offered: boolean,
  refresh?: ModelsRefresh,
): { list: ModelList; reload: () => void } {
  const store = storeOf(source);
  const connection = useConnection();
  const connected =
    connection.source === "server" &&
    connection.state.state === "connected" &&
    (!source.forMachine || connection.live)
      ? connection.state.connection
      : null;
  const list = useSyncExternalStore(
    store.subscribe,
    () => store.lists.get(agent) ?? loading,
    () => store.lists.get(agent) ?? loading,
  );
  const reload = useCallback(() => void listModels(source, agent), [source, agent]);
  const away = connection.source === "server" && connected === null;
  useEffect(() => {
    if (offered && !away) void listModels(source, agent, refresh);
  }, [source, agent, offered, connected, away, refresh]);
  return { list, reload };
}

/** The model lists of several agents, read again each time they become wanted. */
export function useModelLists(
  source: SessionSource,
  agents: readonly string[],
  wanted: boolean,
): (agent: string) => ModelList {
  const store = storeOf(source);
  const read = () => store.version;
  useSyncExternalStore(store.subscribe, read, read);
  const ask = useEffectEvent(() => {
    for (const agent of agents) void listModels(source, agent, "recent");
  });
  const names = agents.join(" ");
  useEffect(() => {
    if (wanted) ask();
  }, [source, names, wanted]);
  return (agent) => store.lists.get(agent) ?? loading;
}
