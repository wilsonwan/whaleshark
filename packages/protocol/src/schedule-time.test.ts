import { expect, test } from "vite-plus/test";
import { nextTimes } from "./schedule-time.ts";

const now = Date.parse("2026-12-14T10:00Z");

test("the next three daily times skip unchosen days and follow the saved zone", () => {
  expect(
    nextTimes(
      { kind: "daily", days: ["mon", "wed", "fri"], times: ["09:00"], zone: "Europe/Berlin" },
      now,
      3,
    ),
  ).toEqual([
    Date.parse("2026-12-16T08:00Z"),
    Date.parse("2026-12-18T08:00Z"),
    Date.parse("2026-12-21T08:00Z"),
  ]);
});

test("repeating times count from now, and a once time is the only one", () => {
  expect(nextTimes({ kind: "every", minutes: 120 }, now, 3)).toEqual([
    now + 2 * 3600000,
    now + 4 * 3600000,
    now + 6 * 3600000,
  ]);
  expect(nextTimes({ kind: "once", at: now + 60000 }, now, 3)).toEqual([now + 60000]);
});
