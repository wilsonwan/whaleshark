import { readAloudSampleRate } from "@whaleshark/protocol";
import { deviceVoice, type VoiceRequest } from "./choice";
import { voiceFor } from "./device";
import type { ReadAloudSource } from "./source";
import { readingGroups, type SpokenUnit } from "./speech";

/** The pieces made and waiting to be heard, past the one being heard. */
export const piecesAhead = 2;

export interface ReadTarget {
  /** The session, or empty for a sample. */
  session: string;
  /** The timeline item, or empty for a sample. */
  item: string;
}

export interface PlayerState {
  status: "idle" | "loading" | "playing" | "paused";
  target: ReadTarget | null;
  /** The index in `units` of the stretch being heard. */
  unit: number;
  units: number;
  /** The block of the message being heard, as `SpokenUnit.leaf` counts. */
  leaf: number | null;
  speed: number;
  failure: string | null;
}

/** Plays samples one after another, without a gap. */
export interface AudioOutput {
  /** Queues samples at 24 kHz after those queued. `onStart` runs as they begin, `onEnd` as they end. */
  play(samples: Float32Array, onStart: () => void, onEnd: () => void): void;
  pause(): void;
  resume(): void;
  /** Stops at once and frees the output. */
  close(): void;
}

export interface PlayRequest extends VoiceRequest {
  target: ReadTarget;
  units: readonly SpokenUnit[];
  onEnd?: (result: "done" | "stopped" | { failure: string }) => void;
}

export interface PlayerOptions {
  sourceFor: (machine: string) => ReadAloudSource | undefined;
  /** Null where the browser engine cannot play audio. */
  output: () => AudioOutput | null;
  speech: () => SpeechSynthesis | undefined;
}

const idle: PlayerState = {
  status: "idle",
  target: null,
  unit: 0,
  units: 0,
  leaf: null,
  speed: 1,
  failure: null,
};

