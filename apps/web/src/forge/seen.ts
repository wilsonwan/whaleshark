import type { ForgePullRequestSummary } from "@whaleshark/protocol";

const seenHere = new Map<string, number>();
const key = (row: Pick<ForgePullRequestSummary, "url" | "number">, project: string) =>
  row.url ?? project + "#" + row.number;

/** Remembers in this window that the pull request was seen as it was at `updatedAt`. */
export function rememberSeen(
  row: Pick<ForgePullRequestSummary, "url" | "number">,
  project: string,
  updatedAt: number,
) {
  const id = key(row, project);
  seenHere.set(id, Math.max(seenHere.get(id) ?? 0, updatedAt));
}

/** Whether the pull request changed since it was last seen, by the server or in this window. */
export function isUnread(
  row: Pick<ForgePullRequestSummary, "url" | "number" | "unread" | "updatedAt">,
  project: string,
) {
  return !!row.unread && (seenHere.get(key(row, project)) ?? 0) < row.updatedAt;
}
