import { matchSession } from "@whaleshark/protocol";
import type { ArchivedList } from "./data";
import type { Session } from "./model";

/** A place in the server's order of archived sessions: newest `archivedAt` first, then by id, descending. */
export interface ArchivedPlace {
  at: number;
  id: string;
}

export const maxHeldArchived = 1000;

export const maxEmptyPages = 5;

export const maxSearchResults = 10;

export function archiveHits(rows: readonly Session[], query: string, older?: ReadonlySet<string>) {
  if (rows.length <= maxSearchResults) return rows.slice();
  const words = query.trim().toLowerCase().split(/\s+/);
  const exact: Session[] = [];
  const others: Session[] = [];
  for (const row of rows) {
    if (!older?.has(row.machine) && matchSession(row, "", words)?.exact) exact.push(row);
    else others.push(row);
  }
  return [...exact, ...others].slice(0, maxSearchResults);
}

export function placeOf(session: Session): ArchivedPlace {
  return { at: session.archivedAt ?? 0, id: session.id };
}

/** Negative when `a` comes first in the server's order. */
export function compareArchived(a: ArchivedPlace, b: ArchivedPlace): number {
  if (a.at !== b.at) return b.at - a.at;
  return a.id > b.id ? -1 : a.id < b.id ? 1 : 0;
}

/**
  The drawer's sessions: the archived ones at or before `end` in the server's order, or every
  archived one when `end` is null. None while `end` is undefined, as before a page has loaded.
*/
export function drawerSessions(
  held: Iterable<Session>,
  end: ArchivedPlace | null | undefined,
): Session[] {
  if (end === undefined) return [];
  const shown: Session[] = [];
  for (const session of held) {
    if (session.archivedAt === null) continue;
    if (end === null || compareArchived(placeOf(session), end) <= 0) shown.push(session);
  }
  return shown.sort((a, b) => compareArchived(placeOf(a), placeOf(b)));
}

export function keepIdentity(before: ArchivedList, next: ArchivedList): ArchivedList {
  const same =
    before.next?.at === next.next?.at &&
    before.next?.id === next.next?.id &&
    before.loaded === next.loaded &&
    before.more === next.more &&
    before.full === next.full &&
    before.loading === next.loading &&
    before.failure === next.failure &&
    before.sessions.length === next.sessions.length &&
    before.sessions.every((session, index) => session === next.sessions[index]);
  return same ? before : next;
}
