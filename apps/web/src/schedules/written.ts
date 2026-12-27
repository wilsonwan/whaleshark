import { weekdays } from "@whaleshark/protocol";
import { localZone, type Time } from "./form";
import type { Reading } from "./sentence";

/** What the person set by hand. What they wrote does not change it. */
export interface Chosen {
  /** A time with the chosen kind and its days, interval or date. */
  when?: Time;
  /** The full timing for a clock or zone edit if the schedule stops being daily. */
  daily?: Daily;
  times?: readonly string[];
  zone?: string;
}

type Daily = Extract<Time, { kind: "daily" }>;

const usualTimes = ["09:00"];

export const blankTime = (): Daily => ({
  kind: "daily",
  zone: localZone(),
  days: [...weekdays],
  times: usualTimes,
});

/** What of a time came from what the person wrote. */
export type Read = "all" | "days" | "times" | undefined;

export const readNote = (read: Read) =>
  read && { all: "", days: "days ", times: "time " }[read] + "from what you wrote";

/** The time that stands: what was set by hand, then what was written, then `base`. */
export function timeFrom(
  base: Time,
  written: Reading | undefined,
  chosen: Chosen = {},
): { time: Time; read: Read } {
  const { when } = chosen;
  if (!when && base.kind !== "daily" && chosen.daily)
    return { time: chosen.daily, read: undefined };
  if (written?.minutes && !when && !chosen.times)
    return { time: { kind: "every", minutes: written.minutes }, read: "all" };
  const days = when ? undefined : written?.days;
  const times = chosen.times ? undefined : written?.times;
  const start = when ?? (base.kind !== "daily" && (days || times) ? blankTime() : base);
  if (start.kind !== "daily") return { time: start, read: undefined };
  const hours = base.kind === "daily" ? base.times : start.times;
  return {
    time: {
      ...start,
      zone: chosen.zone ?? (base.kind === "daily" ? base.zone : start.zone),
      days: days ?? start.days,
      times: [...(chosen.times ?? times ?? hours)],
    },
    read: days && times ? "all" : days ? "days" : times ? "times" : undefined,
  };
}

const same = (a: readonly string[], b: readonly string[]) => a.join() === b.join();

function sameWhen(a: Time, b: Time) {
  if (a.kind === "daily") return b.kind === "daily" && same(a.days, b.days);
  if (a.kind === "every") return b.kind === "every" && a.minutes === b.minutes;
  return b.kind === "once" && Object.is(a.at, b.at);
}

/** Adds to `chosen` what the person changed when they made `next` out of the time `shown`. */
export function choose(
  chosen: Chosen | undefined,
  shown: Time,
  next: Time,
  editing = false,
): Chosen {
  const result = { ...chosen };
  if (!sameWhen(shown, next)) result.when = next;
  if (shown.kind === "daily" && next.kind === "daily") {
    if (!same(shown.times, next.times)) result.times = next.times;
    if (shown.zone !== next.zone) result.zone = next.zone;
    if (editing && !result.when && (result.times || result.zone)) result.daily = next;
  }
  return result;
}
