import { maxAudioBytes } from "@whaleshark/protocol";
import { useEffect } from "react";
import { begin } from "../update/current";
import { readSavedSetting } from "../saved-settings";
import type { Microphone } from "../dictation/microphone";
import { microphoneIds, onDictationDisabled, recordingsTurnedOn } from "../dictation";
import { microphoneFailure } from "../dictation/record";
import type { DictationSource } from "../dictation/source";
import { sampleRateHz } from "../dictation/pcm";
import { decodeWav, durationOf, encodeWav, levelsOf } from "../dictation/wav";
import { type SessionSource, newKey, appFailures } from "../sessions";
import { attachmentLimit, limitsFor, withUploadSlot } from "./attachments";
import type { SpeechTarget } from "../dictation/place";
import { activeRecording, dictate, micBusy } from "./dictate";
import { boxInFront, boxInFrontLayer, draftInFrontIn, isComposing, startInBox } from "./ongoing";
import { machineOf, type Chip, type Clip, type Draft } from "./drafts";

export const recordingName = "Recording.wav";
const nothingRecorded = "Nothing was recorded, so nothing was sent.";
const wavHeaderBytes = 44;
const maxSamples = Math.floor((maxAudioBytes - wavHeaderBytes) / 2);
const levelBars = 24;

async function upload(
  source: SessionSource,
  draft: Draft,
  chip: Extract<Chip, { state: "uploading" }>,
  clip: Clip,
) {
  const machine = machineOf(source.getConnection());
  const { signal } = chip.controller;
  const outcome = await withUploadSlot(source, signal, () =>
    source.uploadRecording(recordingName, clip.wav, signal),
  );
  if (chip.controller.signal.aborted) return false;
  if (!outcome.ok || machineOf(source.getConnection()) !== machine) {
    const message = outcome.ok ? appFailures.connection_lost : outcome.failure.message;
    draft.finish(chip, { state: "failed", file: chip.file, message, clip });
    return false;
  }
  draft.finish(chip, { state: "ready", file: outcome.value, clip });
  return true;
}

function attach(source: SessionSource, draft: Draft, samples: readonly Int16Array[]) {
  return uploadClip(source, draft, {
    id: newKey(),
    durationMs: durationOf(samples),
    levels: levelsOf(samples, levelBars),
    wav: encodeWav(samples),
  });
}

export function retryRecording(source: SessionSource, draft: Draft, chip: Chip) {
  if (chip.state === "failed" && chip.clip && draft.read().chips.includes(chip))
    void uploadClip(source, draft, chip.clip, chip);
}

async function uploadClip(
  source: SessionSource,
  draft: Draft,
  clip: Clip,
  previous?: Extract<Chip, { state: "failed" }>,
) {
  const { chips, dictation } = draft.read();
  const file = { name: recordingName, size: clip.wav.length, kind: "audio" } as const;
  const place = (chip: Chip) =>
    previous ? chips.map((item) => (item === previous ? chip : item)) : [...chips, chip];
  const reason = attachmentLimit(
    chips.filter((item) => item !== previous),
    file.size,
    limitsFor(source),
  );
  if (reason) {
    draft.update({
      chips: place({ state: "failed", file, clip, message: reason }),
      ...(previous && micBusy(dictation)
        ? { failure: reason }
        : { dictation: { kind: "error", message: reason } }),
    });
    return false;
  }
  const finished = begin("upload");
  if (!finished) return false;
  const chip = { state: "uploading", file, controller: new AbortController(), clip } as const;
  draft.update({
    chips: place(chip),
    failure: null,
    ...(dictation?.kind === "error" &&
      dictation.message === previous?.message && { dictation: undefined }),
  });
  return upload(source, draft, chip, clip).finally(finished);
}

/**
 * Records from the microphone into the draft, to send as it is. Stopping attaches the recording;
 * nothing goes anywhere until the message is sent.
 */
