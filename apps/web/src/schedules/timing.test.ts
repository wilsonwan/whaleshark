import { expect, test } from "vite-plus/test";
import { dayText, nextFull, nextShort, repeatText, whenText } from "./timing";

test.each([
  [15, "Every 15 minutes"],
  [30, "Every 30 minutes"],
  [60, "Every hour"],
  [90, "Every 90 minutes"],
  [720, "Every 12 hours"],
  [1440, "Every day"],
  [2160, "Every 36 hours"],
  [2880, "Every 2 days"],
  [10080, "Every week"],
])("%i minutes reads %s", (minutes, text) => {
  expect(repeatText({ kind: "every", minutes })).toBe(text);
});

const week = ["mon", "tue", "wed", "thu", "fri"] as const;
test.each([
  [[...week, "sat", "sun"], "Every day at 07:00"],
  [[...week], "Every weekday at 07:00"],
  [["sun", "sat"], "Weekends at 07:00"],
  [["sun"], "Sundays at 07:00"],
  [["wed", "mon"], "Mon, Wed at 07:00"],
  [["mon", "tue", "wed", "thu", "sat"], "Mon, Tue, Wed, Thu, Sat at 07:00"],
] as const)("%j reads %s", (days, text) => {
  const time = { kind: "daily" as const, days: [...days], times: ["07:00"], zone: "Europe/London" };
  expect(repeatText(time, "Europe/London")).toBe(text);
});

test("several times are in order, and only another time zone is named", () => {
  const time = {
    kind: "daily" as const,
    days: [...week],
    times: ["19:00", "07:00"],
    zone: "Asia/Calcutta",
  };
  expect(repeatText(time, "Asia/Kolkata")).toBe("Every weekday at 07:00 and 19:00");
  expect(repeatText(time, "Europe/London")).toBe(
    "Every weekday at 07:00 and 19:00 (Asia/Calcutta)",
  );
});

test("a once time reads as its date, and coming runs as their weekday", () => {
  const now = new Date(2026, 11, 14, 10, 0).getTime();
  const thursday = new Date(2026, 11, 17, 14, 0).getTime();
  expect(whenText({ kind: "once", at: thursday }, now)).toBe("Once, Thu 17 Dec 14:00");
  expect(dayText(thursday, now)).toBe("Thu 14:00");
  expect(dayText(new Date(2026, 11, 14, 16, 30).getTime(), now)).toBe("16:30");
  expect(dayText(new Date(2026, 11, 24, 9, 5).getTime(), now)).toBe("Thu 24 Dec 09:05");
});

test("the next run is short in the list and full in the details", () => {
  const now = new Date(2026, 11, 14, 10, 0).getTime();
  const at = (day: number, hour: number, minute = 0) =>
    new Date(2026, 11, day, hour, minute).getTime();
  expect(nextShort(now - 1, now)).toBe("Now");
  expect(nextShort(at(14, 10, 20), now)).toBe("in 20 min");
  expect(nextShort(at(14, 16, 30), now)).toBe("16:30");
  expect(nextShort(at(15, 7), now)).toBe("Tomorrow");
  expect(nextShort(at(20, 22), now)).toBe("Sunday");
  expect(nextShort(at(24, 9), now)).toBe("24 Dec");
  expect(nextFull(now, now)).toBe("now");
  expect(nextFull(at(14, 16, 30), now)).toBe("today, 16:30");
  expect(nextFull(at(15, 7), now)).toBe("tomorrow, 07:00");
  expect(nextFull(at(20, 22), now)).toBe("Sunday, 22:00");
});
