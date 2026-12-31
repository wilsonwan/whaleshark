import {
  dictationSampleRate,
  errorCode,
  maxDictationRecordingSamples,
  type Result,
  type Params,
} from "@whaleshark/protocol";
import { appFailures, type Failure } from "../sessions";
import type { Microphone } from "./microphone";
import { microphoneIds } from "./microphones";
import type { DictationEvent, DictationSource, WordList } from "./source";

export interface Recording {
  finish: () => void;
  cancel: () => void;
}

export type SetupCode = typeof errorCode.cloudConsentNeeded | typeof errorCode.cloudKeyMissing;

interface Capture {
  machine: string;
  microphone?: Microphone;
  params: Params<"dictation.begin"> | Promise<Params<"dictation.begin">>;
  /** What to wait for before the connection is asked to begin. The microphone does not wait. */
  ready?: Promise<void>;
  sound?: (pcm: Int16Array) => void;
  started: (model: string) => void;
  text: (piece: number, text: string, revised: boolean) => void;
  preview: (committed: string, tentative: string, piece: number) => void;
  cleaning?: (skip: () => void) => void;
  replacement?: (text: string) => void;
  transcribing: () => void;
  missing: (message: string) => void;
  notice: (text?: string) => void;
  ended: (
    reason: "finished" | "cancelled" | "error",
    message?: string,
    code?: SetupCode,
    cleanUp?: string,
  ) => void;
}

/** The terms of a project's word list, or none when they cannot be read. */
function readTerms(list: WordList): Promise<{ term: string; heardAs: string[] }[]> {
  return new Promise((resolve) => {
    let stop: (() => void) | undefined;
    let done = false;
    const check = () => {
      const reply = list.snapshot();
      if (!reply || done) return;
      done = true;
      stop?.();
      resolve(reply.ok ? reply.value.terms.map(({ term, heardAs }) => ({ term, heardAs })) : []);
    };
    stop = list.subscribe(check);
    check();
    if (done) stop();
  });
}

export function dictationParams(
  home: DictationSource,
  target: { source: DictationSource; engine?: Params<"dictation.begin">["engine"] },
  project: string | null | undefined,
  agent: string | null | undefined,
  context?: Params<"dictation.begin">["context"],
): Capture["params"] {
  const { source, engine } = target;
  const params = {
    ...(context && { finalCleanUp: true as const, context }),
    ...(agent && { agent }),
    ...(engine && { engine }),
  };
  if (project && source !== home && engine)
    return readTerms(home.wordList(project)).then((terms) => ({
      ...params,
      ...(terms.length && { terms }),
    }));
  return { ...params, ...(project && source === home && { project }) };
}

const blocked =
  "The microphone is blocked. Allow it in the system's privacy settings and try again.";
export const microphoneStopped = "The microphone stopped.";
const maxHeldSamples = 30 * dictationSampleRate;
/** The most pieces of sound on their way to the server at once. */
export const maxInFlight = 10;
const tooSlow = "The connection is too slow for dictation";

/** Base64 of little-endian 16-bit samples, as `dictation.audio` takes them. */
export function encodePcm(samples: Int16Array) {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((value, index) => view.setInt16(index * 2, value, true));
  return btoa(String.fromCharCode(...bytes));
}

/** What to tell the person when the microphone could not start. */
export async function microphoneFailure(
  source: Pick<DictationSource, "microphoneDenied">,
  error: unknown,
): Promise<string> {
  const name = error instanceof DOMException || error instanceof Error ? error.name : "";
  if (source.microphoneDenied && (await source.microphoneDenied().catch(() => false)))
    return "Windows blocks the microphone for desktop apps. Turn on Settings, Privacy & security, Microphone, Let desktop apps access your microphone.";
  if (name === "NotAllowedError" || name === "SecurityError") return blocked;
  if (name === "NotFoundError") return "No microphone found.";
  return microphoneStopped;
}

export const busyMessage = (machine: string) => `Dictation is in use on ${machine}`;