export function recordClip(
  draft: Draft,
  voice: DictationSource,
  sessions: SessionSource,
  session: string,
) {
  const { taking, dictation, chips } = draft.read();
  if (!readSavedSetting("dictation.enabled") || taking || micBusy(dictation)) return;
  const reason = attachmentLimit(
    chips,
    wavHeaderBytes + Int16Array.BYTES_PER_ELEMENT,
    limitsFor(sessions),
  );
  if (reason) {
    draft.update({ dictation: { kind: "error", message: reason } });
    return;
  }
  const begun = begin("dictation");
  if (!begun) return;
  const finished: () => void = begun;
  const abort = new AbortController();
  const samples: Int16Array[] = [];
  let count = 0;
  let release: (() => Promise<void>) | undefined;
  let sent: Chip | undefined;
  const ongoing = startInBox({ draft, sessions, session, finish: () => stop(), keep, cancel });
  let phase: "starting" | "recording" | "stopping" | "uploading" | "closed" = "starting";
  let sendAfter: (() => void) | undefined;

  const ours = () => {
    const current = draft.read().dictation;
    return current?.kind === "recording" && current.stop === stop ? current : undefined;
  };

  function close(failure?: string) {
    if (phase === "closed") return;
    phase = "closed";
    abort.abort();
    finished();
    if (ours() || failure)
      draft.update({
        dictation: failure ? { kind: "error", message: failure } : undefined,
      });
    ongoing.end();
  }

  function chunk(pcm: Int16Array) {
    if (phase !== "recording" && phase !== "stopping") return;
    ongoing.sound(pcm);
    const room = maxSamples - count;
    if (room <= 0) return;
    const kept = pcm.length > room ? pcm.slice(0, room) : pcm.slice();
    samples.push(kept);
    count += kept.length;
    if (count >= maxSamples) stop();
  }

  async function uploadAndSend() {
    phase = "uploading";
    const before = draft.read().chips;
    const uploaded = attach(sessions, draft, samples);
    sent = draft.read().chips.find((chip) => !before.includes(chip));
    const arrived = await uploaded;
    if (phase !== "uploading") return;
    if (sent?.state !== "uploading") return close(ours() && "The recording was not sent.");
    const send = sendAfter;
    close(arrived || !send ? undefined : "The recording was not uploaded, so nothing was sent.");
    if (arrived) send?.();
  }

  function stop(send?: () => void) {
    const bar = ours();
    if (send && bar && phase !== "uploading") {
      sendAfter ??= send;
      draft.update({ dictation: { ...bar, sending: true } });
    }
    if (phase === "starting") return send ? close(nothingRecorded) : cancel();
    if (phase !== "recording") return;
    phase = "stopping";
    const drain = release?.() ?? Promise.resolve();
    void drain
      .catch(() => {})
      .then(() => {
        if (phase !== "stopping") return;
        if (sendAfter) {
          if (count) void uploadAndSend();
          else close(nothingRecorded);
          return;
        }
        if (!count) return close();
        phase = "uploading";
        if (ours()) draft.update({ dictation: undefined });
        void attach(sessions, draft, samples).finally(() => close());
      });
  }

  function keep() {
    const bar = ours();
    if (sendAfter && bar) {
      sendAfter = undefined;
      draft.update({
        dictation: phase === "uploading" ? undefined : { ...bar, sending: false },
      });
    }
    stop();
  }

  function cancel() {
    if (phase === "closed") return;
    const releasing = release;
    close();
    if (sent) draft.remove(sent);
    void releasing?.().catch(() => {});
  }

  const moved = recordingsTurnedOn();
  draft.update({
    dictation: { kind: "recording", since: Date.now(), stop, cancel, ...(moved && { moved }) },
  });
  void voice.microphone
    .start(microphoneIds(), chunk, () => stop(), abort.signal)
    .then(
      (stopMicrophone) => {
        if (phase === "closed") {
          void stopMicrophone().catch(() => {});
          return;
        }
        release = stopMicrophone;
        phase = "recording";
      },
      async (error: unknown) => {
        if (phase === "closed") return;
        close(await microphoneFailure(voice, error));
      },
    );
}

