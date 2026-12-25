import { expect, test } from "vite-plus/test";
import { PictureTimes } from "./picture-times.ts";

function setup() {
  let now = 1_000_000;
  const times = new PictureTimes({ now: () => now });
  return (at: number, time: number) => {
    now = 1_000_000 + at;
    return times.next(time);
  };
}

test("pictures keep the distance that they had on the device", () => {
  const next = setup();
  expect(next(0, 5_000)).toBe(0);
  expect(next(130, 5_100)).toBe(100);
  expect(next(210, 5_200)).toBe(200);
});

test("a first picture that came late does not move the others behind their time", () => {
  const next = setup();
  next(0, 5_000);
  expect(next(100, 5_400)).toBe(100);
  expect(next(210, 5_500)).toBe(200);
});

test("the time of the device begins again after 32 bits", () => {
  const next = setup();
  next(0, 2 ** 32 - 10);
  expect(next(30, 20)).toBe(30);
});

test("a device that tells another time goes on from now", () => {
  const next = setup();
  next(0, 50_000);
  expect(next(1_000, 100)).toBe(1_000);
  expect(next(2_000, 90_000)).toBe(2_000);
  expect(next(2_100, 90_100)).toBe(2_100);
});
