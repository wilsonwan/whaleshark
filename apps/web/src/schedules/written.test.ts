import { expect, test } from "vite-plus/test";
import { readSentence } from "./sentence";
import { blankTime, choose, timeFrom, type Chosen } from "./written";

const base = blankTime();
const at830 = readSentence("Every weekday at 8:30, tell me what changed");
const workdays = ["mon", "tue", "wed", "thu", "fri"];

test("what is written sets days and times, and taking it away brings the usual time back", () => {
  expect(timeFrom(base, at830)).toEqual({
    time: { ...base, days: workdays, times: ["08:30"] },
    read: "all",
  });
  expect(timeFrom(base, undefined)).toEqual({ time: base, read: undefined });
  expect(timeFrom(base, readSentence("At 8:30, look"))).toMatchObject({ read: "times" });
  expect(timeFrom(base, readSentence("Every weekday, look"))).toMatchObject({
    time: { days: workdays, times: ["09:00"] },
    read: "days",
  });
  expect(timeFrom({ kind: "every", minutes: 60 }, at830).time).toMatchObject({ times: ["08:30"] });
});

test("what was set by hand stays, and the rest still follows the words", () => {
  const { time } = timeFrom(base, at830);
  if (time.kind !== "daily") throw new Error("Expected days");
  const chosen = choose(undefined, time, { ...time, times: ["07:15"] });
  expect(chosen).toEqual({ times: ["07:15"] });
  const mondays = readSentence("Every Monday at 10:00, tell me what changed");
  expect(timeFrom(base, mondays, chosen)).toEqual({
    time: { ...base, days: ["mon"], times: ["07:15"] },
    read: "days",
  });
  const hourly = readSentence("Every hour, tell me what changed");
  expect(timeFrom(base, hourly, chosen).time).toEqual({ ...base, times: ["07:15"] });
  const friday = choose(undefined, time, { ...time, days: ["fri"] });
  expect(timeFrom(base, mondays, friday)).toMatchObject({
    time: { days: ["fri"], times: ["10:00"] },
    read: "times",
  });
});

test("a kind chosen by hand is not changed by the words", () => {
  const hourly: Chosen = choose(undefined, base, { kind: "every", minutes: 60 });
  expect(timeFrom(base, at830, hourly)).toEqual({
    time: { kind: "every", minutes: 60 },
    read: undefined,
  });
  const zone = choose(undefined, base, { ...base, zone: "UTC" });
  expect(timeFrom(base, at830, zone).time).toMatchObject({ zone: "UTC", days: workdays });
});

test("keeping only a zone change preserves the daily timing after a switch to once", () => {
  const london: typeof base = { ...base, zone: "Europe/London", days: ["mon"] };
  const mine = { ...london, zone: "UTC" };
  const chosen = choose(undefined, london, mine, true);
  expect(timeFrom({ kind: "once", at: 123 }, undefined, chosen).time).toEqual(mine);
});

test("keeping weekdays takes the latest clock and zone unless chosen locally", () => {
  const london = { ...base, zone: "Europe/London" };
  const latest = { ...base, zone: "America/New_York", times: ["14:00"] };
  const mine: typeof base = { ...london, days: ["mon", "tue"] };
  const chosen = choose(undefined, london, mine);
  expect(timeFrom(latest, undefined, chosen).time).toEqual({ ...latest, days: mine.days });
  expect(timeFrom(latest, undefined, choose(chosen, mine, { ...mine, zone: "UTC" })).time).toEqual({
    ...latest,
    days: mine.days,
    zone: "UTC",
  });
});
