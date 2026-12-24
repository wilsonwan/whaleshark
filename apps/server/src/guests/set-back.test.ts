import { expect, test } from "vite-plus/test";
import { SetBack, smallStepMs } from "./set-back.ts";

test("a clock that goes on is never set back, and a jump back counts once", () => {
  const clock = new SetBack();
  expect(clock.by(1_000_000)).toBe(0);
  expect(clock.by(2_000_000)).toBe(0);
  expect(clock.by(1_500_000)).toBe(500_000);
  expect(clock.by(1_500_001)).toBe(0);
});

test("small steps back are left alone until they add up", () => {
  const clock = new SetBack();
  clock.saw(1_000_000);
  const step = smallStepMs / 2;
  expect(clock.by(1_000_000 - step)).toBe(0);
  expect(clock.by(1_000_000 - 2 * step)).toBe(smallStepMs);
});
