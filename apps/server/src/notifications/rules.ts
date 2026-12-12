import type { Notification, SessionEntity } from "@whaleshark/protocol";

/** A new notification replaces the standing one. "end" removes it and undefined leaves it alone. */
export function notificationFor(
  previous: SessionEntity | undefined,
  current: SessionEntity,
  now: number,
  standing?: Pick<Notification, "request">,
) {
  const before = previous?.data;
  const { state, unread, archivedAt, request, snoozedUntil } = current.data;
  if (!unread || archivedAt != null) return standing ? "end" : undefined;

  if (
    before &&
    before.archivedAt == null &&
    (before.snoozedUntil == null || before.snoozedUntil <= now)
  ) {
    if (
      state === "needs-you" &&
      request &&
      (before.state !== "needs-you" || before.request?.id !== request.id)
    ) {
      return { cause: "needs-you", request: { id: request.id, kind: request.kind } } as const;
    }
    if (
      current.data.parent == null &&
      (before.state === "working" || before.state === "needs-you")
    ) {
      if (state === "done") return { cause: "finished", request: null } as const;
      if (state === "error") return { cause: "failed", request: null } as const;
    }
  }

  if (standing && snoozedUntil != null && snoozedUntil > now) return "end";
  if (standing?.request && standing.request.id !== request?.id) return "end";
}
