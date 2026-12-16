import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useConnection, type Model, type SessionSource } from "../sessions/data";

export type ModelList =
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "listed"; models: readonly Model[] };

interface ModelStore {
  lists: Map<string, ModelList>;
  latest: Map<string, number>;
  listeners: Set<() => void>;
}

const stores = new WeakMap<SessionSource, ModelStore>();
const loading: ModelList = { status: "loading" };

function storeOf(source: SessionSource): ModelStore {
  let store = stores.get(source);
  if (!store) {
    store = { lists: new Map(), latest: new Map(), listeners: new Set() };
    stores.set(source, store);
  }
  return store;
}

function set(store: ModelStore, agent: string, list: ModelList) {
  store.lists.set(agent, list);
  for (const listener of store.listeners) listener();
}

export function listModels(source: SessionSource, agent: string) {
  const store = storeOf(source);
  const listing = (store.latest.get(agent) ?? 0) + 1;
  store.latest.set(agent, listing);
  if (store.lists.get(agent)?.status !== "listed") set(store, agent, loading);
  void source.listModels(agent).then((outcome) => {
    if (listing !== store.latest.get(agent)) return;
    set(
      store,
      agent,
      outcome.ok
        ? { status: "listed", models: outcome.value }
        : { status: "failed", message: outcome.failure.message },
    );
  });
}

export function useModelList(
  source: SessionSource,
  agent: string,
  offered: boolean,
): { list: ModelList; reload: () => void } {
  const store = storeOf(source);
  const connection = useConnection();
  const connected =
    connection.source === "server" &&
    connection.state.state === "connected" &&
    (!source.forMachine || connection.live)
      ? connection.state.connection
      : null;
  const subscribe = useCallback(
    (listener: () => void) => {
      store.listeners.add(listener);
      return () => {
        store.listeners.delete(listener);
      };
    },
    [store],
  );
  const list = useSyncExternalStore(
    subscribe,
    () => store.lists.get(agent) ?? loading,
    () => store.lists.get(agent) ?? loading,
  );
  const reload = useCallback(() => listModels(source, agent), [source, agent]);
  const away = connection.source === "server" && connected === null;
  useEffect(() => {
    if (offered && !away) listModels(source, agent);
  }, [source, agent, offered, connected, away]);
  return { list, reload };
}
