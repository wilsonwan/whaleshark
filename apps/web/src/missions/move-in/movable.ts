import { readAwaySession } from "@whaleshark/protocol";
import { ownSessions, type Session } from "../../sessions";

/** Whether a session on another computer started it. Its own computer does not let it move then. */
function isFromAway({ startedBy, startedOn, machine }: Session) {
  if (startedOn !== undefined) return true;
  if (!startedBy) return false;
  const own = `${machine}/`;
  const id = startedBy.startsWith(own) ? startedBy.slice(own.length) : startedBy;
  return readAwaySession(id) !== undefined;
}

const isFree = (session: Session) =>
  session.archivedAt === null && session.parent == null && !session.mission && !isFromAway(session);

/** The sessions of a computer that can become threads of a project. */
export const movableSessions = (rows: readonly Session[] | undefined, machine: string) =>
  ownSessions(rows).filter((row) => row.machine === machine && isFree(row));

/** Whether a session can become a thread of a project, as far as the app can tell. */
export const isMovable = (rows: readonly Session[] | undefined, session: Session) =>
  isFree(session) && ownSessions(rows).some(({ id }) => id === session.id);
