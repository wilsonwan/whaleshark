import { expect, onTestFinished, test } from "vite-plus/test";
import { TestClock } from "../test-sessions.ts";
import { keptPlaceMs, LineUp, lookAgainMs } from "./line-up.ts";

const waitMs = 45_000;
const settle = () => new Promise((resolve) => setImmediate(resolve));

function world() {
  const clock = new TestClock();
  const line = new LineUp(clock);
  onTestFinished(() => line.stop());
  const room = { left: 0, isBroken: false };
  const back: string[] = [];
  const wait = (who: string, signal = new AbortController().signal) =>
    line.wait(
      who,
      async () => {
        if (room.isBroken) throw new Error("broken");
        await settle();
        if (!room.left) return undefined;
        room.left--;
        return who;
      },
      (found) => back.push(found),
      waitMs,
      signal,
    )!;
  const pass = async (ms: number) => {
    clock.advance(ms);
    for (let turn = 0; turn < 10; turn++) await settle();
  };
  return { clock, line, room, back, wait, pass };
}

test("those who came first get room first, also before one who comes when there is room again", async () => {
  const h = world();
  const got: string[] = [];
  const come = (who: string) => void h.wait(who).then(() => got.push(who));
  come("one");
  come("two");
  await h.pass(0);
  h.room.left = 1;
  come("three");
  await h.pass(0);
  expect(got).toEqual(["one"]);
  h.room.left = 2;
  await h.pass(lookAgainMs);
  expect(got).toEqual(["one", "two", "three"]);
  expect(h.clock.pending).toBe(0);
});

test("a place is kept for a while for one whose time was over", async () => {
  const h = world();
  const first = h.wait("one");
  await h.pass(waitMs - 1000);
  void h.wait("two");
  await h.pass(1000);
  expect(await first).toEqual({ place: 1 });
  const again = h.wait("one");
  await h.pass(0);
  h.room.left = 1;
  await h.pass(lookAgainMs);
  expect(await again).toEqual({ found: "one" });
});

test("a place that nobody comes back to is given up", async () => {
  const h = world();
  const first = h.wait("one");
  await h.pass(waitMs);
  await first;
  await h.pass(keptPlaceMs);
  const [two, one] = [h.wait("two"), h.wait("one")];
  await h.pass(waitMs);
  expect([await two, await one]).toEqual([{ place: 1 }, { place: 2 }]);
});

test("one that is stopped leaves the line, and gives back what it was about to get", async () => {
  const h = world();
  const stop = new AbortController();
  h.room.left = 1;
  const call = h.wait("one", stop.signal);
  stop.abort(new Error("stopped"));
  await expect(call).rejects.toThrow("stopped");
  await h.pass(0);
  expect(h.back).toEqual(["one"]);
  expect(h.clock.pending).toBe(0);
});

test("a failure ends the waiting of the one that it belongs to", async () => {
  const h = world();
  h.room.isBroken = true;
  await expect(h.wait("one")).rejects.toThrow("broken");
});

/** A line whose looks come back only when the test says so. */
function hanging() {
  const clock = new TestClock();
  const line = new LineUp(clock);
  onTestFinished(() => line.stop());
  const looks: { who: string; find: (found?: string) => void; fail: () => void }[] = [];
  const back: string[] = [];
  const wait = (who: string, signal = new AbortController().signal) => {
    const look = () =>
      new Promise<string | undefined>((resolve, reject) => {
        looks.push({ who, find: resolve, fail: () => reject(new Error("too late")) });
      });
    return line.wait(who, look, (found) => back.push(found), waitMs, signal)!;
  };
  const pass = async (ms: number) => {
    clock.advance(ms);
    for (let turn = 0; turn < 10; turn++) await settle();
  };
  return { clock, looks, back, wait, pass };
}

test("a look that finds something after its call was over leaves the next call in its place", async () => {
  const h = hanging();
  const over = h.wait("one");
  await h.pass(waitMs);
  expect(await over).toEqual({ place: 1 });
  const two = h.wait("two");
  const again = h.wait("one");
  h.looks[0]!.find("old");
  await h.pass(0);
  expect(h.back).toEqual(["old"]);
  expect(h.looks.map(({ who }) => who)).toEqual(["one", "one"]);
  h.looks[1]!.find("new");
  await h.pass(0);
  expect(await again).toEqual({ found: "new" });
  h.looks[2]!.find("next");
  expect(await two).toEqual({ found: "next" });
  await h.pass(0);
  expect(h.back).toEqual(["old"]);
  expect(h.clock.pending).toBe(0);
});

test("a look that fails after its call was over does not end the next call", async () => {
  const h = hanging();
  const over = h.wait("one");
  await h.pass(waitMs);
  await over;
  const again = h.wait("one");
  h.looks[0]!.fail();
  await h.pass(0);
  h.looks[1]!.find(undefined);
  await h.pass(waitMs);
  expect(await again).toEqual({ place: 1 });
});

test("a look that comes back when nobody waits any more gives back what it found", async () => {
  const h = hanging();
  const over = h.wait("one");
  await h.pass(waitMs);
  await over;
  h.looks[0]!.find("old");
  await h.pass(0);
  expect(h.back).toEqual(["old"]);
  await h.pass(keptPlaceMs);
  expect(h.clock.pending).toBe(0);
});
