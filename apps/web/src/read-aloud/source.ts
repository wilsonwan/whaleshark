import type { MethodName, Params, ReadAloudState, Result } from "@whaleshark/protocol";
import type { DesktopServer, ServerEventMessage, ServerState } from "../desktop/server";
import { appFailures, failed, ok, type Outcome } from "../sessions";

export const readAloudFeature = "read-aloud";
export const resubscribeMs = 5000;

export type UnavailableReason = "not-connected" | "no-read-aloud" | "subscribing" | "unreadable";

export type ReadAloudStatus =
  | { status: "unavailable"; reason: UnavailableReason }
  | { status: "available"; state: ReadAloudState };

export interface ReadAloudSource {
  /** Shows sample data, with no server behind it. */
  sample: boolean;
  status(this: void): ReadAloudStatus;
  subscribe(this: void, listener: () => void): () => void;
  download(): Promise<Outcome<void>>;
  cancelDownload(): Promise<Outcome<void>>;
  deleteModel(): Promise<Outcome<void>>;
  configure(params: Params<"readAloud.configure">): Promise<Outcome<void>>;
  setKey(params: Params<"readAloud.setKey">): Promise<Outcome<void>>;
  useDictationKey(params: Params<"readAloud.useDictationKey">): Promise<Outcome<void>>;
  removeKey(params: Params<"readAloud.removeKey">): Promise<Outcome<void>>;
  consent(params: Params<"readAloud.consent">): Promise<Outcome<void>>;
  cloudModels(
    params: Params<"readAloud.cloudModels">,
  ): Promise<Outcome<Result<"readAloud.cloudModels">>>;
  cloudVoices(
    params: Params<"readAloud.cloudVoices">,
  ): Promise<Outcome<Result<"readAloud.cloudVoices">>>;
  start(params: Params<"readAloud.start">): Promise<Outcome<Result<"readAloud.start">>>;
  next(params: Params<"readAloud.next">): Promise<Outcome<Result<"readAloud.next">>>;
  stop(reading: string): void;
  close?(): void;
}

export const unavailableLines: Record<UnavailableReason, string> = {
  "not-connected": "Not connected",
  "no-read-aloud": "This server cannot read aloud. Update it to use its voice.",
  subscribing: "Reading the voice's state…",
  unreadable: "The voice's state could not be read. The app asks again shortly.",
};

export function createReadAloudServerSource(server: DesktopServer): ReadAloudSource {
  let status: ReadAloudStatus = { status: "unavailable", reason: "not-connected" };
  let connection: { id: number; machine: string } | undefined;
  let subscription = 0;
  let eventSinceSubscribe = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let stateSeen = false;
  const listeners = new Set<() => void>();

  function publish(next: ReadAloudStatus) {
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
    void server.request("readAloud.subscribe", {}).then((outcome) => {
      if (asked !== subscription) return;
      if (outcome.outcome === "result" && outcome.connection === on.id) {
        if (!eventSinceSubscribe) publish({ status: "available", state: outcome.result });
        return;
      }
      if (
        outcome.outcome === "failure" &&
        (outcome.reason === "not_connected" || outcome.reason === "connection_lost")
      )
        return;
      if (status.status === "unavailable") publish({ status: "unavailable", reason: "unreadable" });
      retryTimer = setTimeout(subscribe, resubscribeMs);
    });
  }

  function applyState(next: ServerState) {
    if (next.state === "connected" && next.features.includes(readAloudFeature)) {
      if (next.connection === connection?.id && next.machine === connection.machine) return;
      connection = { id: next.connection, machine: next.machine };
      publish({ status: "unavailable", reason: "subscribing" });
      subscribe();
      return;
    }
    connection = undefined;
    subscription++;
    clearTimeout(retryTimer);
    publish({
      status: "unavailable",
      reason: next.state === "connected" ? "no-read-aloud" : "not-connected",
    });
  }

  function onEvent(event: ServerEventMessage) {
    if (connection === undefined) return;
    if (event.kind === "invalid") return subscribe();
    if (event.connection !== connection.id || event.name !== "readAloud.changed") return;
    eventSinceSubscribe = true;
    publish({ status: "available", state: event.data });
  }

  const stopStates = server.onStateChange((next) => {
    stateSeen = true;
    applyState(next);
  });
  const stopEvents = server.onEvent(onEvent);
  void server.getState().then((first) => {
    if (!stateSeen) applyState(first);
  });

  async function request<M extends MethodName>(
    method: M,
    params: Params<M>,
  ): Promise<Outcome<Result<M>>> {
    if (status.status !== "available") return failed(appFailures.not_connected);
    const on = connection;
    const outcome = await server.request(method, params);
    if (outcome.outcome === "result")
      return outcome.connection === on?.id
        ? ok(outcome.result)
        : failed(appFailures.connection_lost, "connection_lost");
    if (outcome.outcome === "error") return failed(outcome.message, outcome.code);
    return failed(appFailures[outcome.reason], outcome.reason);
  }

  const done = async <M extends MethodName>(method: M, params: Params<M>) => {
    const reply = await request(method, params);
    return reply.ok ? ok(undefined) : reply;
  };

  return {
    sample: false,
    status: () => status,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    download: () => done("readAloud.download", {}),
    cancelDownload: () => done("readAloud.cancelDownload", {}),
    deleteModel: () => done("readAloud.deleteModel", {}),
    configure: (params) => done("readAloud.configure", params),
    setKey: (params) => done("readAloud.setKey", params),
    useDictationKey: (params) => done("readAloud.useDictationKey", params),
    removeKey: (params) => done("readAloud.removeKey", params),
    consent: (params) => done("readAloud.consent", params),
    cloudModels: (params) => request("readAloud.cloudModels", params),
    cloudVoices: (params) => request("readAloud.cloudVoices", params),
    start: (params) => request("readAloud.start", params),
    next: (params) => request("readAloud.next", params),
    stop: (reading) => void request("readAloud.stop", { reading }),
    close() {
      stopStates();
      stopEvents();
      clearTimeout(retryTimer);
      subscription++;
      listeners.clear();
    },
  };
}
