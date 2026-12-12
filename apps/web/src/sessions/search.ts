import { projectName, type SourceState } from "./data";
import { byLastActivity, type Session } from "./model";

export const paletteSessionLimit = 10;

/** True when every word typed appears in the session's title or its project's name, ignoring case. */
export function sessionMatches(session: Session, project: string, query: string): boolean {
  const haystack = `${session.title} ${project}`.toLowerCase();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every((word) => haystack.includes(word));
}

export interface SessionMatch {
  session: Session;
  project: string;
  /** "Snoozed" or "Archived" when it applies. */
  badge: "Snoozed" | "Archived" | null;
}

/**
  The sessions that match, snoozed and archived ones included, newest activity first, at most 10.
*/
export function matchingSessions(
  state: SourceState | undefined,
  query: string,
  now: number,
): SessionMatch[] {
  if (!state) return [];
  const matched = state.sessions.filter((session) =>
    sessionMatches(session, projectName(state, session.project), query),
  );
  return byLastActivity(matched)
    .slice(0, paletteSessionLimit)
    .map((session) => ({
      session,
      project: projectName(state, session.project),
      badge:
        session.archivedAt !== null
          ? "Archived"
          : session.snoozedUntil !== null && session.snoozedUntil > now
            ? "Snoozed"
            : null,
    }));
}
