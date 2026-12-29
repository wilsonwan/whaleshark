import { begin } from "../update";
import { startOngoing } from "./ongoing";
import { sampleRateHz } from "./pcm";
import { microphoneFailure, microphoneStopped } from "./record";
import { silentLine } from "./sound";
import type { DictationSource } from "./source";
import { encodeWav } from "./wav";

const maxSamples = 10 * sampleRateHz;

export type MicrophoneTestState =
  | { phase: "idle" }
  | { phase: "recording"; secondsLeft: number }
  | { phase: "playing" }
  | { phase: "failed"; reason: string };

export interface MicrophoneTest {
  /** Ends the recording and plays it, or ends what else the test does. */
  stop: () => void;
  /** Ends the test and plays nothing. */
  leave: () => void;
}

/**
 * Records from the first of the devices that is connected and plays the recording back. The sound
 * stays in memory and is dropped at the end. `opened` is called once the microphone listens.
 * Undefined when the app is about to restart.
 */
export function startMicrophoneTest(
  source: Pick<DictationSource, "microphone" | "microphoneDenied">,
  devices: readonly string[],
  show: (state: MicrophoneTestState) => void,
  opened: () => void,
): MicrophoneTest | undefined {
  const finished = begin("dictation");
  if (!finished) return;
  const abort = new AbortController();
  const samples: Int16Array[] = [];
  let count = 0;
  let phase: "opening" | "recording" | "stopping" | "playing" | "over" = "opening";
  let release: (() => Promise<void>) | undefined;
  let player: { audio: HTMLAudioElement; url: string } | undefined;

  function end(state: MicrophoneTestState = { phase: "idle" }) {
    if (phase === "over") return;
    phase = "over";
    samples.length = 0;
    void letGo().catch(() => {});
    abort.abort();
    if (player) {
      player.audio.onended = player.audio.onerror = null;
      player.audio.pause();
      URL.revokeObjectURL(player.url);
      player = undefined;
    }
    finished!();
    ongoing.end();
    show(state);
  }

  const fail = (reason: string) => end({ phase: "failed", reason });
  const unplayable = () => fail("The recording could not be played.");

  async function letGo() {
    const stopMicrophone = release;
    release = undefined;
    await stopMicrophone?.();
  }

  function hear(pcm: Int16Array) {
    if (phase !== "recording" && phase !== "stopping") return;
    const kept = pcm.slice(0, maxSamples - count);
    if (!kept.length) return;
    ongoing.sound(kept);
    samples.push(kept);
    count += kept.length;
    if (phase !== "recording") return;
    if (count >= maxSamples) finishRecording();
    else show({ phase: "recording", secondsLeft: Math.ceil((maxSamples - count) / sampleRateHz) });
  }

  function finishRecording() {
    phase = "stopping";
    void letGo().then(
      () => phase === "stopping" && play(),
      () => fail(microphoneStopped),
    );
  }

  function play() {
    if (samples.every((chunk) => chunk.every((sample) => sample === 0))) return fail(silentLine);
    const wav = encodeWav(samples);
    samples.length = 0;
    phase = "playing";
    try {
      const url = URL.createObjectURL(new Blob([wav.slice()], { type: "audio/wav" }));
      const audio = new Audio(url);
      player = { audio, url };
      audio.onended = () => end();
      audio.onerror = unplayable;
      show({ phase: "playing" });
      void audio.play().catch(unplayable);
    } catch {
      unplayable();
    }
  }

  const ongoing = startOngoing({ finish: () => end() });
  show({ phase: "recording", secondsLeft: maxSamples / sampleRateHz });
  void source.microphone
    .start(
      devices,
      hear,
      () => {
        if (phase === "opening" || phase === "recording") fail(microphoneStopped);
      },
      abort.signal,
    )
    .then(
      (stopMicrophone) => {
        release = stopMicrophone;
        if (phase === "over") return void letGo().catch(() => {});
        phase = "recording";
        opened();
      },
      async (error: unknown) => {
        if (phase !== "over") fail(await microphoneFailure(source, error));
      },
    );

  return {
    stop: () => {
      if (phase === "recording") finishRecording();
      else end();
    },
    leave: () => end(),
  };
}
