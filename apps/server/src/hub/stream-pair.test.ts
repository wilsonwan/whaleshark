import { expect, test } from "vite-plus/test";
import { streamPair } from "./stream-pair.ts";

function pair() {
  const cuts: number[] = [];
  const [one, two] = streamPair((end) => cuts.push(end));
  return { one, two, cuts };
}

test("a write is complete only once the other end read all of it", () => {
  const { one, two } = pair();
  let isDone = false;
  one.write(Uint8Array.of(1, 2, 3), () => (isDone = true));
  const read: (number[] | null)[] = [];
  const take = () => two.read(2, (data) => read.push(data && [...data]));
  take();
  expect([read, isDone]).toEqual([[[1, 2]], false]);
  take();
  expect([read, isDone]).toEqual([[[1, 2], [3]], true]);
  take();
  one.end(() => read.push(null));
  expect(read.slice(2)).toEqual([null, null]);
});

test("an end that goes before both directions ended cuts the other one, once", () => {
  const early = pair();
  early.one.write(Uint8Array.of(1), () => expect.fail("nobody read it"));
  early.one.destroy();
  early.two.read(1, () => expect.fail("it was cut"));
  early.two.destroy();
  expect(early.cuts).toEqual([1]);

  const { one, two, cuts } = pair();
  for (const [from, to] of [
    [one, two],
    [two, one],
  ] as const) {
    from.end(() => {});
    to.read(1, () => {});
  }
  one.destroy();
  two.destroy();
  expect(cuts).toEqual([]);
});
