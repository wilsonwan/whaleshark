import { expect, test } from "vite-plus/test";
import { amountsText, bytesOf, sizeText, type Amounts } from "./speed-amounts.ts";

const amounts = (lists: number, events: number): Amounts => ({
  "the lists": { bytes: lists },
  "events in 5 busy seconds": { events, bytes: events * 700 },
});

test("counts the bytes of the JSON", () => {
  expect(bytesOf({ title: "Bäume" })).toBe(18);
  expect([0, 999, 1000, 999_949, 999_950, 2_345_678].map(sizeText)).toEqual([
    "0 bytes",
    "999 bytes",
    "1.0 kB",
    "999.9 kB",
    "1.00 MB",
    "2.35 MB",
  ]);
});

test("shows the middle of what one version sent", () => {
  expect(amountsText({ usually: [amounts(5000, 40), amounts(7000, 60), amounts(6000, 45)] }))
    .toBe(`sent by the server                   usually
the lists                             6.0 kB
events in 5 busy seconds  45 events, 31.5 kB

The middle of 3 runs. The sizes are those of the JSON.`);
});

test("shows two versions beside each other", () => {
  const text = amountsText({
    abc123: [amounts(5000, 40)],
    "this checkout": [{ ...amounts(900, 41), "only here": { bytes: 1 } }],
  });
  expect(text).toBe(`sent by the server                    abc123       this checkout
the lists                             5.0 kB           900 bytes
events in 5 busy seconds  40 events, 28.0 kB  41 events, 28.7 kB

The middle of 1 run of each version. The sizes are those of the JSON.`);
});
