import { expect, test } from "vite-plus/test";
import { lasting, progressWords } from "./words";

const minute = 60_000;

test("a time that lasts is short", () => {
  expect([0, 6 * minute, 90 * minute, 24 * 60 * minute, 50 * 60 * minute].map(lasting)).toEqual([
    "just now",
    "6 min",
    "1 h",
    "1 day",
    "2 days",
  ]);
});

test("how far a project is, is said in finished threads", () => {
  expect(progressWords({ done: 14, total: 19 })).toBe("14 of 19 done");
  expect(progressWords({ done: 0, total: 0 })).toBe("No threads yet");
});
