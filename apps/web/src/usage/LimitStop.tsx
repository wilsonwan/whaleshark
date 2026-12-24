import { messageTime } from "../timeline/time";

export function duration(ms: number) {
  const minutes = Math.ceil(ms / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  return [days && `${days}d`, hours && `${hours}h`, minutes % 60 && `${minutes % 60}m`]
    .filter(Boolean)
    .join(" ");
}

export function usable(time: number | null): time is number {
  return (
    time !== null &&
    Number.isSafeInteger(time) &&
    time >= 0 &&
    Number.isFinite(new Date(time).getTime())
  );
}

export function resetTime(time: number | null, now: number, unknown = "Reset time not known") {
  if (!usable(time)) return unknown;
  return time <= now
    ? "Reset time passed"
    : `Resets at ${messageTime(time, now)} (in ${duration(time - now)})`;
}

/** What stopped a turn, and until when. */
export function limitWords(resetsAt: number | null, now: number) {
  if (!usable(resetsAt)) return "The usage limit is reached. The agent did not say when it ends.";
  return resetsAt <= now
    ? "The usage limit that stopped the agent has ended."
    : `The usage limit is reached. It ends at ${messageTime(resetsAt, now)}, in ${duration(resetsAt - now)}.`;
}
