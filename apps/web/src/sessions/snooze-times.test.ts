import { savedSettings, type SnoozeTime } from "@whaleshark/protocol";
import { afterAll, describe, expect, test, vi } from "vite-plus/test";
import {
  inAnHour,
  lengthParts,
  ownSnooze,
  snoozeChoices,
  snoozeName,
  snoozeUntil,
} from "./snooze-times";

const { initial } = savedSettings["sessions.snoozeTimes"];
const at = (...[year, month, date, hour = 0, minute = 0]: number[]) =>
  new Date(year!, month! - 1, date, hour, minute).getTime();
const listed = (times: readonly SnoozeTime[], now: number) =>
  snoozeChoices(times, now).map(({ name, when }) => [name, when]);

vi.stubEnv("TZ", "Europe/Berlin");
afterAll(() => {
  vi.unstubAllEnvs();
});

describe("the default choices", () => {
  test("at 10:00 on a Tuesday", () => {
    expect(listed(initial, at(2026, 12, 29, 10))).toEqual([
      ["For 1 hour", "11:00"],
      ["For 3 hours", "13:00"],
      ["This evening", "18:00"],
      ["Tomorrow", "Wed 09:00"],
      ["Monday", "Mon 09:00"],
    ]);
  });

  test("at 18:30 without this evening, and at 23:30 in the order of their times", () => {
    expect(listed(initial, at(2026, 12, 29, 18, 30))).toEqual([
      ["For 1 hour", "19:30"],
      ["For 3 hours", "21:30"],
      ["Tomorrow", "Wed 09:00"],
      ["Monday", "Mon 09:00"],
    ]);
    expect(listed(initial, at(2026, 12, 29, 16, 30)).map(([name]) => name)).toEqual([
      "For 1 hour",
      "This evening",
      "For 3 hours",
      "Tomorrow",
      "Monday",
    ]);
  });

  test("on a Monday, Monday is in a week and has its date", () => {
    expect(listed(initial, at(2026, 12, 28, 8)).at(-1)).toEqual(["Monday", "4 Jan 09:00"]);
  });
});

test("today at this very minute has passed", () => {
  const today: SnoozeTime = { day: "today", at: "10:00" };
  expect(snoozeUntil(today, at(2026, 12, 29, 10))).toBeUndefined();
  expect(snoozeUntil(today, at(2026, 12, 29, 9, 59))).toBe(at(2026, 12, 29, 10));
});

test("the same minute shows once, by the first that means it", () => {
  const now = at(2026, 12, 29, 10) + 30_000;
  const times: SnoozeTime[] = [
    { day: "today", at: "11:00" },
    { after: 60 },
    { after: 60 },
    { day: "tomorrow", at: "09:00" },
    { day: "wed", at: "09:00" },
  ];
  expect(listed(times, now)).toEqual([
    ["Today", "11:00"],
    ["Tomorrow", "Wed 09:00"],
  ]);
});

test("from the seventh day on the time has its date", () => {
  const now = at(2026, 12, 29, 10);
  const times: SnoozeTime[] = [{ after: 6 * 1440 }, { after: 7 * 1440 }, { after: 14 * 1440 }];
  expect(listed(times, now)).toEqual([
    ["For 6 days", "Mon 10:00"],
    ["For 7 days", "5 Jan 10:00"],
    ["For 14 days", "12 Jan 10:00"],
  ]);
});

test.each([
  ["forward", [2026, 3, 28], 20],
  ["back", [2026, 10, 24], 22],
])("09:00 stays 09:00 when the clocks go %s, and a day is 24 hours", (_, day, hours) => {
  const noon = at(...day, 12);
  const until = snoozeUntil({ day: "tomorrow", at: "09:00" }, noon)!;
  expect(new Date(until).getHours()).toBe(9);
  expect(until - noon).toBe(hours * 3_600_000);
  expect(snoozeUntil({ after: 1440 }, noon)! - noon).toBe(24 * 3_600_000);
});

test.each([
  [{ after: 1 }, "For 1 minute"],
  [{ after: 40 }, "For 40 minutes"],
  [{ after: 60 }, "For 1 hour"],
  [{ after: 90 }, "For 90 minutes"],
  [{ after: 1440 }, "For 1 day"],
  [{ after: 2160 }, "For 36 hours"],
  [{ after: 2880 }, "For 2 days"],
  [{ day: "today", at: "16:59" }, "Today"],
  [{ day: "today", at: "17:00" }, "This evening"],
  [{ day: "tomorrow", at: "20:00" }, "Tomorrow"],
  [{ day: "sun", at: "20:00" }, "Sunday"],
] satisfies [SnoozeTime, string][])("%j is named %s", (time, name) => {
  expect(snoozeName(time)).toBe(name);
});

test("a length stands in its largest whole unit", () => {
  expect(lengthParts(525_600)).toEqual({ count: 365, unit: "days" });
  expect(lengthParts(61)).toEqual({ count: 61, unit: "minutes" });
});

describe("a time of one's own", () => {
  const now = at(2026, 12, 29, 10, 0) + 20_000;
  const date = (value: string) => ownSnooze({ kind: "date", date: value }, now);
  const length = (count: string, unit: "minutes" | "hours" | "days") =>
    ownSnooze({ kind: "length", count, unit }, now);

  test("is any date or length in the next 365 days", () => {
    expect(date("2026-12-31T14:00")).toEqual({ until: at(2026, 12, 31, 14) });
    expect(length("40", "minutes")).toEqual({ until: now + 40 * 60_000 });
    expect(length(" 2 ", "hours")).toEqual({ until: now + 2 * 3_600_000 });
    expect(length("365", "days")).toEqual({ until: now + 365 * 86_400_000 });
  });

  test("starts an hour ahead on a whole minute", () => {
    expect(inAnHour(now)).toBe(at(2026, 12, 29, 11, 1));
  });

  test.each([
    [date("2026-12-29T10:00"), "This time has passed. Choose a later one."],
    [date("2020-01-01T10:00"), "This time has passed. Choose a later one."],
    [date("2027-12-29T10:01"), "Choose a time in the next 365 days."],
    [length("366", "days"), "Choose a time in the next 365 days."],
    [length("9".repeat(400), "days"), "Choose a time in the next 365 days."],
    [date(""), "Enter a date and time."],
    [length("", "hours"), "Enter a whole number from 1."],
    [length("0", "hours"), "Enter a whole number from 1."],
    [length("1.5", "hours"), "Enter a whole number from 1."],
    [length("-2", "hours"), "Enter a whole number from 1."],
  ])("is refused: %j", (result, refusal) => {
    expect(result).toEqual({ refusal });
  });
});
