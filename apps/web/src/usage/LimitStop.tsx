import type { Session } from "../sessions/model";
import { useMinuteClock } from "../sessions/SessionLists";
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

export function waitAction(action: NonNullable<Session["limitWait"]>["action"]) {
  switch (action) {
    case "continue":
      return "Continuation scheduled one minute after the reset. Sending a message cancels it.";
    case "snooze":
      return "Snoozed until the limit resets.";
    case "none":
      return "";
  }
}

export function LimitStop({
  resetsAt,
  action,
}: {
  resetsAt: number | null;
  action?: NonNullable<Session["limitWait"]>["action"];
}) {
  const now = useMinuteClock();
  return (
    <p className="text-small text-muted">
      A usage limit stopped this turn. {resetTime(resetsAt, now, "The reset time is not known.")}{" "}
      {action && waitAction(action)}
    </p>
  );
}
