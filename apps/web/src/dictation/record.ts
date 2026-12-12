import { dictationSampleRate, errorCode, type Result } from "@whaleshark/protocol";
import { appFailures } from "../sessions/project-actions";
import { loadMicrophone } from "./microphone";
import type { DictationEvent, DictationSource } from "./source";

export interface Recording {
  finish: () => void;
  cancel: () => void;
}

interface Capture {
  machine: string;
  started: (model: string) => void;
  text: (piece: string) => void;
  preview: (committed: string, tentative: string) => void;
  transcribing: () => void;
  missing: () => void;
  ended: (reason: "finished" | "cancelled" | "error", message?: string) => void;
}

const blocked =
  "The microphone is blocked. Allow it in the system's privacy settings and try again.";
const stopped = "The microphone stopped.";
const maxHeldSamples = 30 * dictationSampleRate;
const maxInFlight = 10;
const tooSlow = "The connection is too slow for dictation";

function encode(samples: Int16Array) {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((value, index) => view.setInt16(index * 2, value, true));
  return btoa(String.fromCharCode(...bytes));
}

export const busyMessage = (machine: string) => `Dictation is in use on ${machine}`;

export function record(source: DictationSource, capture: Capture): Recording {
  const abort = new AbortController();
  let phase: "listening" | "stopping" | "draining" | "finishing" | "closed" = "listening";
  let remote: Result<"dictation.begin"> | undefined;
  let stop: (() => Promise<void>) | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let warning: string | undefined;
  const held: Int16Array[] = [];
  let samples = 0;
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
    held.length = 0;
    if (stop) void stop().catch(() => {});
    else abort.abort();
    stop = undefined;
  }

  function end(reason: "finished" | "cancelled" | "error", message?: string) {
    if (phase === "closed") return;
    close();
    if (warning && reason === "finished") capture.ended("error", warning);
    else capture.ended(reason, message);
  }

  function cancel(message?: string) {
    if (phase === "closed") return;
    end(message ? "error" : "cancelled", message);
    if (remote) void source.cancel(remote.dictation);
  }

  function onEvent(event: DictationEvent) {
    if (phase === "closed") return;
    switch (event.name) {
      case "dictation.preview":
        if (remote?.liveText) capture.preview(event.data.committed, event.data.tentative);
        break;
      case "dictation.text":
        capture.text(event.data.text);
        break;
      case "dictation.ended":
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
      void source.audio({ dictation, seq: seq++, pcm: encode(chunk) }).then(
        (reply) => {
          inFlight--;
          if (!reply.ok) cancel(reply.failure.message);
          else pump();
        },
        () => cancel(appFailures.invalid),
      );
    }
    if (phase === "draining" && !inFlight && !held.length) {
      phase = "finishing";
      void source.finish(dictation).then((reply) => {
        if (!reply.ok) cancel(reply.failure.message);
      });
    }
  }

  function chunk(pcm: Int16Array) {
    if (phase === "closed") return;
    held.push(pcm);
    samples += pcm.length;
    pump();
    if (samples >= maxHeldSamples) {
      end("error", tooSlow);
      if (remote) void source.finish(remote.dictation);
    }
  }

  function finish(message?: string) {
    if (phase !== "listening") return;
    phase = "stopping";
    warning = message;
    capture.transcribing();
    timeout = setTimeout(() => cancel("Dictation did not finish in time."), 70_000);
    if (!stop) {
      end("cancelled");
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
      () => cancel(stopped),
    );
  }

  async function start() {
    try {
      const release = await source.microphone.start(
        loadMicrophone(),
        chunk,
        () => finish(stopped),
        abort.signal,
      );
      if (abort.signal.aborted) {
        await release();
        return;
      }
      stop = release;
    } catch (error) {
      const name = error instanceof DOMException || error instanceof Error ? error.name : "";
      if (name === "NotAllowedError" || name === "SecurityError") end("error", blocked);
      else if (name === "NotFoundError") end("error", "No microphone found.");
      else end("error", stopped);
      return;
    }
    const reply = await source.begin(onEvent);
    if (phase === "closed") {
      if (reply.ok) void source.cancel(reply.value.dictation);
      return;
    }
    if (!reply.ok) {
      const { code, message } = reply.failure;
      if (code === errorCode.modelMissing) {
        close();
        capture.missing();
      } else {
        end("error", code === errorCode.dictationBusy ? busyMessage(capture.machine) : message);
      }
      return;
    }
    remote = reply.value;
    capture.started(remote.model);
    pump();
  }

  void start();
  return { finish, cancel: () => cancel() };
}
