import { moving, sectionOf, type Session } from "./model";
import { agentRunning } from "./running";
import type { Families } from "./subagents";

export type QuickAction = "archive" | "unarchive" | "wake";
export type SelectionAction = "pin" | "unpin" | "mark as read" | "snooze" | QuickAction;

export const actionNames = {
  pin: "Pin",
  unpin: "Unpin",
  "mark as read": "Mark as read",
  snooze: "Snooze",
  wake: "Wake now",
  archive: "Archive",
  unarchive: "Unarchive",
} satisfies Record<SelectionAction, string>;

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
  busy: (id: string) => boolean = () => false,
): Session[] {
  const available = (session: Session) => !busy(session.id) && !moving(session);
  const idle = (row: Session) => available(row) && !agentRunning(row) && !row.hold;
  const groupReady = (session: Session) =>
    idle(session) &&
    !tree.descendants
      .get(session.id)
      ?.some((row) => row.archivedAt === session.archivedAt && !idle(row));
  const rows = chosen.filter(available);
  const listed = (session: Session) => {
    const section = sectionOf(session, now);
    return section === "sessions" || section === "needs-you";
  };
  switch (action) {
    case "pin":
      return rows.filter((session) => listed(session) && session.pinnedAt === null);
    case "unpin":
      return rows.filter((session) => listed(session) && session.pinnedAt !== null);
    case "mark as read":
      return rows.filter((session) => session.unread);
    case "snooze":
      return rows.filter((session) => sectionOf(session, now) === "sessions");
    case "wake":
      return rows.filter((session) => sectionOf(session, now) === "snoozed");
    case "unarchive":
      return rows.filter(
        (session) => sectionOf(session, now) === "archived" && groupReady(session),
      );
    case "archive": {
      const ready = rows.filter((session) => session.archivedAt === null && groupReady(session));
      const ids = new Set(ready.map((session) => session.id));
      return ready.filter(
        (session) => !tree.paths.get(session.id)?.parents.some((parent) => ids.has(parent.id)),
      );
    }
  }
}

export function coveredBy(
  roots: readonly Session[],
  tree: Families,
  selected: ReadonlySet<string>,
) {
  const covered = new Set<string>();
  for (const root of roots) {
    covered.add(root.id);
    for (const row of tree.descendants.get(root.id) ?? []) {
      if (row.archivedAt === null && selected.has(row.id)) covered.add(row.id);
    }
  }
  return covered;
}

export const countSessions = (count: number) => `${count} ${count === 1 ? "session" : "sessions"}`;
