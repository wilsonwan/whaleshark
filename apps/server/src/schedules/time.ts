import {
  errorCode,
  localClock,
  maxSnoozeMs,
  nextTime as sharedNextTime,
  type Schedule,
} from "@whaleshark/protocol";
import { ScheduleLimitError, onceRange } from "./limits.ts";
import { MethodError } from "../method-error.ts";

type Time = Schedule["trigger"]["time"];
const minute = 60_000;

function checkZone(zone: string) {
  try {
    localClock(zone);
  } catch {
    throw new MethodError(errorCode.invalidParams, "Unknown time zone");
  }
}

export function checkTime(time: Time, now: number) {
  if (time.kind === "daily") checkZone(time.zone);
  if (time.kind === "once" && (time.at - now < minute || time.at - now > maxSnoozeMs))
    throw new ScheduleLimitError(
      errorCode.invalidParams,
      "Choose a time from one minute to 366 days ahead",
      onceRange,
    );
}

export function nextTime(time: Time, now: number, last?: number): number | null {
  if (time.kind === "daily") checkZone(time.zone);
  return sharedNextTime(time, now, last);
}
