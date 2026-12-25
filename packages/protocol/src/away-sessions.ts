import { serverIdSchema } from "./server-id.ts";

/** `from`: it asks for something here. `for`: it works for a session here, and reports to it. */
export type AwayRole = "from" | "for";

const serverIdLength = 36;
/** The longest id of a session that has a place in an `awaySessionId`. */
export const maxAwaySessionLength = 128;

export interface AwaySession {
  role: AwayRole;
  computer: string;
  /** Its id on that computer. */
  session: string;
}

/**
 * The id by which a server names a session of another computer, such as in `startedBy`. What a
 * session may do goes by its role, so one session has a different id in each.
 */
export const awaySessionId = ({ role, computer, session }: AwaySession) =>
  `away-${role}:${computer}:${session}`;

/** Undefined for a session of the server itself. */
export function readAwaySession(id: string): AwaySession | undefined {
  const role = id.startsWith("away-from:") ? "from" : id.startsWith("away-for:") ? "for" : null;
  if (!role) return undefined;
  const start = `away-${role}:`.length;
  const computer = id.slice(start, start + serverIdLength);
  const session = id.slice(start + serverIdLength + 1);
  const isWhole =
    serverIdSchema.safeParse(computer).success &&
    id[start + serverIdLength] === ":" &&
    session.length > 0 &&
    session.length <= maxAwaySessionLength;
  return isWhole ? { role, computer, session } : undefined;
}
