import type { Session } from "./model";
import { families, type Families } from "./subagents";

/** What a session belongs to instead of the person's list, with the eldest session there. */
export interface Owner {
  kind: "automation" | "mission";
  id: string;
  session: Session;
}

const maxComputers = 8;

/** The session that this one began with, also when that is on another computer. */
function eldestOf(session: Session, tree: Families): Session {
  let eldest = session;
  for (let hop = 0; hop < maxComputers; hop++) {
    eldest = tree.paths.get(eldest.id)?.parents.at(-1) ?? eldest;
    const starter = eldest.startedOn && tree.directory.get(eldest.startedBy!);
    if (!starter) break;
    eldest = starter;
  }
  return eldest;
}

/** Undefined for one of the person's own sessions. A session belongs where its eldest does. */
export function ownerOf(session: Session, tree: Families): Owner | undefined {
  const eldest = eldestOf(session, tree);
  if (eldest.mission) return { kind: "mission", id: eldest.mission.id, session: eldest };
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
