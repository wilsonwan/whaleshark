import { deviceVoice, type VoiceRequest } from "./choice";
import { voiceFor } from "./device";
import { type AudioOutput, decodePcm, sentencesOf } from "./player";
import type { ReadAloudSource } from "./source";

export interface NarratorOptions {
  texts: readonly string[];
  voice: VoiceRequest;
  sourceFor: (machine: string) => ReadAloudSource | undefined;
  /** Null where the browser engine cannot play audio. */
  output: () => AudioOutput | null;
  speech: () => SpeechSynthesis | undefined;
  /** Runs once, when a sentence cannot be said. */
  onFailure: (message: string) => void;
}

/** Reads short texts aloud, each when it is asked for. A model makes the next one ahead. */
export function createNarrator(options: NarratorOptions) {
  return options.voice.from === deviceVoice ? fromDevice(options) : fromModel(options);
}

function fromDevice({ texts, voice: { voice, speed }, speech, onFailure }: NarratorOptions) {
  let run = 0;
  const hush = () => {
    run++;
    speech()?.cancel();
    speech()?.resume();
  };
  return {
    async say(index: number, onStart: () => void) {
      const token = run;
      const says = speech();
      const chosen = voiceFor(says?.getVoices() ?? [], voice);
      if (!says || !chosen) return onFailure("This device has no voice.");
      for (const sentence of sentencesOf(texts[index]!)) {
        if (token !== run) return;
        const isSaid = await new Promise<boolean>((resolve) => {
          const utterance = new SpeechSynthesisUtterance(sentence);
          utterance.voice = chosen;
          utterance.rate = speed;
          utterance.onstart = onStart;
          utterance.onend = () => resolve(true);
          utterance.onerror = ({ error }) =>
            resolve(error === "interrupted" || error === "canceled");
          says.speak(utterance);
        });
        if (!isSaid) return onFailure("This device could not say it.");
      }
    },
    pause: () => speech()?.pause(),
    resume: () => speech()?.resume(),
    hush,
    close: hush,
  };
}

function fromModel({ texts, voice, sourceFor, output, onFailure }: NarratorOptions) {
  const made = new Map<number, Promise<Float32Array[] | undefined>>();
  let making: Promise<unknown> = Promise.resolve();
  let audio: AudioOutput | null = null;
  let leave: () => void = () => {};
  let isClosed = false;
  let hasFailed = false;

  function fail(message: string) {
    if (!hasFailed && !isClosed) onFailure(message);
    hasFailed = true;
    return undefined;
  }

  async function make(text: string): Promise<Float32Array[] | undefined> {
    const source = sourceFor(voice.from);
    const status = source?.status();
    if (isClosed || hasFailed) return undefined;
    if (!source || status?.status !== "available")
      return fail("The connection that reads aloud is not available.");
    const by = voice.cloud
      ? { cloud: voice.cloud }
      : { voice: voice.voice ?? status.state.voices[0]?.id ?? "" };
    const opened = await source.start({ text, ...by, speed: voice.speed });
    if (!opened.ok) return fail(opened.failure.message);
    const { reading, pieces } = opened.value;
    const samples: Float32Array[] = [];
    for (let piece = 0; piece < pieces.length;) {
      if (isClosed) {
        source.stop(reading);
        return undefined;
      }
      const reply = await source.next({ reading });
      if (!reply.ok) return fail(reply.failure.message);
      samples.push(decodePcm(reply.value.audio));
      piece = reply.value.piece + 1;
    }
    return samples;
  }

  function prepared(index: number) {
    const text = texts[index];
    if (text === undefined) return Promise.resolve(undefined);
    const known = made.get(index);
    if (known) return known;
    const next = making.then(() => make(text));
    making = next;
    made.set(index, next);
    return next;
  }

  function hush() {
    audio?.close();
    audio = null;
    leave();
  }

  return {
    async say(index: number, onStart: () => void) {
      let isLeft = false;
      const left = new Promise<void>((resolve) => {
        leave = () => {
          isLeft = true;
          resolve();
        };
      });
      audio ??= output();
      const speaker = audio;
      if (!speaker) return fail("This app cannot play sound.");
      const samples = await Promise.race([prepared(index), left]);
      if (isLeft || !samples?.length) return;
      void prepared(index + 1);
      const said = Promise.all(
        samples.map(
          (piece, at) =>
            new Promise<void>((resolve) =>
              speaker.play(piece, at === 0 ? onStart : () => {}, resolve),
            ),
        ),
      );
      await Promise.race([said, left]);
    },
    pause: () => audio?.pause(),
    resume: () => audio?.resume(),
    hush,
    close() {
      isClosed = true;
      hush();
    },
  };
}
