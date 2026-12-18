import { agentRunning } from "./current";
import { sectionOf, type Session } from "./model";
import { runningBelow, type Families } from "./subagents";

export type SelectionAction = "pin" | "unpin" | "mark as read" | "snooze" | "archive";

export type SelectKey = "toggle" | "range";

/** The rows from the anchor to the other end, both included, in the order shown. */
export function rowsBetween(visible: readonly string[], anchor: string, end: string) {
  const from = visible.indexOf(anchor);
  const to = visible.indexOf(end);
  if (to < 0) return [];
  if (from < 0) return [end];
  return visible.slice(Math.min(from, to), Math.max(from, to) + 1);
}

/**
  The chosen sessions an action applies to. Archiving a session takes its subagents along, so a
  chosen subagent of another one that goes is left out.
*/
export function applicable(
  action: SelectionAction,
  chosen: readonly Session[],
  tree: Families,
  now: number,
): Session[] {
  const listed = (session: Session) => {
    const section = sectionOf(session, now);
    return section === "sessions" || section === "needs-you";
  };
  switch (action) {
    case "pin":
      return chosen.filter((session) => listed(session) && session.pinnedAt === null);
    case "unpin":
      return chosen.filter((session) => listed(session) && session.pinnedAt !== null);
    case "mark as read":
      return chosen.filter((session) => session.unread);
    case "snooze":
      return chosen.filter((session) => sectionOf(session, now) === "sessions");
    case "archive": {
      const ready = chosen.filter(
        (session) =>
          session.archivedAt === null &&
          !agentRunning(session) &&
          !session.hold &&
          !runningBelow(tree, session.id).length,
      );
      const ids = new Set(ready.map((session) => session.id));
      return ready.filter(
        (session) => !tree.paths.get(session.id)?.parents.some((parent) => ids.has(parent.id)),
      );
    }
  }
}

export const countSessions = (count: number) => `${count} ${count === 1 ? "session" : "sessions"}`;
