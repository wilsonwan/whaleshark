import { expect, test } from "vite-plus/test";
import { dayText, repeatText, whenText } from "./timing";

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
  [[...week], "Weekdays at 07:00"],
  [["sun", "sat"], "Weekends at 07:00"],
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
  expect(repeatText(time, "Asia/Kolkata")).toBe("Weekdays at 07:00 and 19:00");
  expect(repeatText(time, "Europe/London")).toBe("Weekdays at 07:00 and 19:00 (Asia/Calcutta)");
});

test("a once time reads as its date, and coming runs as their weekday", () => {
  const now = new Date(2026, 11, 14, 10, 0).getTime();
  const thursday = new Date(2026, 11, 17, 14, 0).getTime();
  expect(whenText({ kind: "once", at: thursday }, now)).toBe("Once, Thu 17 Dec 14:00");
  expect(dayText(thursday, now)).toBe("Thu 14:00");
  expect(dayText(new Date(2026, 11, 14, 16, 30).getTime(), now)).toBe("16:30");
  expect(dayText(new Date(2026, 11, 24, 9, 5).getTime(), now)).toBe("Thu 24 Dec 09:05");
});
