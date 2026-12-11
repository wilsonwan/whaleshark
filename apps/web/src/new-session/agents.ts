import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  noCapabilities,
  useConnection,
  type Agent,
  type AgentCapabilities,
  type SessionSource,
} from "../sessions/data";

export type AgentList =
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "listed"; agents: readonly Agent[] };

/*
  The agents of a source, listed once for every view that needs them: the New session view, and
  the open session's composer, pickers and meter. A command reads them without React.
*/
interface AgentStore {
  list: AgentList;
  /** The agents of the last listing that succeeded, kept while a newer listing is on its way. */
  known: readonly Agent[] | null;
  /** The number of the newest listing. A reply to an older one is dropped. */
  latest: number;
  listeners: Set<() => void>;
}

const stores = new WeakMap<SessionSource, AgentStore>();

function storeOf(source: SessionSource): AgentStore {
  let store = stores.get(source);
  if (!store) {
    store = { list: { status: "loading" }, known: null, latest: 0, listeners: new Set() };
    stores.set(source, store);
  }
  return store;
}

function publish(store: AgentStore, next: Partial<Pick<AgentStore, "list" | "known">>) {
  Object.assign(store, next);
  for (const listener of store.listeners) listener();
}

function listAgents(source: SessionSource) {
  const store = storeOf(source);
  const listing = ++store.latest;
  publish(store, { list: { status: "loading" } });
  void source.listAgents().then((outcome) => {
    if (listing !== store.latest) return;
    if (outcome.ok) {
      publish(store, { list: { status: "listed", agents: outcome.value }, known: outcome.value });
    } else {
      publish(store, { list: { status: "failed", message: outcome.failure.message } });
    }
  });
}

/** The source's agents as the latest listing left them, and a way to list them again. */
export function useAgentList(source: SessionSource): { list: AgentList; reload: () => void } {
  const store = storeOf(source);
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
    () => store.list,
    () => store.list,
  );
  const reload = useCallback(() => listAgents(source), [source]);
  return { list, reload };
}

/**
  Lists the agents when the view that calls it is shown, and again each time the app connects.
  A view that stays drawn as what it shows changes gives that as `shown`.
*/
export function useListAgentsWhenShown(source: SessionSource, shown: string) {
  const connection = useConnection();
  const connected =
    connection.source === "server" && connection.state.state === "connected"
      ? connection.state.connection
      : null;
  useEffect(() => {
    listAgents(source);
  }, [source, shown, connected]);
}

/** An agent of the last listing that succeeded, or null when none has or the agent is not in it. */
export function knownAgent(source: SessionSource, id: string): Agent | null {
  return storeOf(source).known?.find((agent) => agent.id === id) ?? null;
}

/** What the agent offers. Nothing, until a listing has said so. */
export function capabilitiesOf(source: SessionSource, id: string): AgentCapabilities {
  return knownAgent(source, id)?.capabilities ?? noCapabilities;
}

/** Like `knownAgent`, and draws again when a listing changes it. */
export function useKnownAgent(source: SessionSource, id: string): Agent | null {
  useAgentList(source);
  return knownAgent(source, id);
}

/** Like `capabilitiesOf`, and draws again when a listing changes them. */
export function useCapabilities(source: SessionSource, id: string): AgentCapabilities {
  return useKnownAgent(source, id)?.capabilities ?? noCapabilities;
}