/** The samples of a recording: its clip's, or the stored file's, read from the server. */
export async function samplesOf(source: SessionSource, chip: Chip): Promise<Int16Array | null> {
  if (chip.clip) return decodeWav(chip.clip.wav);
  if (chip.state !== "ready") return null;
  const outcome = await source.readRecording(chip.file.id);
  return outcome.ok ? decodeWav(outcome.value) : null;
}

const replayChunk = sampleRateHz / 10;
const replayEveryMs = 25;

/**
 * A microphone that plays the samples, four times as fast as they were spoken, and calls `ended`
 * once all of them are out.
 */
export function replayMicrophone(samples: Int16Array, ended: () => void): Microphone {
  return {
    inputs: async () => [],
    watchInputs: () => () => {},
    async start(_device, chunk, _unplugged, signal) {
      let at = 0;
      let drained: (() => void) | undefined;
      const next = () => {
        if (signal.aborted || at >= samples.length) return;
        chunk(samples.slice(at, at + replayChunk));
        at += replayChunk;
        if (at >= samples.length) (drained ?? ended)();
      };
      const timer = setInterval(next, replayEveryMs);
      signal.addEventListener("abort", () => {
        clearInterval(timer);
        drained?.();
      });
      return async () => {
        if (at < samples.length && !signal.aborted)
          await new Promise<void>((resolve) => {
            drained = resolve;
          });
        clearInterval(timer);
      };
    },
  };
}

/** Ends what the microphone does for the draft: a recording to send as it is, or a dictation. */
export function stopRecording(draft: Draft, how: "finish" | "cancel") {
  const bar = draft.read().dictation;
  if (bar?.kind === "recording") return how === "finish" ? bar.stop() : bar.cancel();
  const recording = activeRecording(draft)?.recording;
  if (how === "finish") recording?.finish();
  else recording?.cancel();
}

/** Cancels what the microphone does for a box in front that `place` holds. False when it does nothing. */
export function cancelRecordingIn(place: Element): boolean {
  const draft = draftInFrontIn(place);
  if (!draft || isComposing(draft)) return false;
  stopRecording(draft, "cancel");
  return true;
}

/** Lets Escape cancel what the microphone does for the box, while nothing lies in front of it. */
export function useEscapeToCancel(draft: Draft, active = true) {
  useEffect(() => {
    if (!active) return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        isComposing(draft) ||
        !boxInFront(draft) ||
        draftInFrontIn(document.body) !== draft ||
        !micBusy(draft.read().dictation) ||
        !boxInFrontLayer(draft)
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      stopRecording(draft, "cancel");
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [draft, active]);
}

/**
 * Dictates the recording of the chip into the draft's text, at its end, where `target` says, and
 * removes the chip once its text is in.
 */
export async function turnIntoText(
  draft: Draft,
  chip: Chip,
  sessions: SessionSource,
  home: DictationSource,
  target: SpeechTarget,
  id: string,
  field: HTMLTextAreaElement,
  newSession?: { project: string | null; agent: string | null },
) {
  if (!readSavedSetting("dictation.enabled")) return;
  let disabled = false;
  const stop = onDictationDisabled(() => {
    disabled = true;
  });
  const samples = await samplesOf(sessions, chip).finally(stop);
  if (disabled) return;
  if (!samples) {
    draft.update({ failure: "The recording could not be read." });
    return;
  }
  const currentChip = () =>
    draft.read().chips.find((other) => (chip.clip ? other.clip === chip.clip : other === chip));
  if (!currentChip()) return;
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
  dictate(draft, target, home, sessions, id, field, newSession, {
    microphone: replayMicrophone(samples, () => activeRecording(draft)?.recording.finish()),
    transcribed: ({ text, spans, insertion }) => {
      const current = currentChip();
      if (!current) return;
      const { chips } = draft.read();
      if (current.state === "uploading") current.controller.abort();
      const removed: Chip =
        current.state === "uploading"
          ? {
              state: "failed",
              file: current.file,
              clip: current.clip,
              message: "Upload stopped. Try again.",
            }
          : current;
      draft.update({
        text,
        spans,
        chips: chips.filter((item) => item !== current),
        insertion: {
          ...insertion,
          recording: { chip: removed, index: chips.indexOf(current) },
        },
      });
    },
  });
}
