import { dictationSampleRate } from "@whaleshark/protocol";

/** The samples voice detection reads at a time: 32 ms. */
export const frameSamples = 512;
/** A frame is speech when its probability is at least this. */
export const speechProbability = 0.5;

const msToSamples = (ms: number) => (dictationSampleRate * ms) / 1000;

/** A pause this long cuts a piece that holds at least `longPauseMinPiece`. */
export const longPause = msToSamples(600);
export const longPauseMinPiece = msToSamples(3000);
/** A pause this long cuts a piece that holds at least `shortPauseMinPiece`. */
export const shortPause = msToSamples(300);
export const shortPauseMinPiece = msToSamples(15_000);
/** The most whole frames in a piece: those within 30 seconds. */
export const maxPieceFrames = Math.floor(msToSamples(30_000) / frameSamples);
/** A piece that reaches its longest is cut at the quietest frame within its last 5 seconds. */
export const quietWindowFrames = Math.floor(msToSamples(5000) / frameSamples);
/** A piece with less speech than this is dropped. */
export const minSpeech = msToSamples(250);
/** What is kept of the silence at each end of a piece. */
export const edgeMargin = msToSamples(200);
/** A run of silence inside a piece longer than this is shortened to `shortenedSilence`. */
export const longSilence = msToSamples(1000);
export const shortenedSilence = msToSamples(300);

/** A piece, with its silence removed, or `null` when it holds too little speech to decode. */
export type Piece = Int16Array | null;

/** A piece cut off, and the position where the next piece starts. */
export interface Cut {
  piece: Piece;
  next: number;
}

/**
 * Cuts a stream of audio into pieces at pauses. It is given whole frames with the probability that
 * each is speech, never more than one piece of them is held, and it does no work on a clock or on
 * the engine. Positions are counted in samples from the start of the stream.
 */
export class PieceCutter {
  #samples: Int16Array | undefined = new Int16Array((maxPieceFrames + 1) * frameSamples);
  #probabilities = new Float32Array(maxPieceFrames);
  #frames = 0;
  #start = 0;
  #pauseStart = 0;
  #pauseFrames = 0;

  /** The position of the first sample of the piece being held. */
  get start(): number {
    return this.#start;
  }

  /** The position after the last sample of the piece being held. */
  get end(): number {
    return this.#start + this.#frames * frameSamples;
  }

  /** The samples of the piece being held. */
  get heldSamples(): number {
    return this.#frames * frameSamples;
  }

  /** A copy of the samples between two positions of the piece being held. */
  slice(from: number, to: number): Int16Array {
    return (this.#samples ?? new Int16Array(0)).slice(from - this.#start, to - this.#start);
  }

  /**
   * Takes `pcm`, a whole number of frames, with the probability of each frame. Returns the pieces
   * it cut, in order.
   */
  push(pcm: Int16Array, probabilities: Float32Array): Cut[] {
    const samples = this.#samples;
    if (samples === undefined) return [];
    const cuts: Cut[] = [];
    for (let frame = 0; frame < probabilities.length; frame++) {
      const probability = probabilities[frame] as number;
      samples.set(pcm.subarray(frame * frameSamples, (frame + 1) * frameSamples), this.heldSamples);
      this.#probabilities[this.#frames] = probability;
      if (probability >= speechProbability) {
        this.#pauseFrames = 0;
      } else {
        if (this.#pauseFrames === 0) this.#pauseStart = this.#frames;
        this.#pauseFrames++;
      }
      this.#frames++;
      const cutAt = this.#cutAt();
      if (cutAt !== undefined) cuts.push(this.#cut(cutAt));
    }
    return cuts;
  }

  /** Cuts everything held, with the samples after the last whole frame, as the last piece. */
  finish(rest: Int16Array): Piece {
    const samples = this.#samples;
    if (samples === undefined) return null;
    samples.set(rest, this.heldSamples);
    const piece = this.#trim(this.#frames, rest.length);
    this.#start = this.#start + this.#frames * frameSamples + rest.length;
    this.#frames = 0;
    this.#pauseFrames = 0;
    return piece;
  }

  /** Drops the samples held, and every later `push` and `finish` holds nothing. */
  dispose(): void {
    this.#samples = undefined;
    this.#frames = 0;
    this.#pauseFrames = 0;
  }

  /** The number of frames to cut off the front, when the piece is to be cut now. */
  #cutAt(): number | undefined {
    if (this.#pauseFrames > 0) {
      const pause = this.#pauseFrames * frameSamples;
      const before = this.#pauseStart * frameSamples;
      if (
        (pause >= shortPause && before >= shortPauseMinPiece) ||
        (pause >= longPause && before >= longPauseMinPiece)
      ) {
        return this.#pauseStart + Math.floor(this.#pauseFrames / 2);
      }
    }
    if (this.#frames < maxPieceFrames) return undefined;
    const from = Math.max(0, this.#frames - quietWindowFrames);
    let quietest = from;
    for (let frame = from; frame < this.#frames; frame++) {
      if ((this.#probabilities[frame] as number) <= (this.#probabilities[quietest] as number)) {
        quietest = frame;
      }
    }
    return this.#isSpeech(quietest) ? this.#frames : quietest + 1;
  }

  #cut(frames: number): Cut {
    const samples = this.#samples as Int16Array;
    const piece = this.#trim(frames, 0);
    const kept = this.#frames - frames;
    samples.copyWithin(0, frames * frameSamples, this.#frames * frameSamples);
    this.#probabilities.copyWithin(0, frames, this.#frames);
    this.#start += frames * frameSamples;
    this.#frames = kept;
    let run = 0;
    while (run < kept && !this.#isSpeech(kept - 1 - run)) run++;
    this.#pauseFrames = run;
    this.#pauseStart = kept - run;
    return { piece, next: this.#start };
  }

  #isSpeech(frame: number): boolean {
    return (this.#probabilities[frame] as number) >= speechProbability;
  }

  /** The first `frames` frames and `extra` samples after them, without silence, or `null`. */
  #trim(frames: number, extra: number): Piece {
    const samples = this.#samples as Int16Array;
    let first = -1;
    let last = -1;
    let speech = 0;
    for (let frame = 0; frame < frames; frame++) {
      if (!this.#isSpeech(frame)) continue;
      if (first < 0) first = frame;
      last = frame;
      speech++;
    }
    if (speech * frameSamples < minSpeech) return null;
    const total = frames * frameSamples + extra;
    const segments: [number, number][] = [];
    const keep = (from: number, to: number) => {
      const previous = segments.at(-1);
      if (previous !== undefined && previous[1] === from) previous[1] = to;
      else segments.push([from, to]);
    };
    keep(Math.max(0, first * frameSamples - edgeMargin), first * frameSamples);
    for (let frame = first; frame <= last;) {
      let end = frame + 1;
      const isSpeech = this.#isSpeech(frame);
      while (end <= last && this.#isSpeech(end) === isSpeech) end++;
      const from = frame * frameSamples;
      const to = end * frameSamples;
      if (!isSpeech && to - from > longSilence) {
        keep(from, from + shortenedSilence / 2);
        keep(to - shortenedSilence / 2, to);
      } else {
        keep(from, to);
      }
      frame = end;
    }
    keep((last + 1) * frameSamples, Math.min(total, (last + 1) * frameSamples + edgeMargin));
    let length = 0;
    for (const [from, to] of segments) length += to - from;
    const piece = new Int16Array(length);
    let at = 0;
    for (const [from, to] of segments) {
      piece.set(samples.subarray(from, to), at);
      at += to - from;
    }
    return piece;
  }
}
