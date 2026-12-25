import type { Session } from "./model";
import { families, type Families } from "./subagents";

/** What a session belongs to instead of the person's list, with the eldest session there. */
export interface Owner {
  kind: "automation";
  id: string;
  session: Session;
}

/** Undefined for one of the person's own sessions. A subagent belongs where its eldest parent does. */
export function ownerOf(session: Session, tree: Families): Owner | undefined {
  const eldest = tree.paths.get(session.id)?.parents.at(-1) ?? session;
  if (eldest.automation === undefined || eldest.kept) return undefined;
  return { kind: "automation", id: eldest.automation, session: eldest };
}

const own = new WeakMap<readonly Session[], readonly Session[]>();

/** The sessions that belong in a list of the person's sessions. Every such list starts from these. */
export function ownSessions(rows: readonly Session[] = []): readonly Session[] {
  let found = own.get(rows);
  if (!found) {
    const tree = families(rows);
    found = rows.filter((row) => !ownerOf(row, tree));
    own.set(rows, found);
  }
  return found;
}
