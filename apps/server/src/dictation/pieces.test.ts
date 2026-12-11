import { describe, expect, test } from "vite-plus/test";
import {
  edgeMargin,
  frameSamples,
  maxPieceFrames,
  PieceCutter,
  quietWindowFrames,
  type Piece,
} from "./pieces.ts";

const speech = 0.9;
const quiet = 0.05;
const none = new Int16Array(0);

/** Frames of speech, each filled with `level`, or of silence. */
function frames(count: number, probability: number, level = probability >= 0.5 ? 1000 : 0) {
  return {
    pcm: new Int16Array(count * frameSamples).fill(level),
    probabilities: new Float32Array(count).fill(probability),
  };
}

function feed(cutter: PieceCutter, ...parts: ReturnType<typeof frames>[]): Piece[] {
  return parts.flatMap(({ pcm, probabilities }) =>
    cutter.push(pcm, probabilities).map((cut) => cut.piece),
  );
}

function push(cutter: PieceCutter, probabilities: Float32Array): Piece[] {
  const pcm = new Int16Array(probabilities.length * frameSamples).fill(1000);
  return cutter.push(pcm, probabilities).map((cut) => cut.piece);
}

const samplesOf = (piece: Piece) => (piece as Int16Array).length;

describe("cutting at a pause", () => {
  test("a pause of 600 ms cuts a piece that holds 3 seconds, and not one that holds less", () => {
    const longEnough = new PieceCutter();
    expect(feed(longEnough, frames(94, speech), frames(18, quiet))).toEqual([]);
    expect(feed(longEnough, frames(1, quiet))).toHaveLength(1);

    const tooShort = new PieceCutter();
    expect(feed(tooShort, frames(93, speech), frames(40, quiet))).toEqual([]);
  });

  test("a pause of 300 ms cuts a piece that holds 15 seconds, and not one that holds less", () => {
    const longEnough = new PieceCutter();
    expect(feed(longEnough, frames(469, speech), frames(9, quiet))).toEqual([]);
    expect(feed(longEnough, frames(1, quiet))).toHaveLength(1);

    const shorter = new PieceCutter();
    expect(feed(shorter, frames(468, speech), frames(18, quiet))).toEqual([]);
    expect(feed(shorter, frames(1, quiet))).toHaveLength(1);
  });

  test("a cut falls in the middle of the pause, and the rest of the pause starts the next piece", () => {
    const cutter = new PieceCutter();
    const cuts = feed(cutter, frames(100, speech), frames(19, quiet));
    expect(samplesOf(cuts[0] as Piece)).toBe(100 * frameSamples + edgeMargin);
    expect(cutter.start).toBe((100 + 9) * frameSamples);
    expect(cutter.heldSamples).toBe(10 * frameSamples);
    const next = feed(cutter, frames(100, speech));
    expect(next).toEqual([]);
    const last = cutter.finish(none);
    expect(samplesOf(last)).toBe(edgeMargin + 100 * frameSamples);
  });

  test("a speech frame in a pause ends it", () => {
    const cutter = new PieceCutter();
    expect(
      feed(cutter, frames(100, speech), frames(18, quiet), frames(1, speech), frames(18, quiet)),
    ).toEqual([]);
  });

  test("the pause that ends one piece does not count for the next", () => {
    const cutter = new PieceCutter();
    feed(cutter, frames(100, speech), frames(19, quiet));
    expect(feed(cutter, frames(100, quiet))).toEqual([]);
  });
});

describe("the longest piece", () => {
  test("35 seconds of speech give a piece of 30 seconds and one of 5", () => {
    const cutter = new PieceCutter();
    const cuts = feed(cutter, frames(Math.floor((35 * 16000) / frameSamples), speech));
    expect(cuts).toHaveLength(1);
    expect(maxPieceFrames).toBe(937);
    expect(samplesOf(cuts[0] as Piece)).toBe(937 * frameSamples);
    expect(cutter.start).toBe(937 * frameSamples);
    expect(samplesOf(cutter.finish(none))).toBe((1093 - 937) * frameSamples);
  });

  test("a piece that reaches it is cut at the quietest frame of its last 5 seconds", () => {
    const cutter = new PieceCutter();
    const before = maxPieceFrames - quietWindowFrames;
    const probabilities = new Float32Array(maxPieceFrames).fill(speech);
    probabilities[before] = 0.6;
    probabilities[before + 10] = 0.2;
    probabilities[before + 20] = 0.2;
    const cuts = push(cutter, probabilities);
    expect(quietWindowFrames).toBe(156);
    expect(samplesOf(cuts[0] as Piece)).toBe((before + 21) * frameSamples);
    expect(cutter.start).toBe((before + 21) * frameSamples);
    expect(cutter.heldSamples).toBe((maxPieceFrames - before - 21) * frameSamples);
  });

  test("a quietest frame older than 5 seconds does not count", () => {
    const cutter = new PieceCutter();
    const probabilities = new Float32Array(maxPieceFrames).fill(speech);
    probabilities[maxPieceFrames - quietWindowFrames - 1] = 0.7;
    const cuts = push(cutter, probabilities);
    expect(samplesOf(cuts[0] as Piece)).toBe(maxPieceFrames * frameSamples);
  });
});

