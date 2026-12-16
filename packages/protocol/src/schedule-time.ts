import { weekdays, type Schedule } from "./schedules.ts";

type Time = Schedule["trigger"]["time"];
const minute = 60_000;
const day = 1440 * minute;

/** Reads an instant as wall-clock time in `zone`, as if that time were UTC. Throws a RangeError for an unknown zone. */
export function localClock(zone: string) {
  const format = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  });
  return (instant: number) => {
    const parts = Object.fromEntries(
      format.formatToParts(instant).map(({ type, value }) => [type, Number(value)]),
    );
    return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!);
  };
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

/**
 * The first time after `now` that an automation is due, or null for a once time already used.
 * `last` is when it was last due. Throws a RangeError for an unknown zone.
 */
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

/** Up to `count` times after `now` that an automation would be due, earliest first. */
export function nextTimes(time: Time, now: number, count: number): number[] {
  const times: number[] = [];
  let after = now;
  let last: number | undefined;
  while (times.length < count) {
    const at = nextTime(time, after, last);
    if (at === null) break;
    times.push(at);
    after = at;
    last = at;
  }
  return times;
}
