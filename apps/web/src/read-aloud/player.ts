import { readAloudSampleRate } from "@whaleshark/protocol";
import { deviceVoice, type VoiceRequest } from "./choice";
import { voiceFor } from "./device";
import type { ReadAloudSource } from "./source";
import { readingGroups, type SpokenUnit, type SpokenWord, type ReadingStart } from "./speech";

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
  word: SpokenWord | null;
  following: boolean;
  speed: number;
  failure: string | null;
}

/** Plays samples one after another, without a gap. */
export interface AudioOutput {
  /** Queues samples at 24 kHz after those queued. `onStart` runs as they begin, `onEnd` as they end. */
  play(
    samples: Float32Array,
    onStart: () => void,
    onEnd: () => void,
    onProgress?: (fraction: number) => void,
  ): void;
  pause(): void;
  resume(): void;
  /** Stops at once and frees the output. */
  close(): void;
}

export interface PlayRequest extends VoiceRequest {
  target: ReadTarget;
  start?: ReadingStart;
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
  word: null,
  following: true,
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

interface Cue {
  unit: number;
  word: SpokenWord;
  start: number;
  end: number;
}

function timing(text: string, cues: Cue[], until = text.length) {
  let weight = 0;
  const starts = cues.map(({ start, end }, i) => {
    const before = weight;
    const gap = text.slice(end, cues[i + 1]?.start ?? until);
    weight +=
      2 + Math.sqrt(end - start) * 2 + (/[.!?…]/.test(gap) ? 5 : /[,;:—]/.test(gap) ? 2 : 0);
    return before;
  });
  return {
    duration: weight * 60,
    at: (fraction: number) => cues[starts.findLastIndex((start) => start <= fraction * weight)],
  };
}

export function createPlayer(options: PlayerOptions) {
  let state = idle;
  let run = 0;
  let active: PlayRequest | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let pausedAt = 0;
  let resumed = 0;
  let startOnResume: (() => void) | undefined;
  let waiting: (() => void) | undefined;
  const elapsed = () => pausedAt + (state.status === "paused" ? 0 : performance.now() - resumed);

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
    active = undefined;
    startOnResume = undefined;
    waiting?.();
    waiting = undefined;
    clearInterval(timer);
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

  function mark(token: number, unit: number, cue?: Cue) {
    if (token !== run) return;
    if (state.status === "paused") {
      if (state.leaf === null) startOnResume = () => mark(token, unit, cue);
      return;
    }
    const word = cue?.word ?? null;
    const index = cue?.unit ?? unit;
    if (
      state.status === "playing" &&
      state.unit === index &&
      state.word === word &&
      state.leaf !== null
    )
      return;
    set({ status: "playing", unit: index, leaf: active?.units[index]?.leaf ?? null, word });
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
    if (!request.cloud) active = { ...request, voice: request.voice ?? first ?? null };
    let queued = 0;
    let heard = 0;
    let playing = 0;
    const ended = () => {
      heard++;
      if (token === run) waiting?.();
    };
    for (const group of readingGroups(request.units, undefined, undefined, request.start)) {
      const starts: number[] = [];
      let at = 0;
      for (const unit of group) {
        starts.push(at);
        at += unit.text.length + 1;
      }
      const text = group.map((unit) => unit.text).join("\n");
      const cues = group.flatMap((part, i) => {
        const offset = part.offset ?? 0;
        const base = starts[i]! - offset;
        return (part.words ?? [])
          .filter((word) => word.start < offset + part.text.length && word.end > offset)
          .map((word) => ({
            unit: part.index,
            word,
            start: base + word.start,
            end: base + word.end,
          }));
      });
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
      if (!(await open(0)) || token !== run) return;
      let reopened = false;
      for (let made = 0; made < pieces.length;) {
        while (queued - heard > piecesAhead) {
          await new Promise<void>((resolve) => (waiting = resolve));
          if (token !== run) return;
        }
        const changed = state.speed !== speed;
        speed = state.speed;
        const reply = await source.next({ reading, ...(changed && { speed }) });
        if (token !== run) return;
        if (!reply.ok && reply.failure.code === "not_found" && !reopened) {
          reopened = true;
          if (!(await open(from + pieces[made]!.start)) || token !== run) return;
          made = 0;
          continue;
        }
        if (!reply.ok) return finish(token, reply.failure.message);
        reopened = false;
        made = reply.value.piece + 1;
        const start = from + pieces[reply.value.piece]!.start;
        const within = starts.findLastIndex((offset) => offset <= start);
        const unit = group[Math.max(0, within)]!.index;
        const end = from + pieces[reply.value.piece]!.end;
        const clock = timing(
          text,
          cues.filter((cue) => cue.start < end && cue.end > start),
          end,
        );
        const number = ++queued;
        audio.play(
          decodePcm(reply.value.audio),
          () => {
            if (number <= playing) return;
            playing = number;
            mark(token, unit, clock.at(0));
          },
          ended,
          (fraction) => {
            if (number === playing) mark(token, unit, clock.at(fraction));
          },
        );
      }
      stopReading = undefined;
    }
    while (heard < queued) {
      await new Promise<void>((resolve) => (waiting = resolve));
      if (token !== run) return;
    }
    finish(token, null, true);
  }

  async function fromDevice(token: number, speech: SpeechSynthesis, request: PlayRequest) {
    const voice = voiceFor(speech.getVoices(), request.voice);
    if (voice) active = { ...request, voice: voice.voiceURI };
    for (let unit = request.start?.unit ?? 0; unit < request.units.length; unit++) {
      const passage = request.units[unit]!;
      let cursor = 0;
      const words = passage.words ?? [];
      let offset = unit === request.start?.unit ? request.start.offset : 0;
      for (const sentence of sentencesOf(passage.text.slice(offset))) {
        const start = passage.text.indexOf(sentence, offset);
        offset = start + sentence.length;
        const cues: Cue[] = [];
        while (cursor < words.length && words[cursor]!.start < offset) {
          const word = words[cursor++]!;
          if (word.end > start)
            cues.push({ unit, word, start: word.start - start, end: word.end - start });
        }
        const clock = timing(sentence, cues);
        const said = await new Promise<"done" | "stopped" | "failed">((resolve) => {
          const utterance = new SpeechSynthesisUtterance(sentence);
          if (voice) utterance.voice = voice;
          utterance.rate = state.speed;
          let started = false;
          let ended = false;
          let boundaries = false;
          utterance.onstart = () => {
            if (token !== run || started || ended) return;
            started = true;
            pausedAt = 0;
            resumed = performance.now();
            mark(token, unit, cues[0]);
            if (cues.length > 1)
              timer = setInterval(() => {
                mark(token, unit, clock.at((elapsed() * utterance.rate) / clock.duration));
              }, 40);
          };
          utterance.onboundary = (event) => {
            if (
              token !== run ||
              ended ||
              !started ||
              state.status === "paused" ||
              (event.name && event.name !== "word")
            )
              return;
            const cue = cues.findLast((cue) => cue.start <= event.charIndex);
            if (!cue) return;
            if (!boundaries) clearInterval(timer);
            boundaries = true;
            mark(token, unit, cue);
          };
          const end = (result: "done" | "stopped" | "failed") => {
            if (ended) return;
            ended = true;
            if (token === run) clearInterval(timer);
            resolve(result);
          };
          utterance.onend = () => end("done");
          utterance.onerror = (event) =>
            end(event.error === "interrupted" || event.error === "canceled" ? "stopped" : "failed");
          speech.speak(utterance);
        });
        if (token !== run) return;
        if (said === "stopped") return finish(token);
        if (said === "failed") return finish(token, "This device could not say it.");
      }
    }
    finish(token, null, true);
  }

  function play(request: PlayRequest) {
    finish(run);
    const token = run;
    active = request;
    onEnd = request.onEnd;
    set({
      status: "loading",
      target: request.target,
      unit: request.start?.unit ?? 0,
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
  }

  return {
    state: () => state,
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    play,
    jump(start: ReadingStart) {
      if (active) play({ ...active, start, speed: state.speed });
    },
    current: () => active,
    follow(following: boolean) {
      if (active && following !== state.following) set({ following });
    },
    pause() {
      if (state.status !== "playing" && state.status !== "loading") return;
      pausedAt = elapsed();
      output?.pause();
      options.speech()?.pause();
      set({ status: "paused" });
    },
    resume() {
      if (state.status !== "paused") return;
      resumed = performance.now();
      output?.resume();
      options.speech()?.resume();
      set({ status: state.leaf === null ? "loading" : "playing" });
      startOnResume?.();
      startOnResume = undefined;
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
  const pending = new Set<() => void>();
  const timer = setInterval(() => {
    if (context.state === "running") for (const tick of pending) tick();
  }, 30);
  return {
    play(samples, onStart, onEnd, onProgress) {
      if (samples.length === 0) {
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
      let started = false;
      const tick = () => {
        const position = context.currentTime - at;
        if (position < 0) return;
        if (!started) onStart();
        started = true;
        onProgress?.(Math.min(1, position / buffer.duration));
      };
      node.onended = () => {
        pending.delete(tick);
        onEnd();
      };
      pending.add(tick);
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
