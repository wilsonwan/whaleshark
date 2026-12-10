import { describe, expect, test } from "vite-plus/test";
import { day, hour, minute, T0 } from "../test/sessions";
import { mondayAtNine, sinceText, tomorrowAtNine, untilText } from "./time";

const at = (...parts: [number, number, number, number?, number?]) =>
  new Date(parts[0], parts[1], parts[2], parts[3] ?? 0, parts[4] ?? 0).getTime();

describe("time since", () => {
  test.each([
    [0, "now"],
    [59_999, "now"],
    [minute, "1m"],
    [5 * minute, "5m"],
    [59 * minute, "59m"],
    [hour, "1h"],
    [3 * hour, "3h"],
    [day, "1d"],
    [2 * day, "2d"],
    [7 * day - 1, "6d"],
  ])("%i ms ago is %s", (ago, text) => {
    expect(sinceText(T0 - ago, T0)).toBe(text);
  });

  test("from 7 days it is a date", () => {
    expect(sinceText(T0 - 7 * day, T0)).toBe("11 Mar");
    expect(sinceText(at(2026, 0, 2, 9), T0)).toBe("2 Jan");
  });

  test("a date in another year has its year", () => {
    expect(sinceText(at(2025, 11, 30), T0)).toBe("30 Dec 2025");
  });

  test("a time ahead of the clock reads as now", () => {
    expect(sinceText(T0 + minute, T0)).toBe("now");
  });
});

describe("time until", () => {
  test("today shows the clock time, on the 24-hour clock", () => {
    expect(untilText(at(2026, 2, 18, 18), T0)).toBe("until 18:00");
    expect(untilText(at(2026, 2, 18, 23, 5), T0)).toBe("until 23:05");
  });

  test("another day shows the weekday and time", () => {
    expect(untilText(at(2026, 2, 23, 9), T0)).toBe("until Mon 09:00");
    expect(untilText(at(2026, 2, 19, 7, 30), T0)).toBe("until Thu 07:30");
  });
});

describe("snooze times", () => {
  test("tomorrow at 09:00 is the next calendar day", () => {
    expect(tomorrowAtNine(T0)).toBe(at(2026, 2, 19, 9));
    expect(tomorrowAtNine(at(2026, 2, 18, 23, 59))).toBe(at(2026, 2, 19, 9));
    expect(tomorrowAtNine(at(2026, 2, 31, 23, 59))).toBe(at(2026, 3, 1, 9));
  });

  test("Monday at 09:00 is the next Monday after today", () => {
    expect(mondayAtNine(T0)).toBe(at(2026, 2, 23, 9));
    expect(mondayAtNine(at(2026, 2, 22, 23, 59))).toBe(at(2026, 2, 23, 9));
  });

  test("on a Monday, it is next week's Monday", () => {
    expect(mondayAtNine(at(2026, 2, 23, 7))).toBe(at(2026, 2, 30, 9));
    expect(mondayAtNine(at(2026, 2, 23, 10))).toBe(at(2026, 2, 30, 9));
  });
});
