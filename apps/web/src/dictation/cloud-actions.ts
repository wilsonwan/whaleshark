import { createContext, useContext, useSyncExternalStore } from "react";
import type { Outcome } from "../sessions/project-actions";
import { dictationMessage } from "./display";
import type { CloudSettings, DictationSource } from "./source";

type Provider = CloudSettings["provider"];
type Action = "choice" | "remove" | "key" | "consent" | "fallback";

export function watchCloudTarget(
  source: DictationSource,
  changed: (target: "provider" | "address") => void,
) {
  let previous = source.state();
  return source.subscribe(() => {
    const status = source.state();
    const before = previous.status === "available" ? previous.state.cloud : undefined;
    const next = status.status === "available" ? status.state.cloud : undefined;
    previous = status;
    if (!next || next.provider !== before?.provider) changed("provider");
    else if (next.customAddress !== before.customAddress) changed("address");
  });
}

function requests(source: DictationSource) {
  let request: { provider: Provider } | null = null;
  let failure: { place: Action; message: string } | undefined;
  const listeners = new Set<() => void>();
  let version = 0;
  const publish = () => {
    version++;
    for (const listener of listeners) listener();
  };
  let stop: (() => void) | undefined;
  function watch() {
    stop ??= watchCloudTarget(source, (target) => {
      if (target === "provider" || request?.provider === "custom") {
        request = null;
        failure = undefined;
        publish();
        release();
      }
    });
  }
  function release() {
    if (!listeners.size && !request) {
      stop?.();
      stop = undefined;
    }
  }
  async function run(
    place: Action,
    provider: Provider,
    action: () => Promise<Outcome<void>>,
    selectAfterSuccess?: Provider,
  ) {
    if (request) return;
    watch();
    const token = { provider };
    request = token;
    failure = undefined;
    publish();
    let reply = await action();
    if (request !== token) return;
    if (reply.ok && selectAfterSuccess) {
      reply = await source.configure({ provider: selectAfterSuccess });
      if (request !== token) return;
    }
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
  }

  return {
    stop() {
      request = null;
      stop?.();
      stop = undefined;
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
