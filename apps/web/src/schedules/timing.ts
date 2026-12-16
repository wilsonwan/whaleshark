import { weekdays } from "@whaleshark/protocol";
import { listNames } from "../settings/setting";
import { localZone, type Time } from "./form";

const minute = 60000;
const hour = 60;
const day = 24 * hour;
const week = 7 * day;

function everyText(minutes: number) {
  const [size, unit] = (
    [
      [week, "week"],
      [day, "day"],
      [hour, "hour"],
    ] as const
  ).find(([size]) => minutes % size === 0) ?? [1, "minute"];
  const count = minutes / size;
  return count === 1 ? `Every ${unit}` : `Every ${count} ${unit}s`;
}

type Day = (typeof weekdays)[number];

function daysText(chosen: readonly Day[]) {
  const days = weekdays.filter((name) => chosen.includes(name));
  if (days.length === 7) return "Every day";
  const weekend = days.filter((name) => name === "sat" || name === "sun").length;
  if (days.length === 5 && weekend === 0) return "Weekdays";
  if (days.length === 2 && weekend === 2) return "Weekends";
  return days.map((name) => name[0]!.toUpperCase() + name.slice(1)).join(", ");
}

/** The same zone can have two names, such as "Asia/Calcutta" and "Asia/Kolkata". */
function currentName(zone: string) {
  try {
    return new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return zone;
  }
}

/** When a repeating automation runs. The time zone is named only when it is not `zone`. */
export function repeatText(time: Exclude<Time, { kind: "once" }>, zone = localZone()): string {
  if (time.kind === "every") return everyText(time.minutes);
  const text = `${daysText(time.days)} at ${listNames(time.times.toSorted())}`;
  return currentName(time.zone) === currentName(zone) ? text : `${text} (${time.zone})`;
}

function parts(at: number, options: Intl.DateTimeFormatOptions) {
  return Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      ...options,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(at)
      .map(({ type, value }) => [type, value]),
  );
}

/** A local day and time, such as "Thu 17 Dec 14:00", "Thu 14:00" within the coming six days, or "14:00" later the same day. */
export function dayText(at: number, now: number) {
  const near = at >= now && at - now < 6 * day * minute;
  if (near && new Date(at).toDateString() === new Date(now).toDateString()) {
    const { hour, minute: minutes } = parts(at, {});
    return `${hour}:${minutes}`;
  }
  const {
    weekday,
    day: date,
    month,
    hour: hours,
    minute: minutes,
  } = parts(at, near ? { weekday: "short" } : { weekday: "short", day: "numeric", month: "short" });
  return [weekday, near ? "" : `${date} ${month}`, `${hours}:${minutes}`].filter(Boolean).join(" ");
}

/** When an automation runs, in words, such as "Weekdays at 09:00" or "Once, Thu 17 Dec 14:00". */
export function whenText(time: Time, now: number, zone = localZone()) {
  return time.kind === "once"
    ? "Once, " + dayText(time.at, Number.POSITIVE_INFINITY)
    : repeatText(time, zone);
}
