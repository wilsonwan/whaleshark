import { describe, expect, test } from "vite-plus/test";
import { headAfter, headBefore, type Turns } from "./heads.ts";
import type { TurnPoint } from "./store.ts";

const turn = (number: number, more: Partial<TurnPoint> = {}): TurnPoint => ({
  turn: number,
  at: 0,
  untaken: false,
  shared: false,
  reference: "c",
  ...more,
});

const all = (turns: TurnPoint[], more: Partial<Turns> = {}): Turns => ({
  turns,
  whole: true,
  switchedAt: 0,
  now: { copyOf: { reference: "c" } },
  ...more,
});

const fork = (upTo: TurnPoint["point"]) => ({ copyOf: { reference: "c", upTo } });

describe("an agent that names its own messages", () => {
  const turns = [1, 5, 9].map((number) => turn(number, { point: { before: `m${number}` } }));

  test("goes back to right before one, or starts anew before the first", () => {
    expect(headBefore(all(turns), 1)).toEqual(fork({ before: "m5" }));
    expect(headBefore(all(turns), 0)).toEqual({});
    expect(headBefore(all(turns, { switchedAt: 3 }), 0)).toEqual({ handover: 3 });
    expect(headBefore(all(turns, { whole: false }), 0)).toEqual(fork({ before: "m1" }));
  });

  test("goes on after one from right before the next, and after the last from the whole", () => {
    expect(headAfter(all(turns), 0)).toEqual(fork({ before: "m5" }));
    expect(headAfter(all(turns), 2)).toEqual({ copyOf: { reference: "c" } });
    expect(headAfter(all(turns, { now: undefined }), 2)).toBeUndefined();
  });
});

describe("an agent that names the end of a turn", () => {
  const turns = [1, 5, 9].map((number) => turn(number, { point: { after: `e${number}` } }));

  test("goes back to the end of the turn before", () => {
    expect(headBefore(all(turns), 2)).toEqual(fork({ after: "e5" }));
    expect(headAfter(all(turns), 1)).toEqual(fork({ after: "e5" }));
    expect(headBefore(all(turns, { whole: false }), 0)).toBeUndefined();
  });
});

test("a message that the agent never got does not count", () => {
  const turns = [
    turn(1, { untaken: true, reference: undefined }),
    turn(3, { point: { after: "e3" } }),
    turn(5, { untaken: true }),
    turn(7, { point: { after: "e7" } }),
  ];
  expect(headBefore(all(turns), 1)).toEqual({});
  expect(headBefore(all(turns), 3)).toEqual(fork({ after: "e3" }));
  expect(headAfter(all(turns), 2)).toEqual(fork({ after: "e3" }));
  expect(headAfter(all(turns), 0)).toBeUndefined();
});

test("a turn without a point leaves out only what needs it", () => {
  const turns = [turn(1, { point: { after: "e1" } }), turn(3), turn(5, { point: { after: "e5" } })];
  expect(headBefore(all(turns), 2)).toBeUndefined();
  expect(headBefore(all(turns), 1)).toEqual(fork({ after: "e1" }));
  expect(headAfter(all(turns), 1)).toBeUndefined();
});
