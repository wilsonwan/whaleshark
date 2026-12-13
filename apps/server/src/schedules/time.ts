import { errorCode, maxSnoozeMs, weekdays, type Schedule } from "@whaleshark/protocol";
import { ScheduleLimitError, onceRange } from "./limits.ts";
import { MethodError } from "../method-error.ts";

type Time = Schedule["trigger"]["time"];
const minute = 60_000;
const day = 1440 * minute;

function localClock(zone: string) {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
    });
  } catch {
    throw new MethodError(errorCode.invalidParams, "Unknown time zone");
  }
  return (instant: number) => {
    const parts = Object.fromEntries(
      format.formatToParts(instant).map(({ type, value }) => [type, Number(value)]),
    );
    return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!);
  };
}

export function checkTime(time: Time, now: number) {
  if (time.kind === "daily") localClock(time.zone);
  if (time.kind === "once" && (time.at - now < minute || time.at - now > maxSnoozeMs))
    throw new ScheduleLimitError(
      errorCode.invalidParams,
      "Choose a time from one minute to 366 days ahead",
      onceRange,
    );
}

function firstInstant(local: (instant: number) => number, wall: number) {
  const before = wall - day;
  const after = wall + day;
  const early = wall - (local(after) - after);
  const late = wall - (local(before) - before);
  let low = Math.min(early, late);
  let high = Math.max(early, late);
  if (local(low) === wall) return low;
  if (local(high) === wall) return high;
  while (high - low > minute) {
    const middle = low + Math.floor((high - low) / (2 * minute)) * minute;
    if (local(middle) < wall) low = middle;
    else high = middle;
  }
  return high;
}

export function nextTime(time: Time, now: number, last?: number): number | null {
  if (time.kind === "once") return last === undefined ? time.at : null;
  if (time.kind === "every") {
    const interval = time.minutes * minute;
    const base = last ?? now;
    return base + (Math.floor((now - base) / interval) + 1) * interval;
  }
  const local = localClock(time.zone);
  const today = Math.floor(local(now) / day) * day;
  const times = [...time.times].sort();
  for (let date = today; date <= today + 7 * day; date += day) {
    const weekday = weekdays[(new Date(date).getUTCDay() + 6) % 7]!;
    if (!time.days.includes(weekday)) continue;
    for (const clock of times) {
      const wall = date + (Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3))) * minute;
      const at = firstInstant(local, wall);
      if (at > now) return at;
    }
  }
  throw new Error("No daily time in the next week");
}
