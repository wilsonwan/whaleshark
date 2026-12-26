import { useSyncExternalStore } from "react";
import type { ForgePullRequestSummary } from "@whaleshark/protocol";

const seenHere = new Map<string, number>();
const watchers = new Set<() => void>();
let changes = 0;
const key = (row: Pick<ForgePullRequestSummary, "url" | "number">, project: string) =>
  row.url ?? project + "#" + row.number;

/** Remembers in this window that the pull request was seen as it was at `updatedAt`. */
export function rememberSeen(
  row: Pick<ForgePullRequestSummary, "url" | "number">,
  project: string,
  updatedAt: number,
) {
  const id = key(row, project);
  if ((seenHere.get(id) ?? 0) >= updatedAt) return;
  seenHere.set(id, updatedAt);
  changes++;
  for (const watcher of watchers) watcher();
}

/** Renders again when a pull request is seen in this window, for what asks `isUnread`. */
export function useSeen() {
  return useSyncExternalStore(
    (watcher) => {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
    () => changes,
  );
}

/** Whether the pull request changed since it was last seen, by the server or in this window. */
export function isUnread(
  row: Pick<ForgePullRequestSummary, "url" | "number" | "unread" | "updatedAt">,
  project: string,
) {
  return !!row.unread && (seenHere.get(key(row, project)) ?? 0) < row.updatedAt;
}

function confirmationKey(
  row: Pick<ForgePullRequestSummary, "url" | "number">,
  view: { machine: string; project: string },
) {
  return JSON.stringify([view.machine, key(row, view.project)]);
}

const confirmedHere = new Map<string, number>();

/** Records that the server accepted the pull request as seen at `updatedAt`. */
export function confirmSeen(
  row: Pick<ForgePullRequestSummary, "url" | "number">,
  view: { machine: string; project: string },
  updatedAt: number,
) {
  const id = confirmationKey(row, view);
  confirmedHere.set(id, Math.max(confirmedHere.get(id) ?? 0, updatedAt));
}

/** Whether the server already accepted the pull request as seen at `updatedAt` or later. */
export function isConfirmedSeen(
  row: Pick<ForgePullRequestSummary, "url" | "number">,
  view: { machine: string; project: string },
  updatedAt: number,
) {
  return (confirmedHere.get(confirmationKey(row, view)) ?? 0) >= updatedAt;
}