export function record(source: DictationSource, capture: Capture): Recording {
  const abort = new AbortController();
  let phase: "listening" | "stopping" | "draining" | "finishing" | "closed" = "listening";
  let remote: Result<"dictation.begin"> | undefined;
  let stop: (() => Promise<void>) | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let cleanUp: string | undefined;
  let warning: string | undefined;
  const held: Int16Array[] = [];
  let samples = 0;
  let mostHeld = capture.ready ? maxDictationRecordingSamples : maxHeldSamples;
  let remaining = maxDictationRecordingSamples;
  let inFlight = 0;
  let cancelledByServer = false;
  let seq = 0;
  const lost = `Lost the connection to ${capture.machine}. Dictation stopped.`;
  const unsubscribe = source.subscribe(() => {
    if (source.state().status === "unavailable") end("error", lost);
  });

  function close() {
    phase = "closed";
    unsubscribe();
    clearTimeout(timeout);
    clearTimeout(noticeTimer);
    held.length = 0;
    if (stop) void stop().catch(() => {});
    abort.abort();
    stop = undefined;
  }

  function end(reason: "finished" | "cancelled" | "error", message?: string) {
    if (phase === "closed") return;
    close();
    if (warning && reason === "finished") capture.ended("error", warning, undefined, cleanUp);
    else capture.ended(reason, message, undefined, cleanUp);
  }

  function cancel(message?: string) {
    if (phase === "closed") return;
    end(message ? "error" : "cancelled", message);
    if (remote) void source.cancel(remote.dictation);
  }

  function requestFailed(failure: Failure) {
    if (failure.code === "connection_lost") end("error", lost);
    else cancel(failure.message);
  }

  let finalCleanUp = false;
  function onEvent(event: DictationEvent) {
    if (phase === "closed") return;
    if (remote?.dictation !== event.data.dictation) return;
    switch (event.name) {
      case "dictation.notice":
        clearTimeout(noticeTimer);
        capture.notice(event.data.text);
        noticeTimer = setTimeout(() => capture.notice(), 5000);
        break;
      case "dictation.preview":
        if (remote?.liveText)
          capture.preview(event.data.committed, event.data.tentative, event.data.piece);
        break;
      case "dictation.cleaning":
        if (!finalCleanUp) break;
        capture.cleaning?.(() => {
          if (phase === "closed") return;
          void source.skipCleanUp?.(event.data.dictation);
          end("finished");
        });
        break;
      case "dictation.text":
      case "dictation.revised":
        if (finalCleanUp && event.name === "dictation.revised") break;
        capture.text(event.data.piece, event.data.text, event.name === "dictation.revised");
        break;
      case "dictation.ended":
        if (
          finalCleanUp &&
          event.data.replacement &&
          (event.data.reason === "finished" || event.data.reason === "limit")
        )
          capture.replacement?.(event.data.replacement);
        cleanUp = event.data.cleanUp?.failure ?? undefined;
        if (event.data.message !== null) end("error", event.data.message);
        else if (event.data.reason === "cancelled" && inFlight) {
          cancelledByServer = true;
          finish();
        } else end(event.data.reason);
    }
  }

  function pump() {
    if (!remote || phase === "closed") return;
    if (cancelledByServer) {
      if (!inFlight) end("cancelled");
      return;
    }
    const { dictation } = remote;
    while (inFlight < maxInFlight && held.length) {
      const chunk = held.shift()!;
      samples -= chunk.length;
      inFlight++;
      void source.audio({ dictation, seq: seq++, pcm: encodePcm(chunk) }).then(
        (reply) => {
          inFlight--;
          if (!reply.ok) requestFailed(reply.failure);
          else pump();
        },
        () => cancel(appFailures.invalid),
      );
    }
    if (phase === "draining" && !inFlight && !held.length) {
      phase = "finishing";
      if (!remaining) return;
      void source.finish(dictation).then((reply) => {
        if (!reply.ok) requestFailed(reply.failure);
      });
    }
  }

  function chunk(pcm: Int16Array) {
    if (phase === "closed" || !remaining) return;
    if (pcm.length > remaining) pcm = pcm.subarray(0, remaining);
    capture.sound?.(pcm);
    remaining -= pcm.length;
    held.push(pcm);
    samples += pcm.length;
    pump();
    if (samples >= mostHeld) {
      end("error", tooSlow);
      if (remote) void source.finish(remote.dictation);
    } else if (!remaining) finish();
  }

  function finish(message?: string) {
    if (phase !== "listening") return;
    phase = "stopping";
    warning = message;
    capture.transcribing();
    timeout = setTimeout(() => cancel("Dictation did not finish in time."), 70_000);
    if (!stop) {
      end("finished");
      return;
    }
    const drain = stop();
    stop = undefined;
    void drain.then(
      () => {
        if (phase === "stopping") {
          phase = "draining";
          pump();
        }
      },
      () => cancel(microphoneStopped),
    );
  }

  async function start() {
    try {
      const release = await (capture.microphone ?? source.microphone).start(
        microphoneIds(),
        chunk,
        () => finish(microphoneStopped),
        abort.signal,
      );
      if (abort.signal.aborted) {
        await release();
        return;
      }
      stop = release;
    } catch (error) {
      if (abort.signal.aborted) return;
      end("error", await microphoneFailure(source, error));
      return;
    }
    const params = await capture.params;
    finalCleanUp = params.finalCleanUp === true;
    if (capture.ready) {
      await capture.ready;
      mostHeld = samples + maxHeldSamples;
    }
    if (abort.signal.aborted) return;
    let earlyEnd: DictationEvent | undefined;
    const reply = await source.begin((event) => {
      if (!remote && event.name === "dictation.ended") earlyEnd = event;
      else onEvent(event);
    }, params);
    if (phase === "closed") {
      if (reply.ok && !earlyEnd) void source.cancel(reply.value.dictation);
      return;
    }
    if (!reply.ok) {
      const { code } = reply.failure;
      if (code === errorCode.modelMissing) {
        close();
        capture.missing(reply.failure.message);
      } else if (code === errorCode.cloudConsentNeeded || code === errorCode.cloudKeyMissing) {
        close();
        capture.ended("error", reply.failure.message, code);
      } else if (code === errorCode.dictationBusy) end("error", busyMessage(capture.machine));
      else requestFailed(reply.failure);
      return;
    }
    remote = reply.value;
    capture.started(remote.model);
    if (earlyEnd) onEvent(earlyEnd);
    else pump();
  }

  void start();
  return { finish, cancel: () => cancel() };
}
