import type { Entity, Notification, SessionEntity } from "@whaleshark/protocol";

/**
  A new notification replaces the standing one. "end" removes it and undefined leaves it alone. With
  `own`, the agent began the last turn by itself: its end wakes nobody who has not yet seen that an
  earlier turn finished.
*/
export function notificationFor(
  previous: SessionEntity | undefined,
  current: SessionEntity,
  now: number,
  standing?: Pick<Notification, "request" | "cause">,
  own = false,
  personOnlyQuestion?: (session: string, request: string) => boolean,
) {
  const before = previous?.data;
  const { state, unread, archivedAt, request, snoozedUntil, mission } = current.data;
  if (!unread || archivedAt != null) return standing ? "end" : undefined;

  if (
    before &&
    before.archivedAt == null &&
    (before.snoozedUntil == null || before.snoozedUntil <= now)
  ) {
    if (
      state === "needs-you" &&
      request &&
      (before.state !== "needs-you" || before.request?.id !== request.id) &&
      (!mission?.part ||
        request.kind !== "question" ||
        (current.data.parent && personOnlyQuestion?.(current.id, request.id)))
    ) {
      return { cause: "needs-you", request: { id: request.id, kind: request.kind } } as const;
    }
    if (
      current.data.parent == null &&
      (!mission || (!mission.part && state === "error" && !current.data.limitWait)) &&
      (before.state === "working" || before.state === "needs-you")
    ) {
      if (state === "done" && own && standing?.cause === "finished") return;
      if (state === "done") return { cause: "finished", request: null } as const;
      if (state === "error") return { cause: "failed", request: null } as const;
    }
  }

  if (standing && snoozedUntil != null && snoozedUntil > now) return "end";
  if (standing?.request && standing.request.id !== request?.id) return "end";
}

type ScheduleEntity = Extract<Entity, { kind: "schedule" }>;

const lastRun = (entity: ScheduleEntity | undefined) =>
  entity && !("removed" in entity.data) ? entity.data.lastRun : undefined;

/**
  A failed run of an automation makes a notification, and its next run's end, or its removal, ends
  it. Automations already there when the server starts make none.
*/
export function scheduleNotificationFor(
  previous: ScheduleEntity | undefined,
  current: ScheduleEntity,
) {
  if ("removed" in current.data) return "end" as const;
  const run = current.data.lastRun;
  const before = lastRun(previous);
  if (!previous || !run || (before?.outcome === run.outcome && before.at === run.at)) return;
  if (run.outcome === "failed") return { cause: "automation-failed", request: null } as const;
  if (run.outcome !== "starting") return "end" as const;
}
