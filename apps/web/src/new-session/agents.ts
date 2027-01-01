import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { agentUpdateChecksFeature, folderAgentsFeature } from "@whaleshark/protocol";
import { folderAgentEnabled, offeredAgents } from "../agents/preferences";
import { newSessionKey } from "./memory";
import {
  hasFeature,
  noCapabilities,
  useConnection,
  useFromSource,
  type Agent,
  type AgentCapabilities,
  type SessionSource,
} from "../sessions";

export type AgentList =
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "listed"; agents: readonly Agent[]; folder?: boolean };

interface AgentStore {
  machine: string | null;
  list: AgentList;
  check?: "checking" | "unavailable";
  known: { agents: readonly Agent[]; connection: number | null } | null;
  latest: number;
  answer?: Promise<void>;
  listeners: Set<() => void>;
}

const stores = new WeakMap<SessionSource, AgentStore>();
const followed = new WeakSet<SessionSource>();

/** Lists the agents of a source again when the person's choices for them change on its computer. */
function followDetails(source: SessionSource) {
  if (followed.has(source)) return;
  followed.add(source);
  const read = () => {
    const settings = source.getState()?.settings;
    return settings && JSON.stringify([settings.agentDetails, settings.checkAgentUpdates]);
  };
  let last = read();
  source.subscribe(() => {
    const details = read();
    if (details === last || details === null) return;
    const isFirst = last === undefined || last === null;
    last = details;
    if (!isFirst && storeOf(source).known) void relistAgents(source, false, true, true);
  });
}

function storeOf(source: SessionSource): AgentStore {
  let store = stores.get(source);
  const status = source.getConnection();
  const machine = status.source === "server" ? status.state.machine : "";
  if (store?.machine !== machine) {
    store = { machine, list: { status: "loading" }, known: null, latest: 0, listeners: new Set() };
    stores.set(source, store);
    followDetails(source);
  }
  return store;
}

function publish(store: AgentStore, next: Partial<Pick<AgentStore, "list" | "known" | "check">>) {
  Object.assign(store, next);
  for (const listener of store.listeners) listener();
}

function connectionOf(source: SessionSource) {
  const status = source.getConnection();
  return status.source === "server" && status.state.state === "connected"
    ? status.state.connection
    : null;
}

export function ensureAgents(source: SessionSource) {
  const store = storeOf(source);
  if (store.known?.connection === connectionOf(source)) return;
  if (store.list.status === "loading" && store.answer) return store.answer;
  return relistAgents(source, false, true);
}

/** With `keepShown`, a listed list stays shown until the new one comes. */
export function listAgents(source: SessionSource, fresh = false, keepShown = false) {
  void relistAgents(source, fresh, keepShown);
}

/**
 * Lists the agents again after something changed them, and resolves when the newest answer is
 * there. A listed list stays shown until a new one comes, also when that fails.
 */
export function refreshAgents(source: SessionSource): Promise<void> {
  return relistAgents(source, true, true, true);
}

export function checkAgentUpdatesNow(source: SessionSource) {
  if (
    !hasFeature(source.getConnection(), agentUpdateChecksFeature) ||
    source.getState()?.settings?.checkAgentUpdates === false
  ) {
    listAgents(source, true, true);
    return;
  }
  const store = storeOf(source);
  if (store.check === "checking") return;
  publish(store, { check: "checking" });
  const connection = connectionOf(source);
  const listing = store.latest;
  void source.listAgents(true, true).then((outcome) => {
    if (
      connection !== connectionOf(source) ||
      source.getState()?.settings?.checkAgentUpdates === false
    ) {
      publish(store, { check: undefined });
      return;
    }
    publish(store, { check: outcome.ok ? undefined : "unavailable" });
    if (!outcome.ok) return;
    if (listing !== store.latest) {
      void refreshAgents(source);
      return;
    }
    publish(store, {
      list: { status: "listed", agents: outcome.value },
      known: { agents: outcome.value, connection },
    });
  });
}

