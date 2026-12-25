import { projectName, type SourceState } from "./data";
import { compareArchived, placeOf } from "./archived";
import { byLastActivity, type Session } from "./model";
import { runOf } from "./runs";
import { families } from "./subagents";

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
  /** An archived session of an automation says that it is one of an automation. */
  badge: "Automation" | "Snoozed" | "Archived" | null;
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
  const tree = families(state.sessions);
  const names = new Map(state.projects.map((project) => [project.id, project.name]));
  const matched = state.sessions.filter(
    (session) =>
      (!state.filter || session.machine === state.filter) &&
      sessionMatches(session, names.get(session.project) ?? "Unknown project", query),
  );
  const rows =
    state.filter === undefined
      ? matched
      : [
          ...matched.filter((row) => row.archivedAt === null),
          ...matched
            .filter((row) => row.archivedAt !== null)
            .sort((a, b) => compareArchived(placeOf(a), placeOf(b)))
            .slice(0, paletteSessionLimit),
        ];
  return byLastActivity(rows)
    .slice(0, paletteSessionLimit)
    .map((session) => ({
      session,
      project: projectName(state, session.project),
      badge: runOf(session, tree)
        ? "Automation"
        : session.archivedAt !== null
          ? "Archived"
          : session.snoozedUntil !== null && session.snoozedUntil > now
            ? "Snoozed"
            : null,
    }));
}
