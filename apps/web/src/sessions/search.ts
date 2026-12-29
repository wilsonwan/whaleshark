import { matchSession, sessionSearchFeature, type SessionHit } from "@whaleshark/protocol";
import { projectName, type SourceState } from "./data";
import { compareArchived, placeOf } from "./archived";
import { byLastActivity, type Session } from "./model";
import { ownerOf } from "./owner";
import { families, type Families } from "./subagents";

export const paletteSessionLimit = 10;

/** The words that are searched for, in small letters. */
export function queryWords(query: string) {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

export function sessionMatches(session: Session, project: string, query: string): boolean {
  return !!matchSession(session, project, queryWords(query));
}

const ownerBadges = { automation: "Automation", mission: "Project" } as const;

/** Says what a session belongs to instead of the person's list. */
export function ownerBadge(session: Session, tree: Families) {
  const owner = ownerOf(session, tree);
  return owner && ownerBadges[owner.kind];
}

export interface SessionMatch {
  session: Session;
  reason?: string;
  project: string;
  /**
    One of a project has the name of that. An archived session of an automation says that it is one
    of an automation.
  */
  badge: string | null;
}

/** The sessions that others stand for in the search, and the project that each session is in. */
export interface SessionPlaces {
  elsewhere: ReadonlySet<string>;
  missionOf: (session: Session) => string | undefined;
}

/** The computers whose server knows no branches and links of a session. */
export function titlesOnly(machines: SourceState["machines"]): ReadonlySet<string> {
  return new Set(
    machines
      .filter(
        ({ connection }) =>
          connection.source === "server" &&
          connection.state.state === "connected" &&
          !connection.state.features.includes(sessionSearchFeature),
      )
      .map((machine) => machine.id),
  );
}

/**
  The sessions that match, snoozed and archived ones included, exact hits then newest activity first, at most 10.
*/
export function matchingSessions(
  state: SourceState | undefined,
  query: string,
  now: number,
  places?: SessionPlaces,
): SessionMatch[] {
  if (!state) return [];
  const tree = families(state.sessions);
  const names = new Map(state.projects.map((project) => [project.id, project.name]));
  const words = queryWords(query);
  const older = titlesOnly(state.machines);
  const hits = new Map<Session, SessionHit>();
  for (const session of state.sessions) {
    if (state.filter && session.machine !== state.filter) continue;
    if (places?.elsewhere.has(session.id)) continue;
    const project = names.get(session.project) ?? "Unknown folder";
    const hit = older.has(session.machine)
      ? matchSession({ title: session.title, worktree: null }, project, words)
      : matchSession(session, project, words);
    if (hit) hits.set(session, hit);
  }
  const exactFirst = (a: Session, b: Session) =>
    Number(hits.get(b)?.exact) - Number(hits.get(a)?.exact);
  const matched = [...hits.keys()];
  const rows =
    state.filter === undefined
      ? matched
      : [
          ...matched.filter((row) => row.archivedAt === null),
          ...matched
            .filter((row) => row.archivedAt !== null)
            .sort((a, b) => exactFirst(a, b) || compareArchived(placeOf(a), placeOf(b)))
            .slice(0, paletteSessionLimit),
        ];
  return byLastActivity(rows)
    .sort(exactFirst)
    .slice(0, paletteSessionLimit)
    .map((session) => ({
      session,
      reason: hits.get(session)?.reason,
      project: projectName(state, session.project),
      badge:
        places?.missionOf(session) ??
        ownerBadge(session, tree) ??
        (session.archivedAt !== null
          ? "Archived"
          : session.snoozedUntil !== null && session.snoozedUntil > now
            ? "Snoozed"
            : null),
    }));
}