export function decodePcm(audio: string): Float32Array {
  const bytes = Uint8Array.from(atob(audio), (character) => character.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  const samples = new Float32Array(bytes.length / 2);
  for (let index = 0; index < samples.length; index++)
    samples[index] = view.getInt16(index * 2, true) / 32768;
  return samples;
}

/** The sentences of a stretch, for a voice that reads one at a time. */
export function sentencesOf(text: string): string[] {
  return (
    text
      .match(/[^.!?…]+[.!?…]*["')\]]*\s*/g)
      ?.map((part) => part.trim())
      .filter(Boolean) ?? []
  );
}

/** Reads one thing aloud at a time, in this app. */
export const noDeviceVoice =
  "No voice on this device works without the network. Choose a voice in Settings.";

export function createPlayer(options: PlayerOptions) {
  let state = idle;
  let run = 0;
  let output: AudioOutput | null = null;
  let onEnd: PlayRequest["onEnd"];
  let stopReading: (() => void) | undefined;
  const listeners = new Set<() => void>();

  function set(change: Partial<PlayerState>) {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  }

  function finish(token: number, failure: string | null = null, completed = false) {
    if (token !== run) return;
    run++;
    const ended = onEnd;
    onEnd = undefined;
    stopReading?.();
    stopReading = undefined;
    output?.close();
    output = null;
    const speech = options.speech();
    speech?.cancel();
    speech?.resume();
    set({ ...idle, speed: state.speed, failure, target: failure ? state.target : null });
    ended?.(failure ? { failure } : completed ? "done" : "stopped");
  }

  async function fromModel(token: number, source: ReadAloudSource, request: PlayRequest) {
    const audio = options.output();
    if (!audio) return finish(token, "This app cannot play sound.");
    output = audio;
    const status = source.status();
    const first = status.status === "available" ? status.state.voices[0]?.id : undefined;
    const voice = request.cloud
      ? { cloud: request.cloud }
      : { voice: request.voice ?? first ?? "" };
    let queued = 0;
    let heard = 0;
    let wake: (() => void) | undefined;
    const ended = () => {
      heard++;
      wake?.();
    };
    let base = 0;
    for (const group of readingGroups(request.units)) {
      const starts: number[] = [];
      let at = 0;
      for (const unit of group) {
        starts.push(at);
        at += unit.text.length + 1;
      }
      const text = group.map((unit) => unit.text).join("\n");
      let from = 0;
      let reading = "";
      let pieces: readonly { start: number; end: number }[] = [];
      let speed: number | undefined;
      const open = async (at: number) => {
        speed = state.speed;
        const opened = await source.start({ text: text.slice(at), ...voice, speed });
        if (token !== run) {
          if (opened.ok) source.stop(opened.value.reading);
          return false;
        }
        if (!opened.ok) {
          finish(token, opened.failure.message);
          return false;
        }
        from = at;
        ({ reading, pieces } = opened.value);
        const id = reading;
        stopReading = () => source.stop(id);
        return true;
      };
      if (!(await open(0))) return;
      let reopened = false;
      for (let made = 0; made < pieces.length;) {
        while (queued - heard > piecesAhead) {
          await new Promise<void>((resolve) => (wake = resolve));
          if (token !== run) return;
        }
        const changed = state.speed !== speed;
        speed = state.speed;
        const reply = await source.next({ reading, ...(changed && { speed }) });
        if (token !== run) return;
        if (!reply.ok && reply.failure.code === "not_found" && !reopened) {
          reopened = true;
          if (!(await open(from + pieces[made]!.start))) return;
          made = 0;
          continue;
        }
        if (!reply.ok) return finish(token, reply.failure.message);
        reopened = false;
        made = reply.value.piece + 1;
        const start = from + pieces[reply.value.piece]!.start;
        const within = starts.findLastIndex((offset) => offset <= start);
        const unit = base + Math.max(0, within);
        queued++;
        audio.play(
          decodePcm(reply.value.audio),
          () => {
            if (token === run)
              set({ status: "playing", unit, leaf: request.units[unit]?.leaf ?? null });
          },
          ended,
        );
      }
      stopReading = undefined;
      base += group.length;
    }
    while (heard < queued) {
      await new Promise<void>((resolve) => (wake = resolve));
      if (token !== run) return;
    }
    finish(token, null, true);
  }

  async function fromDevice(token: number, speech: SpeechSynthesis, request: PlayRequest) {
    const voice = voiceFor(speech.getVoices(), request.voice);
    for (let unit = 0; unit < request.units.length; unit++) {
      for (const sentence of sentencesOf(request.units[unit]!.text)) {
        const said = await new Promise<"done" | "stopped" | "failed">((resolve) => {
          const utterance = new SpeechSynthesisUtterance(sentence);
          if (voice) utterance.voice = voice;
          utterance.rate = state.speed;
          utterance.onstart = () => {
            if (token === run)
              set({ status: "playing", unit, leaf: request.units[unit]?.leaf ?? null });
          };
          utterance.onend = () => resolve("done");
          utterance.onerror = (event) =>
            resolve(
              event.error === "interrupted" || event.error === "canceled" ? "stopped" : "failed",
            );
          speech.speak(utterance);
        });
        if (token !== run) return;
        if (said === "stopped") return finish(token);
        if (said === "failed") return finish(token, "This device could not say it.");
      }
    }
    finish(token, null, true);
  }

  return {
    state: () => state,
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    play(request: PlayRequest) {
      finish(run);
      const token = run;
      onEnd = request.onEnd;
      set({
        status: "loading",
        target: request.target,
        unit: 0,
        units: request.units.length,
        leaf: null,
        speed: request.speed,
        failure: null,
      });
      if (!request.units.length) return finish(token, "There is nothing to read.");
      if (request.from === deviceVoice) {
        const speech = options.speech();
        if (!speech) return finish(token, "This device has no voice.");
        if (!voiceFor(speech.getVoices(), request.voice)) return finish(token, noDeviceVoice);
        void fromDevice(token, speech, request);
        return;
      }
      const source = options.sourceFor(request.from);
      if (!source || source.status().status !== "available")
        return finish(token, "The connection that reads aloud is not available.");
      void fromModel(token, source, request);
    },
    pause() {
      if (state.status !== "playing" && state.status !== "loading") return;
      output?.pause();
      options.speech()?.pause();
      set({ status: "paused" });
    },
    resume() {
      if (state.status !== "paused") return;
      output?.resume();
      options.speech()?.resume();
      set({ status: "playing" });
    },
    setSpeed(speed: number) {
      set({ speed });
    },
    stop() {
      if (state.status !== "idle" || state.failure) finish(run);
    },
    /** Stops when it reads from this session. */
    leave(session: string) {
      if (state.target?.session === session) finish(run);
    },
  };
}

export type Player = ReturnType<typeof createPlayer>;

/** Plays through Web Audio at 24 kHz. Null where the browser engine has no Web Audio. */
export function webAudioOutput(): AudioOutput | null {
  if (typeof AudioContext === "undefined") return null;
  const context = new AudioContext({ sampleRate: readAloudSampleRate });
  let until = 0;
  const pending = new Set<{ at: number; onStart: () => void }>();
  const timer = setInterval(() => {
    for (const entry of pending) {
      if (context.currentTime + 0.02 < entry.at) continue;
      pending.delete(entry);
      entry.onStart();
    }
  }, 50);
  return {
    play(samples, onStart, onEnd) {
      if (samples.length === 0) {
        onStart();
        onEnd();
        return;
      }
      const buffer = context.createBuffer(1, samples.length, readAloudSampleRate);
      buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
      const node = context.createBufferSource();
      node.buffer = buffer;
      node.connect(context.destination);
      const at = Math.max(context.currentTime + 0.05, until);
      until = at + buffer.duration;
      node.onended = onEnd;
      pending.add({ at, onStart });
      node.start(at);
    },
    pause: () => void context.suspend(),
    resume: () => void context.resume(),
    close() {
      clearInterval(timer);
      pending.clear();
      void context.close();
    },
  };
}
