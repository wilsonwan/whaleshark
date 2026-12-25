import type { ProofSentence } from "@whaleshark/protocol";

/** Says the sentences of a film. */
export interface Narrator {
  /** Resolves once the sentence was said, or could not be. `onStart` runs as it begins. */
  say(index: number, onStart: () => void): Promise<void>;
  pause(): void;
  resume(): void;
  /** Leaves off in the middle of a sentence. */
  hush(): void;
}

export interface FilmState {
  /** In milliseconds. */
  time: number;
  isPlaying: boolean;
  /** Whether the picture stands still until the voice is ready or done. */
  isWaiting: boolean;
}

/** A sentence that began at most this long before the place where the film goes on is said in full. */
const catchUpMs = 400;
/** The longest step of one frame, in case the window was hidden meanwhile. */
const maxStepMs = 250;

/** The time of a video with sentences. The picture waits for a sentence that takes longer than its time. */
export class Film {
  readonly #duration: number;
  readonly #sentences: readonly ProofSentence[];
  #narrator: Narrator | undefined;
  #state: FilmState = { time: 0, isPlaying: false, isWaiting: false };
  /** The first sentence that was not said yet. */
  #next = 0;
  #speaking: { isHeard: boolean } | undefined;
  #tickedAt: number | undefined;
  readonly #listeners = new Set<() => void>();

  constructor(duration: number, sentences: readonly ProofSentence[]) {
    this.#duration = duration;
    this.#sentences = sentences;
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  state = () => this.#state;

  /** Without one, the film is silent. */
  narrate(narrator: Narrator | undefined) {
    this.#hush();
    this.#narrator = narrator;
    this.#next = this.#nextAt(this.#state.time);
  }

  play() {
    if (this.#state.isPlaying) return;
    if (this.#state.time >= this.#duration) this.seek(0);
    this.#tickedAt = undefined;
    if (this.#speaking) this.#narrator?.resume();
    this.#set({ isPlaying: true });
  }

  pause() {
    if (!this.#state.isPlaying) return;
    if (this.#speaking) this.#narrator?.pause();
    this.#set({ isPlaying: false, isWaiting: false });
  }

  seek(time: number) {
    this.#hush();
    const next = Math.min(this.#duration, Math.max(0, Math.round(time)));
    this.#next = this.#nextAt(next);
    this.#tickedAt = undefined;
    this.#set({ time: next, isWaiting: false });
  }

  /** Goes on to `now`. `shown` is the time of the picture, while a video gives it. */
  tick(now: number, shown?: number) {
    const { time, isPlaying } = this.#state;
    const step = Math.min(maxStepMs, now - (this.#tickedAt ?? now));
    this.#tickedAt = now;
    if (!isPlaying) return;
    if (this.#speaking && !this.#speaking.isHeard) return this.#set({ isWaiting: true });
    const to = Math.min(this.#duration, Math.round(Math.max(time, shown ?? time + step)));
    const sentence = this.#narrator && this.#sentences[this.#next];
    const isDue = sentence !== undefined && to >= sentence.at;
    if (this.#speaking && (isDue || to >= this.#duration))
      return this.#set({ time: isDue ? Math.max(time, sentence.at) : to, isWaiting: true });
    if (isDue) {
      this.#say(this.#next++);
      return this.#set({ time: Math.max(time, sentence.at), isWaiting: true });
    }
    this.#set({ time: to, isWaiting: false, isPlaying: to < this.#duration });
  }

  #say(index: number) {
    const speaking = { isHeard: false };
    this.#speaking = speaking;
    void this.#narrator!.say(index, () => {
      speaking.isHeard = true;
    }).then(() => {
      if (this.#speaking === speaking) this.#speaking = undefined;
    });
  }

  #hush() {
    if (this.#speaking) this.#narrator?.hush();
    this.#speaking = undefined;
  }

  #nextAt(time: number): number {
    const next = this.#sentences.findIndex(({ at }) => at >= time - catchUpMs);
    return next === -1 ? this.#sentences.length : next;
  }

  #set(change: Partial<FilmState>) {
    const next = { ...this.#state, ...change };
    const isSame = (Object.keys(next) as (keyof FilmState)[]).every(
      (name) => next[name] === this.#state[name],
    );
    if (isSame) return;
    this.#state = next;
    for (const listener of this.#listeners) listener();
  }
}

/** The sentence that belongs to a moment, or undefined before the first. */
export const sentenceAt = (sentences: readonly ProofSentence[], time: number) =>
  sentences.findLast(({ at }) => at <= time);
