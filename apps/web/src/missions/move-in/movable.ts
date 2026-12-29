import { readAwaySession } from "@whaleshark/protocol";
import { moving, ownSessions, type Session } from "../../sessions";

function isFromAway({ startedBy, startedOn, machine }: Session) {
  if (startedOn !== undefined) return true;
  if (!startedBy) return false;
  const own = `${machine}/`;
  const id = startedBy.startsWith(own) ? startedBy.slice(own.length) : startedBy;
  return readAwaySession(id) !== undefined;
}

const isFree = (session: Session) =>
  session.archivedAt === null && session.parent == null && !session.mission && !isFromAway(session);

export const movableSessions = (
  rows: readonly Session[] | undefined,
  machine: string,
  isSending: (id: string) => boolean,
) =>
  ownSessions(rows).filter(
    (row) => row.machine === machine && isFree(row) && !moving(row) && !isSending(row.id),
  );

export const isMovable = (rows: readonly Session[] | undefined, session: Session) =>
  isFree(session) && ownSessions(rows).some(({ id }) => id === session.id);