function relistAgents(
  source: SessionSource,
  fresh: boolean,
  keepShown: boolean,
  keepOnFailure = false,
): Promise<void> {
  const store = storeOf(source);
  const listing = ++store.latest;
  const connection = connectionOf(source);
  if (keepShown && store.list.status === "loading" && store.known?.connection === connection)
    publish(store, { list: { status: "listed", agents: store.known.agents } });
  else if (!keepShown || store.list.status !== "listed")
    publish(store, { list: { status: "loading" } });
  const answer = source.listAgents(fresh).then((outcome) => {
    if (listing !== store.latest) return store.answer;
    if (outcome.ok) {
      publish(store, {
        list: { status: "listed", agents: outcome.value },
        known: { agents: outcome.value, connection },
      });
    } else if (!keepOnFailure || store.list.status !== "listed") {
      publish(store, { list: { status: "failed", message: outcome.failure.message } });
    }
  });
  store.answer = answer;
  return answer;
}

export function useAgentList(source: SessionSource) {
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
  const check = useSyncExternalStore(
    subscribe,
    () => store.check,
    () => store.check,
  );
  return { list, reload, check };
}

export function useOfferedAgents(
  source: SessionSource,
  keep?: string,
  project?: string,
  purpose: "start" | "continue" = "start",
) {
  const { list, reload } = useAgentList(source);
  const settings = useFromSource((state) => state?.settings);
  const folder = useFromSource((state) => state?.projects.find((row) => row.id === project));
  const supported = hasFeature(useConnection(), folderAgentsFeature);
  const offered = useMemo((): AgentList => {
    if (!supported || !folder || folder.withoutFolder)
      return offeredAgents(list, settings?.agentPreferences, keep);
    if (list.status !== "listed") return list;
    const agents = list.agents.filter(({ id }) =>
      purpose === "continue" && id === keep && !settings?.agentDetails?.[id]?.removed
        ? folder.agentOverrides?.[id] !== false
        : folderAgentEnabled(settings, folder, id),
    );
    return { status: "listed", agents, folder: true };
  }, [list, settings, keep, folder, supported, purpose]);
  return {
    list: offered,
    reload,
    allOff:
      list.status === "listed" &&
      list.agents.length > 0 &&
      offered.status === "listed" &&
      offered.folder &&
      !offered.agents.length,
  };
}

export function useListAgentsWhenShown(source: SessionSource, shown: string) {
  const connection = useConnection();
  const connected =
    connection.source === "server" &&
    connection.state.state === "connected" &&
    (!source.forMachine || connection.live)
      ? connection.state.connection
      : null;
  const machine = connection.source === "server" ? connection.state.machine : "";
  useEffect(() => {
    listAgents(
      source,
      !!source.forMachine && shown === newSessionKey,
      shown === "agents" && storeOf(source).known?.connection === connectionOf(source),
    );
  }, [source, shown, connected, machine]);
}

/** An agent of the last listing that succeeded, or null when none has or the agent is not in it. */
export function knownAgent(source: SessionSource, id: string): Agent | null {
  return storeOf(source).known?.agents.find((agent) => agent.id === id) ?? null;
}

export async function currentAgent(source: SessionSource, id: string): Promise<Agent | null> {
  const current = () =>
    storeOf(source).known?.connection === connectionOf(source) ? knownAgent(source, id) : null;
  const agent = current();
  if (agent) return agent;
  await relistAgents(source, false, true);
  return current();
}

/** What the agent offers. Nothing, until a listing has said so. */
export function capabilitiesOf(source: SessionSource, id: string): AgentCapabilities {
  const capabilities = knownAgent(source, id)?.capabilities ?? noCapabilities;
  if (capabilities.stopSubagent && storeOf(source).known?.connection !== connectionOf(source))
    return { ...capabilities, stopSubagent: false };
  return capabilities;
}

export function useKnownAgent(source: SessionSource, id: string): Agent | null {
  useAgentList(source);
  return knownAgent(source, id);
}

export function useCapabilities(source: SessionSource, id: string): AgentCapabilities {
  useAgentList(source);
  return capabilitiesOf(source, id);
}
