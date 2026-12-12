import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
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

export function useCloudRequests(source: DictationSource) {
  const [failure, setFailure] = useState<{ place: Action; message: string }>();
  const [pending, setPending] = useState(false);
  const request = useRef<{ provider: Provider } | null>(null);

  useLayoutEffect(() => {
    function reset() {
      request.current = null;
      setPending(false);
      setFailure(undefined);
    }
    const stop = watchCloudTarget(source, (target) => {
      if (target === "provider" || request.current?.provider === "custom") reset();
    });
    return () => {
      stop();
      reset();
    };
  }, [source]);

  async function run(
    place: Action,
    provider: Provider,
    action: () => Promise<Outcome<void>>,
    selectAfterSuccess?: Provider,
  ) {
    if (request.current) return;
    const token = { provider };
    request.current = token;
    setPending(true);
    setFailure(undefined);
    let reply = await action();
    if (request.current !== token) return;
    if (reply.ok && selectAfterSuccess) {
      reply = await source.configure({ provider: selectAfterSuccess });
      if (request.current !== token) return;
    }
    request.current = null;
    setPending(false);
    if (!reply.ok)
      setFailure({
        place,
        message:
          place === "key"
            ? "Could not save the key."
            : place === "remove"
              ? "Could not remove the key."
              : dictationMessage(reply.failure.message),
      });
  }

  return {
    run,
    pending,
    clearFailure: () => setFailure(undefined),
    error: (place: Action) => (failure?.place === place ? failure.message : undefined),
  };
}

export const CloudActionsContext = createContext<ReturnType<typeof useCloudRequests> | null>(null);

export function useCloudActions() {
  const actions = useContext(CloudActionsContext);
  if (!actions) throw new Error("No dictation source");
  return actions;
}
