import {
  manualWakeFeature,
  maxSnoozeMinutes,
  type SnoozeDay,
  type SnoozeTime,
} from "@whaleshark/protocol";
import type { SessionSource } from "./data";
import type { Session } from "./model";
import { hasFeature } from "./ready";
import { comingText } from "./time";

const minute = 60_000;

/** Asks for a date or a length, in place of a time. */
export const chooseTime = "choose-time";
export type SnoozeUntil = number | typeof chooseTime;

export const chooseTimeName = "Choose a time…";
export const untilWokenName = "Until I wake it";

export function canWaitForPerson(source: SessionSource, sessions: readonly Session[]) {
  return sessions.every(({ machine }) =>
    hasFeature((source.forMachine?.(machine) ?? source).getConnection(), manualWakeFeature),
  );
}

export const lengthUnits = ["minutes", "hours", "days"] as const;
export type LengthUnit = (typeof lengthUnits)[number];

/** The minutes in one of each unit. A day is 24 hours. */
export const unitMinutes: Record<LengthUnit, number> = { minutes: 1, hours: 60, days: 1440 };

/** A length in the largest unit that gives a whole number. */
export function lengthParts(minutes: number): { count: number; unit: LengthUnit } {
  const unit = lengthUnits.findLast((unit) => minutes % unitMinutes[unit] === 0)!;
  return { count: minutes / unitMinutes[unit], unit };
}

const dayNames: Record<Exclude<SnoozeDay, "today">, string> = {
  tomorrow: "Tomorrow",
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

export function snoozeName(time: SnoozeTime): string {
  if ("after" in time) {
    const { count, unit } = lengthParts(time.after);
    return `For ${count} ${count === 1 ? unit.slice(0, -1) : unit}`;
  }
  if (time.day === "today") return time.at >= "17:00" ? "This evening" : "Today";
  return dayNames[time.day];
}

const weekdays: readonly SnoozeDay[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** When a session snoozed now comes back, or undefined for a time of today that has passed. */
export function snoozeUntil(time: SnoozeTime, now: number): number | undefined {
  if ("after" in time) return now + time.after * minute;
  const date = new Date(now);
  const ahead =
    time.day === "today"
      ? 0
      : time.day === "tomorrow"
        ? 1
        : (weekdays.indexOf(time.day) - date.getDay() + 7) % 7 || 7;
  const [hours, minutes] = time.at.split(":").map(Number);
  const until = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + ahead,
    hours,
    minutes,
  ).getTime();
  return until > now ? until : undefined;
}

export interface SnoozeChoice {
  time: SnoozeTime;
  name: string;
  /** The clock time it means, such as "18:00", "Wed 09:00" or "5 Jan 09:00". */
  when: string;
}

/** What a menu offers now: soonest first, each minute once, and nothing of today that has passed. */
export function snoozeChoices(times: readonly SnoozeTime[], now: number): SnoozeChoice[] {
  const byMinute = new Map<number, SnoozeChoice & { until: number }>();
  for (const time of times) {
    const until = snoozeUntil(time, now);
    if (until === undefined) continue;
    const at = Math.floor(until / minute);
    if (!byMinute.has(at))
      byMinute.set(at, { time, name: snoozeName(time), when: comingText(until, now), until });
  }
  return [...byMinute.values()]
    .sort((a, b) => a.until - b.until)
    .map(({ time, name, when }) => ({ time, name, when }));
}

export type OwnSnooze =
  | { kind: "date"; date: string }
  | { kind: "length"; count: string; unit: LengthUnit };

/** The time a person entered, or why it cannot be used. */
export function ownSnooze(own: OwnSnooze, now: number): { until: number } | { refusal: string } {
  let until: number;
  if (own.kind === "date") {
    until = new Date(own.date).getTime();
    if (!own.date || Number.isNaN(until)) return { refusal: "Enter a date and time." };
  } else {
    const count = own.count.trim();
    if (!/^\d+$/.test(count) || Number(count) < 1)
      return { refusal: "Enter a whole number from 1." };
    until = now + Number(count) * unitMinutes[own.unit] * minute;
  }
  if (until <= now) return { refusal: "This time has passed. Choose a later one." };
  if (until > now + maxSnoozeMinutes * minute)
    return { refusal: "Choose a time in the next 365 days." };
  return { until };
}

/** An hour from now, on a whole minute. */
export const inAnHour = (now: number) => Math.ceil(now / minute + 60) * minute;
