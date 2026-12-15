import { createContext, useContext, useSyncExternalStore } from "react";
import type { Outcome } from "../sessions/project-actions";
import { dictationMessage } from "./display";
import type { CloudSettings, DictationSource } from "./source";

type Provider = CloudSettings["provider"];
type Action = "remove" | "key" | "consent";

function requests(source: DictationSource) {
  let request: { provider: Provider } | null = null;
  let failure: { place: Action; message: string } | undefined;
  const listeners = new Set<() => void>();
  let version = 0;
  const publish = () => {
    version++;
    for (const listener of listeners) listener();
  };
  let unwatch: (() => void) | undefined;
  function watch() {
    unwatch ??= source.subscribe(() => {
      const status = source.state();
      if (status.status === "available" && status.state.cloud) return;
      request = null;
      failure = undefined;
      publish();
      release();
    });
  }
  function release() {
    if (listeners.size || request) return;
    unwatch?.();
    unwatch = undefined;
  }
  async function run(
    place: Action,
    provider: Provider,
    action: () => Promise<Outcome<void>>,
  ): Promise<boolean> {
    if (request) return false;
    watch();
    const token = { provider };
    request = token;
    failure = undefined;
    publish();
    const reply = await action();
    if (request !== token) return false;
    request = null;
    if (!reply.ok)
      failure = {
        place,
        message:
          place === "key"
            ? "Could not save the key."
            : place === "remove"
              ? "Could not remove the key."
              : dictationMessage(reply.failure.message),
      };
    publish();
    release();
    return reply.ok;
  }

  return {
    stop() {
      request = null;
      unwatch?.();
      unwatch = undefined;
    },
    run,
    subscribe: (listener: () => void) => {
      watch();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        release();
      };
    },
    snapshot: () => version,
    pending: () => !!request,
    clearFailure: () => {
      if (failure) {
        failure = undefined;
        publish();
      }
    },
    error: (place: Action) => (failure?.place === place ? failure.message : undefined),
  };
}

const bySource = new WeakMap<DictationSource, ReturnType<typeof requests>>();

export function retireCloudRequests(source: DictationSource) {
  bySource.get(source)?.stop();
  bySource.delete(source);
}

export function useCloudRequests(source: DictationSource) {
  let store = bySource.get(source);
  if (!store) {
    store = requests(source);
    bySource.set(source, store);
  }
  useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  return {
    run: store.run,
    pending: store.pending(),
    clearFailure: store.clearFailure,
    error: store.error,
  };
}

export const CloudActionsContext = createContext<ReturnType<typeof useCloudRequests> | null>(null);

export function useCloudActions() {
  const actions = useContext(CloudActionsContext);
  if (!actions) throw new Error("No dictation source");
  return actions;
}
