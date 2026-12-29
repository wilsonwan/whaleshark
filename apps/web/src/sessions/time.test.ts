import { describe, expect, test } from "vite-plus/test";
import { day, hour, minute, T0 } from "../test/sessions";
import {
  agoText,
  aheadText,
  dayText,
  mondayAtNine,
  sinceText,
  tomorrowAtNine,
  momentText,
  untilText,
} from "./time";

const at = (...parts: [number, number, number, number?, number?]) =>
  new Date(parts[0], parts[1], parts[2], parts[3] ?? 0, parts[4] ?? 0).getTime();

test.each([
  [[2026, 11, 23, 0, 5], "today"],
  [[2026, 11, 24, 9], "today"],
  [[2026, 11, 22, 23, 59], "yesterday"],
  [[2026, 11, 17, 23], "6 days ago"],
  [[2026, 11, 16, 23], "last week"],
  [[2026, 11, 10, 1], "last week"],
  [[2026, 11, 9, 23], "9 Dec"],
  [[2025, 2, 12], "12 Mar 2025"],
] as const)("the day of %j is %s", (parts, text) => {
  expect(dayText(at(...(parts as unknown as Parameters<typeof at>)), at(2026, 11, 23, 9))).toBe(
    text,
  );
});

describe("time since", () => {
  test.each([
    [59_999, "now"],
    [minute, "1m"],
    [59 * minute, "59m"],
    [hour, "1h"],
    [day, "1d"],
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

test("a moment is a clock time today, and has its date on another day", () => {
  expect(momentText(at(2026, 2, 18, 9, 5), T0)).toBe("09:05");
  expect(momentText(at(2026, 2, 12, 14, 20), T0)).toBe("12 Mar 14:20");
  expect(momentText(at(2025, 11, 31, 14, 20), T0)).toBe("31 Dec 2025 14:20");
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

describe("near dates", () => {
  test.each([
    [0, "just now"],
    [6 * day, "6d ago"],
    [7 * day, "11 Mar"],
  ])("%i ms back reads %s", (ago, text) => {
    expect(agoText(T0 - ago, T0)).toBe(text);
  });

  test.each([
    [at(2026, 2, 18, 12, 0), "today 12:00"],
    [at(2026, 2, 19, 0, 42), "tomorrow 00:42"],
    [at(2026, 2, 24, 9), "Tue 09:00"],
    [at(2026, 2, 25, 9), "25 Mar 09:00"],
    [at(2027, 0, 2, 9), "2 Jan 2027 09:00"],
    [at(2026, 2, 18, 10), "2h ago"],
  ])("%i reads %s", (time, text) => {
    expect(aheadText(time, T0)).toBe(text);
  });
});