describe("the shortest piece", () => {
  test("a piece with less than 250 ms of speech is dropped", () => {
    const dropped = new PieceCutter();
    expect(feed(dropped, frames(7, speech), frames(100, quiet))).toEqual([]);
    expect(dropped.finish(none)).toBeNull();

    const kept = new PieceCutter();
    feed(kept, frames(8, speech), frames(2, quiet));
    expect(samplesOf(kept.finish(none))).toBe(8 * frameSamples + 2 * frameSamples);
  });

  test("a piece with too little speech is dropped when a pause cuts it", () => {
    const cutter = new PieceCutter();
    const cuts = feed(cutter, frames(94, quiet), frames(1, speech), frames(19, quiet));
    expect(cuts).toEqual([null]);
    expect(cutter.heldSamples).toBe(10 * frameSamples);
  });
});

describe("removing silence", () => {
  test("the silence at each end is cut to a margin of 200 ms", () => {
    const cutter = new PieceCutter();
    feed(cutter, frames(100, quiet), frames(20, speech), frames(18, quiet));
    expect(samplesOf(cutter.finish(none))).toBe(edgeMargin + 20 * frameSamples + edgeMargin);
  });

  test("the margin keeps the samples next to the speech", () => {
    const cutter = new PieceCutter();
    const lead = frames(10, quiet, 7);
    const tail = frames(10, quiet, 9);
    feed(cutter, lead, frames(20, speech, 1000), tail);
    const piece = cutter.finish(none) as Int16Array;
    expect(Array.from(piece.subarray(0, edgeMargin))).toEqual(Array(edgeMargin).fill(7));
    expect(piece.at(edgeMargin)).toBe(1000);
    expect(Array.from(piece.subarray(-edgeMargin))).toEqual(Array(edgeMargin).fill(9));
  });

  test("a run of silence inside a piece of more than 1 second is shortened to 300 ms", () => {
    const shortened = new PieceCutter();
    feed(shortened, frames(10, speech), frames(32, quiet, 5), frames(10, speech));
    expect(samplesOf(shortened.finish(none))).toBe(20 * frameSamples + 4800);

    const kept = new PieceCutter();
    feed(kept, frames(10, speech), frames(31, quiet, 5), frames(10, speech));
    expect(samplesOf(kept.finish(none))).toBe(20 * frameSamples + 31 * frameSamples);
  });

  test("a shortened run keeps its first and its last 150 ms", () => {
    const cutter = new PieceCutter();
    const run = frames(60, quiet);
    run.pcm.fill(3, 0, 2400);
    run.pcm.fill(4, run.pcm.length - 2400);
    feed(cutter, frames(10, speech), run, frames(10, speech));
    const piece = cutter.finish(none) as Int16Array;
    const middle = Array.from(piece.subarray(10 * frameSamples, 10 * frameSamples + 4800));
    expect(middle).toEqual([...Array(2400).fill(3), ...Array(2400).fill(4)]);
  });

  test("the samples after the last whole frame are part of the last piece", () => {
    const cutter = new PieceCutter();
    feed(cutter, frames(20, speech));
    const rest = new Int16Array(300).fill(8);
    const piece = cutter.finish(rest) as Int16Array;
    expect(piece.length).toBe(20 * frameSamples + 300);
    expect(piece.at(-1)).toBe(8);
  });

  test("a finish with nothing held cuts nothing", () => {
    const cutter = new PieceCutter();
    expect(cutter.finish(none)).toBeNull();
    expect(cutter.finish(new Int16Array(100))).toBeNull();
  });
});

describe("positions", () => {
  test("a cut says where the next piece starts, also when one push cuts twice", () => {
    const cutter = new PieceCutter();
    const probabilities = new Float32Array([
      ...new Float32Array(100).fill(speech),
      ...new Float32Array(19).fill(quiet),
      ...new Float32Array(100).fill(speech),
      ...new Float32Array(19).fill(quiet),
    ]);
    const cuts = cutter.push(new Int16Array(probabilities.length * frameSamples), probabilities);
    expect(cuts.map((cut) => cut.next)).toEqual([109 * frameSamples, 228 * frameSamples]);
    expect(cutter.start).toBe(228 * frameSamples);
  });

  test("a piece starts where the one before ended", () => {
    const cutter = new PieceCutter();
    feed(cutter, frames(100, speech), frames(19, quiet), frames(100, speech));
    expect(cutter.start).toBe(109 * frameSamples);
    expect(cutter.end).toBe(219 * frameSamples);
    const slice = cutter.slice(cutter.start + 5, cutter.start + 15);
    expect(slice).toHaveLength(10);
  });

  test("a disposed cutter holds nothing and takes nothing", () => {
    const cutter = new PieceCutter();
    feed(cutter, frames(100, speech));
    cutter.dispose();
    expect(cutter.heldSamples).toBe(0);
    expect(feed(cutter, frames(1000, speech))).toEqual([]);
    expect(cutter.heldSamples).toBe(0);
    expect(cutter.finish(none)).toBeNull();
  });
});
