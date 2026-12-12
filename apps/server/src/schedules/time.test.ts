import { expect, test } from "vite-plus/test";
import { maxSnoozeMs, type Schedule } from "@whaleshark/protocol";
import { checkTime, nextTime } from "./time.ts";

const sunday: Extract<Schedule["trigger"]["time"], { kind: "daily" }> = {
  kind: "daily",
  days: ["sun"],
  times: ["01:15", "01:45"],
  zone: "Europe/London",
};
test("a spring gap runs at its first valid minute and coalesces all skipped times", () => {
  const at = Date.parse("2026-03-29T01:00Z");
  expect(nextTime(sunday, at - 1)).toBe(at);
  expect(nextTime(sunday, at)).toBe(Date.parse("2026-04-05T00:15Z"));
});
test("both local times run once on the early side of a fold", () => {
  const at = Date.parse("2026-10-25T00:15Z");
  expect(nextTime(sunday, at - 1)).toBe(at);
  expect(nextTime(sunday, at)).toBe(Date.parse("2026-10-25T00:45Z"));
  for (const instant of ["00:45", "01:00", "01:45"])
    expect(nextTime(sunday, Date.parse("2026-10-25T" + instant + "Z"))).toBe(
      Date.parse("2026-11-01T01:15Z"),
    );
});
test("the selected day follows the saved zone across a UTC date boundary", () => {
  expect(nextTime({ ...sunday, zone: "Asia/Kathmandu" }, Date.parse("2026-03-28T19:29Z"))).toBe(
    Date.parse("2026-03-28T19:30Z"),
  );
  expect(() => checkTime({ ...sunday, zone: "Unknown/Nowhere" }, 0)).toThrow("Unknown time zone");
});
test("one minute through 366 days, and intervals count from the last due time", () => {
  for (const delta of [60_000, maxSnoozeMs]) checkTime({ kind: "once", at: delta + 5 }, 5);
  for (const delta of [59_999, maxSnoozeMs + 1])
    expect(() => checkTime({ kind: "once", at: delta + 5 }, 5)).toThrow();
  expect(nextTime({ kind: "every", minutes: 15 }, 42)).toBe(900042);
  expect(nextTime({ kind: "every", minutes: 15 }, 900043, 42)).toBe(1800042);
});
