import type { DictationState, MethodName, Params } from "@whaleshark/protocol";
import type { DesktopServer, ServerEventMessage, ServerState } from "../desktop/server";
import { appFailures, failed, ok, type Outcome } from "../sessions/project-actions";
import type {
  DictationSource,
  DictationStatus,
  MachineDictation,
  UnavailableReason,
} from "./source";

const dictationFeature = "dictation";

export const resubscribeMs = 5000;

export interface DictationServerSource extends DictationSource {
  close: () => void;
}

function machineDictation(state: DictationState): MachineDictation {
  const dictating = (state as { dictating?: unknown }).dictating;
  return {
    ...state,
    dictating: dictating !== undefined && dictating !== null && dictating !== false,
  };
}

const unavailable = (reason: UnavailableReason): DictationStatus => ({
  status: "unavailable",
  reason,
});

export function createDictationServerSource(server: DesktopServer): DictationServerSource {
  let status: DictationStatus = unavailable("not-connected");
  let connection: number | undefined;
  let subscription = 0;
  let eventSinceSubscribe = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let stateSeen = false;
  const listeners = new Set<() => void>();

  function publish(next: DictationStatus) {
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    status = next;
    for (const listener of listeners) listener();
  }

  function subscribe() {
    clearTimeout(retryTimer);
    if (connection === undefined) return;
    const asked = ++subscription;
    const on = connection;
    eventSinceSubscribe = false;
    void server.request("dictation.subscribe", {}).then((outcome) => {
      if (asked !== subscription) return;
      if (outcome.outcome === "result" && outcome.connection === on) {
        if (!eventSinceSubscribe) {
          publish({ status: "available", state: machineDictation(outcome.result) });
        }
        return;
      }
      const connectionGone =
        outcome.outcome === "failure" &&
        (outcome.reason === "not_connected" || outcome.reason === "connection_lost");
      if (connectionGone) return;
      if (status.status === "unavailable") publish(unavailable("unreadable"));
      retryTimer = setTimeout(subscribe, resubscribeMs);
    });
  }

  function applyState(next: ServerState) {
    if (next.state === "connected" && next.features.includes(dictationFeature)) {
      if (next.connection === connection) return;
      connection = next.connection;
      publish(unavailable("subscribing"));
      subscribe();
      return;
    }
    connection = undefined;
    subscription++;
    clearTimeout(retryTimer);
    publish(unavailable(next.state === "connected" ? "no-dictation" : "not-connected"));
  }

  function onEvent(event: ServerEventMessage) {
    if (connection === undefined) return;
    if (event.kind === "invalid") {
      subscribe();
      return;
    }
    if (event.connection !== connection || event.name !== "dictation.changed") return;
    eventSinceSubscribe = true;
    publish({ status: "available", state: machineDictation(event.data) });
  }

  const stopStates = server.onStateChange((next) => {
    stateSeen = true;
    applyState(next);
  });
  const stopEvents = server.onEvent(onEvent);
  void server.getState().then((first) => {
    if (!stateSeen) applyState(first);
  });

  async function call<M extends MethodName>(method: M, params: Params<M>): Promise<Outcome<void>> {
    if (status.status !== "available") return failed(appFailures.not_connected);
    const outcome = await server.request(method, params);
    if (outcome.outcome === "result") return ok(undefined);
    if (outcome.outcome === "error") return failed(outcome.message, outcome.code);
    return failed(appFailures[outcome.reason]);
  }

  return {
    sample: false,
    state: () => status,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    configure: (change) =>
      call("dictation.configure", {
        ...(change.model === undefined ? {} : { model: change.model }),
        ...(change.device === undefined ? {} : { device: change.device }),
      }),
    download: (model) => call("dictation.download", { model }),
    cancelDownload: (model) => call("dictation.cancelDownload", { model }),
    deleteModel: (model) => call("dictation.deleteModel", { model }),
    resetGpu: () => call("dictation.resetGpu", {}),
    close() {
      stopStates();
      stopEvents();
      clearTimeout(retryTimer);
      subscription++;
    },
  };
}
