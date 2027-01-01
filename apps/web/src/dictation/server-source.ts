import {
  defaultRecognitionOptions,
  speechRecommendationFeature,
  voiceRepliesFeature,
  type MethodName,
  type Params,
  type Result,
} from "@whaleshark/protocol";
import { wordListCache } from "./word-list-cache";
import { browserMicrophone } from "./microphone";
import type { DesktopServer, ServerEventMessage, ServerState } from "../desktop/server";
import { appFailures, failed, ok, type Outcome } from "../sessions";
import type {
  DictationEvent,
  DictationListener,
  DictationSource,
  DictationStatus,
  UnavailableReason,
} from "./source";

const dictationFeature = "dictation";
const enginesFeature = "dictation-engines";

export const resubscribeMs = 5000;

export interface DictationServerSource extends DictationSource {
  close: () => void;
}

const unavailable = (reason: UnavailableReason): DictationStatus => ({
  status: "unavailable",
  reason,
});

function visibleSettings(state: Result<"dictation.subscribe">, corrections: boolean) {
  if (corrections) return { cleanUpInstructions: "", correctionPhrase: "", ...state };
  const { cleanUpInstructions: _instructions, correctionPhrase: _phrase, ...legacy } = state;
  return legacy;
}

export function createDictationServerSource(server: DesktopServer): DictationServerSource {
  let status: DictationStatus = unavailable("not-connected");
  let connection:
    | {
        id: number;
        machine: string;
        checkedWords: boolean;
        engines: boolean;
        corrections: boolean;
        options: boolean;
        recommends: boolean;
        voiceReplies: boolean;
      }
    | undefined;
  let active: { id: string; listener: DictationListener } | undefined;
  type Ending = Extract<DictationEvent, { name: "dictation.ended" }>;
  const opening = new Set<{ ended?: Ending }>();
  let subscription = 0;
  let eventSinceSubscribe = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let stateSeen = false;
  const listeners = new Set<() => void>();

  const lists = wordListCache((project) => request("dictation.wordList", { project }));

  function publish(next: DictationStatus) {
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    const reset = status.status !== next.status;
    status = next;
    if (reset) lists.reset();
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
      if (outcome.outcome === "result" && outcome.connection === on.id) {
        if (!eventSinceSubscribe) {
          publish({
            status: "available",
            state: visibleSettings(outcome.result, on.corrections),
            engines: on.engines,
            ...(on.options && { options: true }),
          });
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
      if (next.connection === connection?.id && next.machine === connection.machine) return;
      active = undefined;
      connection = {
        id: next.connection,
        machine: next.machine,
        checkedWords: next.features.includes("checked-word-edits"),
        options: next.features.includes("dictation-options"),
        engines: next.features.includes(enginesFeature),
        corrections: next.features.includes("dictation-corrections"),
        voiceReplies: next.features.includes(voiceRepliesFeature),
        recommends: next.features.includes(speechRecommendationFeature),
      };
      publish(unavailable("subscribing"));
      subscribe();
      return;
    }
    active = undefined;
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
    if (event.connection !== connection.id) return;
    if (
      event.name === "dictation.notice" ||
      event.name === "dictation.text" ||
      event.name === "dictation.cleaning" ||
      event.name === "dictation.revised" ||
      event.name === "dictation.preview" ||
      event.name === "dictation.ended"
    ) {
      if (event.data.dictation !== active?.id) {
        if (event.name === "dictation.ended") {
          for (const pending of opening) pending.ended = event;
        }
        return;
      }
      const { listener } = active;
      if (event.name === "dictation.ended") active = undefined;
      listener(event);
      return;
    }
    if (event.name === "dictation.wordListChanged") {
      lists.changed(event.data.project);
      return;
    }
    if (event.name !== "dictation.changed") return;
    eventSinceSubscribe = true;
    publish({
      status: "available",
      state: visibleSettings(event.data, connection.corrections),
      engines: connection.engines,
      ...(connection.options && { options: true }),
    });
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
    if (
      method === "dictation.configure" &&
      !connection?.corrections &&
      ("cleanUpInstructions" in params || "correctionPhrase" in params)
    )
      return failed("Update the server to configure corrections.");
    if (
      !connection?.options &&
      (method === "dictation.unload" ||
        (method === "dictation.configure" &&
          Object.keys(params).some((key) => Object.hasOwn(defaultRecognitionOptions, key))))
    )
      return failed("Update the server to change recognition settings.");
    if (
      !status.state.cloud &&
      (method === "dictation.setKey" ||
        method === "dictation.removeKey" ||
        method === "dictation.consent" ||
        (method === "dictation.configure" &&
          Object.keys(params).some(
            (field) =>
              field !== "device" &&
              field !== "model" &&
              field !== "cleanUp" &&
              field !== "cleanUpInstructions" &&
              field !== "correctionPhrase" &&
              !Object.hasOwn(defaultRecognitionOptions, field),
          )))
    )
      return failed("Cloud dictation is unavailable.");
    const on = connection;
    const outcome = await server.request(method, params);
    if (
      on !== connection ||
      (outcome.outcome === "failure" &&
        (outcome.reason === "connection_lost" || outcome.reason === "not_connected"))
    ) {
      return failed(appFailures.connection_lost, "connection_lost");
    }
    if (outcome.outcome === "result")
      return outcome.connection === on?.id
        ? ok(outcome.result)
        : failed(appFailures.connection_lost, "connection_lost");
    if (method === "dictation.setKey") return failed("Could not save the key.");
    if (outcome.outcome === "error") return failed(outcome.message, outcome.code);
    return failed(appFailures[outcome.reason]);
  }

  async function call<M extends MethodName>(method: M, params: Params<M>): Promise<Outcome<void>> {
    const reply = await request(method, params);
    return reply.ok ? ok(undefined) : reply;
  }

  return {
    wordList: lists.wordList,
    addTerm: (params) => request("dictation.addTerm", params),
    updateTerm: ({ original, ...params }) =>
      request("dictation.updateTerm", connection?.checkedWords ? { ...params, original } : params),
    removeTerm: ({ original, ...params }) =>
      request("dictation.removeTerm", connection?.checkedWords ? { ...params, original } : params),
    addHeardAs: (params) => request("dictation.addHeardAs", params),
    async begin(listener, { voiceReply, finalCleanUp, context, ...base }) {
      const params =
        connection?.corrections &&
        status.status === "available" &&
        status.state.cleanUp &&
        finalCleanUp
          ? { ...base, finalCleanUp, ...(context && { context }) }
          : base;
      const pending: { ended?: Ending } = {};
      opening.add(pending);
      const reply = await request(
        "dictation.begin",
        voiceReply && connection?.voiceReplies ? { ...params, voiceReply } : params,
      );
      opening.delete(pending);
      if (reply.ok) {
        const id = reply.value.dictation;
        if (pending.ended?.data.dictation === id) listener(pending.ended);
        else active = { id, listener };
      }
      return reply;
    },
    audio: (chunk) => call("dictation.audio", chunk),
    skipCleanUp: (dictation) =>
      connection?.corrections
        ? call("dictation.skipCleanUp", { dictation })
        : Promise.resolve(failed("Clean-up cannot be skipped.")),
    finish: (dictation) => call("dictation.finish", { dictation }),
    cancel: (dictation) => {
      if (active?.id === dictation) active = undefined;
      return call("dictation.cancel", { dictation });
    },
    sample: false,
    microphone: browserMicrophone,
    state: () => status,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    configure: (change) => call("dictation.configure", change),
    setKey: (params) => call("dictation.setKey", params),
    removeKey: (params) => call("dictation.removeKey", params),
    consent: (params) => call("dictation.consent", params),
    download: (model) => call("dictation.download", { model }),
    cancelDownload: (model) => call("dictation.cancelDownload", { model }),
    deleteModel: (model) => call("dictation.deleteModel", { model }),
    unload: () => call("dictation.unload", {}),
    resetGpu: () => call("dictation.resetGpu", {}),
    async recommend(languages) {
      if (status.status === "available" && !connection?.recommends) return ok(status.state.model);
      const reply = await request("dictation.recommend", { languages: [...languages] });
      return reply.ok ? ok(reply.value.model) : reply;
    },
    close() {
      stateSeen = true;
      connection = undefined;
      active = undefined;
      publish(unavailable("not-connected"));
      stopStates();
      stopEvents();
      clearTimeout(retryTimer);
      subscription++;
    },
  };
}
