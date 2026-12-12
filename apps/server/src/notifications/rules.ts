import type { SessionEntity } from "@whaleshark/protocol";

export function notificationFor(
  previous: SessionEntity | undefined,
  current: SessionEntity,
  now: number,
) {
  const before = previous?.data;
  const { state, unread, archivedAt, request } = current.data;
  if (
    !before ||
    !unread ||
    before.archivedAt != null ||
    archivedAt != null ||
    (before.snoozedUntil != null && before.snoozedUntil > now)
  ) {
    return;
  }

  if (state === "needs-you") {
    if (!request || (before.state === "needs-you" && before.request?.id === request.id)) return;
    return { cause: "needs-you", request: { id: request.id, kind: request.kind } } as const;
  }
  if (before.state !== "working" && before.state !== "needs-you") return;
  if (state === "done") return { cause: "finished", request: null } as const;
  if (state === "error") return { cause: "failed", request: null } as const;
}
