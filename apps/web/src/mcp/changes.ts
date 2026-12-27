import { useSyncExternalStore } from "react";
import { useSource, type SessionSource } from "../sessions";
import type { Action, Directory, Target } from "./source";

export function addedLine(enabled: boolean, destination = "Added.") {
  return enabled
    ? `${destination} Offered to every session.`
    : `${destination} Turn it on before agents can use it.`;
}

export function savedLine(action: Action) {
  switch (action.method) {
    case "mcp.add":
      return addedLine(action.params.enabled);
    case "mcp.remove":
      return "Removed.";
    case "mcp.signOut":
      return "Signed out.";
    case "signIn":
      return "Signed in.";
    default:
      return "Saved.";
  }
}

function changes() {
  const pending = new Set<string>();
  const listeners = new Set<() => void>();
  let version = 0;
  function notify() {
    version++;
    for (const listener of listeners) listener();
  }
  function set(key: string, busy: boolean) {
    if (busy) pending.add(key);
    else pending.delete(key);
    notify();
  }
  return {
    pending,
    unconfirmed: false,
    dismiss() {
      this.unconfirmed = false;
      notify();
    },
    lost: new WeakSet<Directory>(),
    unsupported: new Map<Action["method"], number | "sample">(),
    set,
    read: () => version,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
const stores = new WeakMap<SessionSource, ReturnType<typeof changes>>();

export function useChanges() {
  const source = useSource();
  const store = stores.get(source) ?? changes();
  stores.set(source, store);
  useSyncExternalStore(store.subscribe, store.read, store.read);
  return store;
}
export function current(source: SessionSource, target: Target, project?: string) {
  return (
    source.getConnection() === target.connection &&
    source.getState()?.mcp === target.directory &&
    (source.currentMcp?.(target, project) ?? true)
  );
}
export function markLost(source: SessionSource, target: Target, store: ReturnType<typeof changes>) {
  store.unconfirmed = true;
  const directory = source.getState()?.mcp;
  if (directory && source.getConnection() === target.connection) store.lost.add(directory);
}
